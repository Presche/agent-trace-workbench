import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { compareScreenshotSets } from './screenshot-set.mjs';

function chunk(type, bytes) {
  const result = Buffer.alloc(12 + bytes.length);
  result.writeUInt32BE(bytes.length);
  result.write(type, 4);
  bytes.copy(result, 8);
  let crc = 0xffffffff;
  for (const byte of result.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  result.writeUInt32BE(~crc >>> 0, result.length - 4);
  return result;
}

function png(width = 1, color = 0, { extra, filter = 0 } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = Buffer.alloc(1 + width * 3, color);
  pixels[0] = filter;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    ...(extra ? [chunk('tEXt', Buffer.concat([Buffer.from('Note\0'), extra]))] : []),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'screenshot-set-'));
  t.after(async () => {
    assert.equal(dirname(await realpath(root)), parent);
    await rm(root, { recursive: true, force: true });
  });
  const before = join(root, 'before');
  const after = join(root, 'after');
  await Promise.all([mkdir(before), mkdir(after)]);
  async function put(directory, path, bytes) {
    const target = join(directory, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    return target;
  }
  return { root, before, after, put };
}

test('matches exact relative paths and compares decoded pixels in ordinal order', async t => {
  const { before, after, put } = await fixture(t);
  const black = png();
  const white = png(1, 255);
  const wide = png(2);
  await Promise.all([
    put(before, 'views/home.PNG', black), put(after, 'views/home.PNG', white),
    put(before, 'logo.png', black), put(after, 'logo.png', png(1, 0, { extra: Buffer.from('same pixels') })),
    put(before, 'Case.png', black), put(after, 'case.png', white),
    put(before, 'wide.png', black), put(after, 'wide.png', wide),
    put(after, 'ignore.jpg', white), put(before, 'images/readme.txt', black),
  ]);
  const report = await compareScreenshotSets(before, after, { includeImages: true });
  assert.deepEqual(report.counts, { added: 1, removed: 1, unchanged: 1, changed: 1, resized: 1, unsupported: 0 });
  assert.deepEqual(report.rows.map(({path, status}) => [path, status]), [
    ['Case.png', 'removed'], ['case.png', 'added'], ['logo.png', 'unchanged'],
    ['views/home.PNG', 'changed'], ['wide.png', 'resized'],
  ]);
  const [removed, added, unchanged, changed, resized] = report.rows;
  assert.deepEqual(removed.beforeImage, black);
  assert.deepEqual(added.afterImage, white);
  assert.equal(removed.afterImage, undefined);
  assert.equal(added.beforeImage, undefined);
  assert.deepEqual(unchanged, { path: 'logo.png', status: 'unchanged', beforeSize: { width: 1, height: 1 },
    afterSize: { width: 1, height: 1 }, changedPixels: 0, totalPixels: 1, bounds: null });
  assert.deepEqual(changed.bounds, { x: 0, y: 0, width: 1, height: 1 });
  assert.equal(changed.changedPixels, 1);
  assert.equal(changed.totalPixels, 1);
  assert.deepEqual(changed.beforeImage, black);
  assert.deepEqual(changed.afterImage, white);
  assert.ok(Buffer.isBuffer(changed.overlay));
  assert.deepEqual(resized.beforeSize, { width: 1, height: 1 });
  assert.deepEqual(resized.afterSize, { width: 2, height: 1 });
  assert.equal(resized.changedPixels, undefined);
  assert.equal(report.evidenceBytes, 3 * black.length + 2 * white.length + wide.length + changed.overlay.length);
  const plain = await compareScreenshotSets(before, after);
  assert.deepEqual(plain.counts, report.counts);
  assert.equal(plain.evidenceBytes, 0);
  for (const row of plain.rows) {
    assert.equal(row.beforeImage ?? row.afterImage ?? row.overlay ?? row.evidenceOmitted, undefined);
  }
});

test('malformed matches, malformed additions, and invalid resize candidates remain unsupported', async t => {
  const { before, after, put } = await fixture(t);
  const corrupt = png(1, 0, { filter: 5 });
  await Promise.all([
    put(before, 'broken.png', corrupt), put(after, 'broken.png', corrupt),
    put(before, 'resize.png', png(2)), put(after, 'resize.png', corrupt),
    put(after, 'not-a-png.PNG', Buffer.from('oops')),
    put(before, 'oversize.png', Buffer.alloc(0)).then(path => truncate(path, 24 * 1024 * 1024 + 1)),
  ]);
  const report = await compareScreenshotSets(before, after, { includeImages: true });
  assert.equal(report.counts.unsupported, 4);
  assert.equal(report.evidenceBytes, 0);
  assert.ok(report.rows.every(row => row.status === 'unsupported' && row.reason));
  assert.match(report.rows.find(row => row.path === 'oversize.png').reason, /24 MiB/);
});

test('identical encoded PNGs retain validated dimensions and pixel counts', async t => {
  const { before, after, put } = await fixture(t);
  const image = png(2);
  await Promise.all([put(before, 'wide.png', image), put(after, 'wide.png', image)]);
  const { rows } = await compareScreenshotSets(before, after, { includeImages: true });
  assert.deepEqual(rows, [{ path: 'wide.png', status: 'unchanged', beforeSize: { width: 2, height: 1 },
    afterSize: { width: 2, height: 1 }, changedPixels: 0, totalPixels: 2, bounds: null }]);
});

test('embeds complete evidence sets within the shared budget and reports later omissions', async t => {
  const { before, after, put } = await fixture(t);
  const padded = png(1, 0, { extra: Buffer.alloc(4 * 1024 * 1024, 65) });
  await Promise.all([put(after, 'a.png', padded), put(after, 'b.png', padded), put(after, 'c.png', png())]);
  const report = await compareScreenshotSets(before, after, { includeImages: true });
  assert.equal(report.counts.added, 3);
  assert.ok(Buffer.isBuffer(report.rows[0].afterImage));
  assert.equal(report.rows[1].evidenceOmitted, true);
  assert.equal(report.rows[1].afterImage, undefined);
  assert.ok(Buffer.isBuffer(report.rows[2].afterImage));
  assert.equal(report.evidenceBytes, padded.length + png().length);
});

test('allows empty input sets and rejects non-directory roots', async t => {
  const { before, after, put } = await fixture(t);
  const report = await compareScreenshotSets(before, after);
  assert.deepEqual(report.rows, []);
  assert.deepEqual(report.skippedSymlinks, { before: 0, after: 0 });
  const file = await put(before, 'capture.png', png());
  await assert.rejects(compareScreenshotSets(file, after), /directory/);
});

test('skips nested symlink directories and rejects linked roots', async t => {
  const { root, before, after, put } = await fixture(t);
  const external = join(root, 'external');
  await put(external, 'secret.png', png());
  const link = join(before, 'linked');
  try {
    await symlink(external, link, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    return t.skip('This Windows account cannot create a directory junction.');
  }
  const report = await compareScreenshotSets(before, after);
  assert.deepEqual(report.rows, []);
  assert.deepEqual(report.skippedSymlinks, { before: 1, after: 0 });
  await assert.rejects(compareScreenshotSets(link, after), /directory/);
});

test('rejects oversized PNG sets before decoding them', async t => {
  const { before, after, put } = await fixture(t);
  for (let start = 0; start < 257; start += 32) {
    const size = Math.min(32, 257 - start);
    await Promise.all(Array.from({ length: size }, (_, index) => put(before, start + index + '.png', Buffer.alloc(0))));
  }
  await assert.rejects(compareScreenshotSets(before, after), /256-PNG limit/);
});
