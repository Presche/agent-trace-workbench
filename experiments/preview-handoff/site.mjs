import { createHash } from 'node:crypto';
import { open, readdir, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';

const maxEntries = 2_048;
const maxBytes = 64 * 1024 * 1024;
const types = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

export async function snapshotSite(directory) {
  const root = await realpath(directory);
  const files = new Map();
  let entries = 0;
  let bytes = 0;
  async function visit(dir, prefix) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (++entries > maxEntries) throw new Error('The build exceeds the 2,048-entry limit.');
      const path = join(dir, entry.name);
      const urlPath = prefix + '/' + entry.name;
      if (entry.isDirectory()) {
        await visit(path, urlPath);
      } else if (entry.isFile()) {
        const handle = await open(path, 'r');
        try {
          const length = (await handle.stat()).size;
          if (length > maxBytes - bytes) throw new Error('The build exceeds the 64 MiB limit.');
          const content = Buffer.alloc(length);
          let offset = 0;
          while (offset < length) {
            const { bytesRead } = await handle.read(content, offset, length - offset, offset);
            if (!bytesRead) break;
            offset += bytesRead;
          }
          if (offset !== length || (await handle.stat()).size !== length) {
            throw new Error('The build changed while being read. Finish building before capturing it.');
          }
          bytes += length;
          files.set(urlPath, content);
        } finally {
          await handle.close();
        }
      } else {
        throw new Error('The build directory must contain regular files and directories.');
      }
    }
  }
  await visit(root, '');
  if (!files.size) throw new Error('The build directory is empty.');
  const manifest = [...files.keys()].sort().map(path => [
    path, createHash('sha256').update(files.get(path)).digest('hex'),
  ]);
  return {
    files, bytes, digest: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'),
  };
}

export async function serveSite(site) {
  const server = createServer((request, response) => {
    if (request.headers.host !== '127.0.0.1:' + server.address().port) {
      response.writeHead(421).end();
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    let path;
    try {
      const target = request.url.split('?', 1)[0];
      path = decodeURIComponent(target);
      if (!path.startsWith('/') || path.includes('\\') || path.includes('\0')) throw new Error();
    } catch {
      response.writeHead(400).end();
      return;
    }
    const index = path.endsWith('/') ? path + 'index.html' : path + '/index.html';
    const match = site.files.has(path) ? path : index;
    const body = site.files.get(match);
    if (!body) {
      response.writeHead(404).end('Not found');
      return;
    }
    response.writeHead(200, {
      'Content-Type': types[extname(match)] ?? 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "connect-src 'self'",
    }).end(request.method === 'HEAD' ? undefined : body);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}
