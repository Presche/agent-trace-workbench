import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { renderReport } from './report.mjs';
import { serveSite, snapshotSite } from './site.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const execute = promisify(execFile);

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const directory = await mkdtemp(join(parent, 'preview-test-'));
  t.after(async () => {
    const resolved = await realpath(directory);
    assert.equal(dirname(resolved), parent);
    await rm(resolved, { recursive: true, force: true });
  });
  return directory;
}

test('the same build has the same fingerprint and the local server serves its exact bytes', async (t) => {
  const directory = await fixture(t);
  const path = join(directory, 'index.html');
  await writeFile(path, '<h1>First build</h1>');
  const original = await snapshotSite(directory);
  assert.equal((await snapshotSite(directory)).digest, original.digest);
  const server = await serveSite(original);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const home = 'http://127.0.0.1:' + server.address().port;
  await writeFile(path, '<h1>Second build</h1>');
  assert.notEqual((await snapshotSite(directory)).digest, original.digest);
  const page = await fetch(home + '/?page=checkout');
  assert.equal(page.status, 200);
  assert.equal(await page.text(), '<h1>First build</h1>');
  assert.equal((await fetch(home + '/missing')).status, 404);
  assert.equal((await fetch(home + '/', { method: 'POST' })).status, 405);
});

test('the self-contained report cannot turn selected text into active content', () => {
  const report = renderReport({ path: '/?choice=<script>', selector: 'h1', expected: '<script>',
    digest: '1'.repeat(64), result: { passed: false, observed: '<img>', errors: 1, status: 200,
      screenshot: Buffer.from('data') },
  });
  assert.match(report, /&lt;script&gt;/);
  assert.match(report, /&lt;img&gt;/);
  assert.doesNotMatch(report, /<script>/);
  assert.match(report, /src="data:image\/png;base64,ZGF0YQ=="/);
});

test('the CLI captures a pass and a mismatch from the actual local browser', {
  skip: !process.env.PREVIEW_BROWSER,
}, async (t) => {
  const directory = await fixture(t);
  const run = (expected, name) => execute(process.execPath, [join(root, 'preview.mjs'), '--site', join(root, 'demo'),
    '--browser', process.env.PREVIEW_BROWSER, '--output', join(directory, name),
    '--selector', 'h1', '--expect', expected], { windowsHide: true, timeout: 30_000 });
  assert.match((await run('Review your order', 'pass.html')).stdout, /PASS/);
  await assert.rejects(run('Different title', 'failure.html'), { code: 1 });
  const passed = await readFile(join(directory, 'pass.html'), 'utf8');
  const failed = await readFile(join(directory, 'failure.html'), 'utf8');
  assert.match(passed, /class="pass">Passed/);
  assert.match(failed, /class="fail">Failed/);
  assert.match(failed, /Review your order/);
  assert.match(passed, /data:image\/png;base64,iVBOR/);
});
