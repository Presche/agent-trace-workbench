import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { findBrowser } from './find-browser.mjs';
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

test('browser selection honors explicit paths before PREVIEW_BROWSER and rejects invalid selections', async (t) => {
  const saved = process.env.PREVIEW_BROWSER;
  t.after(() => {
    if (saved === undefined) delete process.env.PREVIEW_BROWSER;
    else process.env.PREVIEW_BROWSER = saved;
  });
  process.env.PREVIEW_BROWSER = root;
  assert.equal(await findBrowser(process.execPath), process.execPath);
  await assert.rejects(findBrowser(), /PREVIEW_BROWSER.*executable/);
  process.env.PREVIEW_BROWSER = process.execPath;
  assert.equal(await findBrowser(), process.execPath);
  await assert.rejects(findBrowser(root), /--browser.*executable/);
});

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

test('comparison input validation protects both build directories', async (t) => {
  const directory = await fixture(t);
  const baseline = join(directory, 'baseline');
  const candidate = join(directory, 'candidate');
  for (const path of [baseline, candidate]) {
    await mkdir(path);
    await writeFile(join(path, 'index.html'), '<h1>Checkout</h1>');
  }
  const args = [join(root, 'preview.mjs'), '--site', candidate, '--browser', process.execPath,
    '--selector', 'h1', '--expect', 'Checkout'];
  for (const path of [baseline, candidate]) {
    const output = join(path, 'index.html');
    await assert.rejects(execute(process.execPath, [...args, '--baseline-site', baseline, '--output', output],
      { windowsHide: true, timeout: 5_000 }), error => {
      assert.equal(error.code, 2);
      assert.match(error.stderr, /outside.*build/i);
      return true;
    });
    assert.equal(await readFile(output, 'utf8'), '<h1>Checkout</h1>');
  }
  await assert.rejects(execute(process.execPath, [...args, '--baseline-commit', 'b'.repeat(40),
    '--output', join(directory, 'unused.html')], { windowsHide: true, timeout: 5_000 }), error => {
    assert.equal(error.code, 2);
    assert.match(error.stderr, /baseline/i);
    return true;
  });
});

test('the CLI rejects malformed and oversized viewports before running the browser', async (t) => {
  const directory = await fixture(t);
  for (const viewport of ['390x', '2400x2400']) {
    await assert.rejects(execute(process.execPath, [join(root, 'preview.mjs'), '--site', join(root, 'demo'),
      '--browser', process.execPath, '--output', join(directory, 'unused.html'),
      '--selector', 'h1', '--expect', 'Checkout', '--viewport', viewport], { windowsHide: true, timeout: 5000 }), error => {
      assert.equal(error.code, 2);
      assert.match(error.stderr, /viewport/i);
      return true;
    });
  }
});

test('a narrow viewport captures the mobile layout at the requested pixel dimensions', {
  skip: !process.env.PREVIEW_BROWSER,
}, async (t) => {
  const directory = await fixture(t);
  const site = join(directory, 'build');
  await mkdir(site);
  await writeFile(join(site, 'index.html'), `<!doctype html>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>.mobile { display: none } @media (max-width: 400px) {
      .desktop { display: none } .mobile { display: inline } }</style>
    <h1><span class="desktop">Desktop checkout</span><span class="mobile">Mobile checkout</span></h1>`);
  const output = join(directory, 'mobile.html');
  await execute(process.execPath, [join(root, 'preview.mjs'), '--site', site, '--output', output,
    '--viewport', '390x844', '--selector', 'h1', '--expect', 'Mobile checkout'], { windowsHide: true, timeout: 30_000 });
  const report = await readFile(output, 'utf8');
  assert.match(report, /Observed text<\/dt><dd>Mobile checkout<\/dd>/);
  const image = Buffer.from(report.match(/src="data:image\/png;base64,([^"]+)"/)[1], 'base64');
  assert.equal(image.toString('ascii', 12, 16), 'IHDR');
  assert.equal(image.readUInt32BE(16), 390);
  assert.equal(image.readUInt32BE(20), 844);
});

test('the CLI compares both builds at the requested route and gates on the candidate', {
  skip: !process.env.PREVIEW_BROWSER,
}, async (t) => {
  const directory = await fixture(t);
  const before = join(directory, 'before');
  const after = join(directory, 'after');
  for (const [site, heading] of [[before, 'Checkout ready'], [after, 'Cart unavailable']]) {
    const route = join(site, 'order');
    await mkdir(route, { recursive: true });
    await writeFile(join(route, 'index.html'), '<h1>' + heading + '</h1>');
  }
  const firstCommit = 'a'.repeat(40);
  const nextCommit = 'b'.repeat(40);
  const run = (baseline, candidate, name) => execute(process.execPath, [join(root, 'preview.mjs'),
    '--baseline-site', baseline, '--baseline-commit', firstCommit, '--site', candidate, '--commit', nextCommit,
    '--output', join(directory, name),
    '--path', '/order/', '--selector', 'h1', '--expect', 'Checkout'], { windowsHide: true, timeout: 45_000 });
  await assert.rejects(run(before, after, 'regression.html'), { code: 1 });
  const report = await readFile(join(directory, 'regression.html'), 'utf8');
  for (const label of [/regression/i, /baseline/i, /candidate/i, /Checkout ready/, /Cart unavailable/]) {
    assert.match(report, label);
  }
  for (const value of [firstCommit, nextCommit, (await snapshotSite(before)).digest, (await snapshotSite(after)).digest]) {
    assert.ok(report.includes(value), 'report contains the recorded build identifier');
  }
  const normalizedPath = path => path.replaceAll('\\', '/').toLowerCase();
  assert.ok(!normalizedPath(report).includes(normalizedPath(await realpath(process.env.PREVIEW_BROWSER))),
    'the report omits the local browser executable path');
  assert.match(report, /Changed pixels<\/dt><dd>[1-9][0-9,]* of [0-9,]+/);
  assert.match(report, /alt="Screenshot with changed pixels highlighted"/);
  const images = [...report.matchAll(/src="data:image\/png;base64,([^"]+)"/g)].map(match => Buffer.from(match[1], 'base64'));
  assert.equal(images.length, 3);
  for (const image of images) assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(new Set(images.map(image => image.toString('base64'))).size, 3,
    'the two pages and their visual difference produce distinct images');
  await run(after, before, 'recovered.html');
  const recovered = await readFile(join(directory, 'recovered.html'), 'utf8');
  assert.match(recovered, /Newly passing/i);
  assert.ok(recovered.includes('Cart unavailable'));
  assert.ok(recovered.includes('Checkout ready'));
});
