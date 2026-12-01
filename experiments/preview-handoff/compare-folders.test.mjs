import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./compare-folders.mjs', import.meta.url));
const black = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC', 'base64');
const white = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64');
const wide = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAC0lEQVR4nGNgAAMAAAcAAbKGrPQAAAAASUVORK5CYII=', 'base64');

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'folder-review-cli-'));
  t.after(async () => {
    assert.equal(dirname(await realpath(root)), parent);
    await rm(root, { recursive: true, force: true });
  });
  for (const dir of ['before', 'after']) await mkdir(join(root, dir));
  async function put(path, bytes) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  function run(...args) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10_000,
    });
    if (result.error) throw result.error;
    return result;
  }
  return { root, put, run };
}

test('CLI exits 0 for two empty sets and for matching screenshots', async t => {
  const { put, run } = await fixture(t);
  const empty = run('before', 'after', '--json');
  assert.equal(empty.status, 0, empty.stderr);
  assert.deepEqual(JSON.parse(empty.stdout).rows, []);
  await Promise.all([put('before/sub/match.png', black), put('after/sub/match.png', black)]);
  const same = run('before', 'after', '--json');
  assert.equal(same.status, 0, same.stderr);
  const report = JSON.parse(same.stdout);
  assert.equal(report.counts.unchanged, 1);
  assert.equal(report.rows[0].path, 'sub/match.png');
});

test('CLI exits 1 with portable JSON and a separate self-contained HTML report', async t => {
  const { root, put, run } = await fixture(t);
  await Promise.all([
    put('before/views/home.png', black), put('after/views/home.png', white),
    put('before/wide.png', black), put('after/wide.png', wide),
    put('after/new.png', white), put('before/old.png', black),
    put('before/sub/home.png', black), put('after/sub/home.png', black),
  ]);
  const result = run('before', 'after', '--json', '--html', 'review report.html');
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.counts, { changed: 1, resized: 1, added: 1, removed: 1, unchanged: 1, unsupported: 0 });
  const paths = Object.fromEntries(report.rows.map(row => [row.path, row.status]));
  assert.deepEqual(paths, {
    'views/home.png': 'changed', 'wide.png': 'resized', 'new.png': 'added', 'old.png': 'removed', 'sub/home.png': 'unchanged',
  });
  assert.doesNotMatch(result.stdout, /folder-review-cli-|"beforeImage"|"afterImage"|"overlay"|"Buffer"|iVBOR/);
  const html = await readFile(join(root, 'review report.html'), 'utf8');
  assert.match(html, /data:image\/png;base64,iVBOR/);
  assert.match(html, /views\/home\.png/);
});

test('an unreadable PNG takes precedence over differences and preserves other verdicts', async t => {
  const { put, run } = await fixture(t);
  await Promise.all([
    put('after/broken.png', 'not a PNG'), put('after/new.png', white),
    put('before/match.png', black), put('after/match.png', black),
  ]);
  const result = run('before', 'after', '--json');
  assert.equal(result.status, 2, result.stderr);
  const { rows, counts } = JSON.parse(result.stdout);
  assert.equal(counts.added, 1);
  assert.equal(counts.unsupported, 1);
  assert.equal(counts.unchanged, 1);
  assert.equal(rows.find(row => row.path === 'broken.png').status, 'unsupported');
});

test('missing inputs and existing reports exit 2 and preserve existing output', async t => {
  const { root, put, run } = await fixture(t);
  const missing = run('before', 'missing');
  assert.equal(missing.status, 2, missing.stderr);
  assert.ok(missing.stderr.trim());
  await put('existing.html', 'existing review');
  const existing = run('before', 'after', '--html', 'existing.html');
  assert.equal(existing.status, 2, existing.stderr);
  assert.ok(existing.stderr.trim());
  assert.equal(await readFile(join(root, 'existing.html'), 'utf8'), 'existing review');
});
