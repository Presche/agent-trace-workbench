import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { COLLECTION_SAMPLE_FILES } from '../public/collection-catalog.mjs';

const root = new URL('../', import.meta.url);
const output = new URL('offline/run-inbox.html', root);
const adapter = 'public/collection-resources.mjs';
const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

async function read(path) {
  return (await readFile(new URL(path, root), 'utf8')).replace(/\r\n?/g, '\n');
}

function resolveImport(specifier, importer) {
  const path = specifier.startsWith('/src/') ? specifier.slice(1)
    : specifier.startsWith('./') ? posix.join(posix.dirname(importer), specifier) : '';
  if (!/^(public|src)\/[a-z0-9-]+\.mjs$/.test(path) || specifier.includes('..')) {
    throw new Error('Unsupported offline import in ' + importer + ': ' + specifier);
  }
  return path;
}

// The inbox uses acyclic modules with static named imports and named declarations.
// Wrap each original module in its own scope; reject module syntax outside this subset.
async function bundle(entry, offlineAdapter) {
  const done = new Map();
  const active = new Set();
  const chunks = [];
  async function visit(path) {
    if (done.has(path)) return done.get(path);
    if (active.has(path)) throw new Error('Circular offline import: ' + path);
    active.add(path);
    const source = path === adapter ? offlineAdapter : await read(path);
    if (path !== adapter && (source.includes('__inboxModule') || /\bimport\s*(?:\(|\.\s*meta\b)/.test(source))) {
      throw new Error('Unsupported offline module syntax in ' + path);
    }
    const names = [];
    const lines = [];
    for (const line of source.split('\n')) {
      if (/^\s*import\b/.test(line)) {
        const match = /^import \{ ([\w$, ]+) \} from '([^']+)';$/.exec(line);
        if (!match) throw new Error('Unsupported import declaration in ' + path);
        const imported = match[1].split(', ');
        const dependency = await visit(resolveImport(match[2], path));
        if (!imported.every(name => identifier.test(name) && dependency.names.includes(name))) {
          throw new Error('Unresolved named import in ' + path + ': ' + match[1]);
        }
        lines.push('const { ' + imported.join(', ') + ' } = ' + dependency.id + ';');
      } else if (/^\s*export\b/.test(line)) {
        const match = /^export (?:const |(?:async )?function )([A-Za-z_$][\w$]*)[ (]/.exec(line);
        if (!match) throw new Error('Unsupported export declaration in ' + path);
        names.push(match[1]);
        lines.push(line.slice('export '.length));
      } else {
        lines.push(line);
      }
    }
    const id = '__inboxModule' + chunks.length;
    chunks.push('// ' + path + '\nconst ' + id + ' = (() => {\n' + lines.join('\n') +
      '\nreturn { ' + names.join(', ') + ' };\n})();');
    const module = { id, names };
    done.set(path, module);
    active.delete(path);
    return module;
  }
  await visit(entry);
  return '(() => {\n"use strict";\n' + chunks.join('\n') + '\n})();';
}

function scriptLiteral(value) {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}

async function buildOfflineWorker() {
  const samples = {};
  for (const [name, path] of Object.entries(COLLECTION_SAMPLE_FILES)) {
    if (!/^fixtures\/[\w.-]+\.jsonl?$/.test(path)) throw new Error('Unexpected fixture path: ' + path);
    samples[name] = await read(path);
  }
  const source = [
    'const samples = ' + scriptLiteral(samples) + ';',
    'export async function readCollectionSample(name) {',
    '  if (!Object.hasOwn(samples, name)) throw new Error("Unknown sample.");',
    '  const blob = new Blob([samples[name]]);',
    '  return { stream: blob.stream(), size: blob.size };',
    '}',
  ].join('\n');
  return bundle('public/collection-worker.mjs', source);
}

function replaceOnce(text, token, replacement) {
  const parts = text.split(token);
  if (parts.length !== 2) throw new Error('Expected one template marker: ' + token);
  return parts.join(replacement);
}

function hash(text) {
  return "'sha256-" + createHash('sha256').update(text, 'utf8').digest('base64') + "'";
}

export async function buildOfflineInbox() {
  const worker = await buildOfflineWorker();
  const source = [
    'const workerSource = ' + scriptLiteral(worker) + ';',
    'let workerUrl;',
    'export function createCollectionWorker() {',
    '  workerUrl ??= URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));',
    '  return new Worker(workerUrl);',
    '}',
  ].join('\n');
  const script = await bundle('public/collection.mjs', source);
  const style = await read('public/styles.css') + '\n' + await read('public/collection.css');
  if (/<\/?script\b|<!--/i.test(script) || /<\/style\b|@import\b|url\s*\(/i.test(style)) {
    throw new Error('Unexpected HTML delimiter or external stylesheet resource in the offline bundle.');
  }
  let html = await read('public/collection.html');
  const meta = html.match(/<meta http-equiv="Content-Security-Policy" content="[^"]+">/);
  if (!meta) throw new Error('Missing hosted content security policy.');
  const policy = "default-src 'none'; script-src " + hash(script) + '; style-src ' + hash(style) +
    "; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";
  html = replaceOnce(html, meta[0], '<meta http-equiv="Content-Security-Policy" content="' + policy + '">');
  html = replaceOnce(html, '<link rel="stylesheet" href="/styles.css">', '<style>' + style + '</style>');
  html = replaceOnce(html, '  <link rel="stylesheet" href="/collection.css">\n', '');
  html = replaceOnce(html, '  <script type="module" src="/collection.mjs"></script>\n', '');
  html = replaceOnce(html, '<a class="brand" href="/">', '<a class="brand" href="#main">');
  html = replaceOnce(html, '        <a class="button button-quiet" href="/" data-text="single">Single-run review</a>\n', '');
  if (/<(?:script|link|iframe|object|embed|base)\b|\s(?:src|srcset|action|formaction|on\w+)\s*=|\shref\s*=\s*(?!["']#)/i.test(html)) {
    throw new Error('Unexpected external resource or navigation in the offline inbox template.');
  }
  return replaceOnce(html, '</body>', '<script>' + script + '</script>\n</body>');
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--check')) {
    throw new Error('Usage: node scripts/build-offline-inbox.mjs [--check]');
  }
  const html = await buildOfflineInbox();
  if (args[0] === '--check') {
    if (!(await readFile(output)).equals(Buffer.from(html, 'utf8'))) {
      throw new Error('Offline inbox is stale. Run node scripts/build-offline-inbox.mjs.');
    }
    return;
  }
  await mkdir(new URL('offline/', root), { recursive: true });
  await writeFile(output, html, 'utf8');
  console.log('Built offline/run-inbox.html (' + Buffer.byteLength(html) + ' bytes).');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
