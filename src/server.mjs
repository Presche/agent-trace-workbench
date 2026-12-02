import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const assets = new Map([
  ['/', ['public/index.html', 'text/html']],
  ['/app.mjs', ['public/app.mjs', 'text/javascript']],
  ['/collection.html', ['public/collection.html', 'text/html']],
  ['/collection.mjs', ['public/collection.mjs', 'text/javascript']],
  ['/collection-resources.mjs', ['public/collection-resources.mjs', 'text/javascript']],
  ['/collection-catalog.mjs', ['public/collection-catalog.mjs', 'text/javascript']],
  ['/collection-worker.mjs', ['public/collection-worker.mjs', 'text/javascript']],
  ['/collection.css', ['public/collection.css', 'text/css']],
  ['/capture-worker.mjs', ['public/capture-worker.mjs', 'text/javascript']],
  ['/styles.css', ['public/styles.css', 'text/css']],
  ['/src/workbench.mjs', ['src/workbench.mjs', 'text/javascript']],
  ['/src/t3-snapshot.mjs', ['src/t3-snapshot.mjs', 'text/javascript']],
  ['/src/acp.mjs', ['src/acp.mjs', 'text/javascript']],
  ['/src/codex.mjs', ['src/codex.mjs', 'text/javascript']],
  ['/src/codex-history.mjs', ['src/codex-history.mjs', 'text/javascript']],
  ['/src/capture-reader.mjs', ['src/capture-reader.mjs', 'text/javascript']],
  ['/src/otlp.mjs', ['src/otlp.mjs', 'text/javascript']],
  ['/src/review.mjs', ['src/review.mjs', 'text/javascript']],
  ['/src/collection.mjs', ['src/collection.mjs', 'text/javascript']],
  ['/src/collection-language.mjs', ['src/collection-language.mjs', 'text/javascript']],
  ['/src/run-timeline.mjs', ['src/run-timeline.mjs', 'text/javascript']],
  ['/src/inbox-report.mjs', ['src/inbox-report.mjs', 'text/javascript']],
  ['/fixtures/codex-baseline.jsonl', ['fixtures/codex-baseline.jsonl', 'application/x-ndjson']],
  ['/fixtures/t3-thread-snapshot.json', ['fixtures/t3-thread-snapshot.json', 'application/json']],
  ['/fixtures/codex-candidate.jsonl', ['fixtures/codex-candidate.jsonl', 'application/x-ndjson']],
  ['/fixtures/codex-history-candidate.jsonl', ['fixtures/history-candidate.jsonl', 'application/x-ndjson']],
  ['/fixtures/acp-baseline.jsonl', ['fixtures/acp-baseline.jsonl', 'application/x-ndjson']],
  ['/fixtures/acp-candidate.jsonl', ['fixtures/acp-candidate.jsonl', 'application/x-ndjson']],
  ['/fixtures/otlp-baseline.json', ['fixtures/otlp-baseline.json', 'application/json']],
  ['/fixtures/otlp-candidate.json', ['fixtures/otlp-candidate.json', 'application/json']],
]);

export async function startServer(port = 0) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Port must be an integer from 0 to 65535.');
  }
  const root = new URL('../', import.meta.url);
  const pages = new Map(await Promise.all([...assets].map(async ([route, [path, type]]) =>
    [route, { body: await readFile(new URL(path, root)), type }])));
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; connect-src 'self'; " +
      "img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    if (req.headers.host !== '127.0.0.1:' + server.address().port) {
      res.writeHead(403).end('Unexpected Host header.');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const asset = pages.get(req.url?.split('?')[0]);
    if (!asset) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': asset.type + '; charset=utf-8',
      'Content-Length': asset.body.byteLength });
    res.end(req.method === 'HEAD' ? undefined : asset.body);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}
