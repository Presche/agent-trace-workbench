import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { deflateSync, inflateSync } from 'node:zlib';
import { compareRgb } from './pixel-core.mjs';
import { compareScreenshots } from './pixel-diff.mjs';

const signature = Buffer.from('89504e470d0a1a0a', 'hex');

test('embedded RGB comparison runs standalone with contiguous RGB rows', () => {
  const result = runInNewContext(`(${compareRgb.toString()})(
    Uint8Array.of(255, 0, 0, 0, 128, 0), Uint8Array.of(255, 0, 0, 0, 129, 0), 1, 2)`);
  assert.equal(result.totalPixels, 2);
  assert.equal(result.changedPixels, 1);
  assert.deepEqual({ ...result.bounds }, { x: 0, y: 1, width: 1, height: 1 });
  assert.deepEqual([...result.overlayRgb], [54, 54, 54, 214, 0, 102]);
  const single = Uint8Array.of(1, 2, 3);
  assert.equal(compareRgb(single, single.subarray(1), 1, 1), null);
  assert.equal(compareRgb(single, single, 1, 4_000_001), null);
});

function chunk(type, data) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(~crc >>> 0);
  return Buffer.concat([size, body, checksum]);
}

function png({ width = 1, height = 1, channels = 3, raw = [0, 1, 2, 3], compressed,
  depth = 8, color, interlace = 0, extra = [] } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  header[9] = color ?? (channels === 3 ? 2 : 6);
  header[12] = interlace;
  const data = compressed ?? deflateSync(Buffer.from(raw));
  return Buffer.concat([signature, chunk('IHDR', header), ...extra,
    chunk('IDAT', data.subarray(0, 5)), chunk('IDAT', data.subarray(5)), chunk('IEND', Buffer.alloc(0))]);
}

function filtered(pixels, width, channels, filters) {
  const bytes = [];
  for (const [y, filter] of filters.entries()) {
    bytes.push(filter);
    for (let column = 0; column < width * channels; column++) {
      const i = y * width * channels + column;
      const left = column >= channels ? pixels[i - channels] : 0;
      const up = y ? pixels[i - width * channels] : 0;
      const corner = y && column >= channels ? pixels[i - width * channels - channels] : 0;
      const neighbors = [left, up, corner];
      const estimate = left + up - corner;
      const distances = neighbors.map(value => Math.abs(value - estimate));
      const predictor = [0, left, up, Math.floor((left + up) / 2),
        neighbors[distances.indexOf(Math.min(...distances))]][filter];
      bytes.push((pixels[i] - predictor + 256) % 256);
    }
  }
  return bytes;
}

test('all five PNG filters reconstruct the same RGB and RGBA images across row boundaries', () => {
  for (const channels of [3, 4]) {
    const width = 5, height = 6;
    const pixels = Array.from({ length: width * height * channels }, (_, i) => (i * 73 + (i % 9) * 31) % 256);
    const config = { width, height, channels };
    const plain = png({ ...config, raw: filtered(pixels, width, channels, Array(height).fill(0)) });
    const other = png({ ...config, raw: filtered(pixels, width, channels, [4, 1, 2, 3, 4, 0]) });
    const diff = compareScreenshots(plain, other);
    assert.equal(diff.changedPixels, 0);
    assert.equal(diff.totalPixels, 30);
    assert.equal(diff.bounds, null);
    assert.deepEqual(compareScreenshots(other, plain).overlay, diff.overlay);
  }
});

test('one-level channel changes count exactly, with inclusive bounds and a readable grayscale overlay', () => {
  const setup = { width: 4, height: 3 };
  const pixels = Array(36).fill(40);
  const next = [...pixels];
  next[(1 * 4 + 1) * 3] = 41;
  next[(2 * 4 + 3) * 3 + 2] = 39;
  const getPng = p => png({ ...setup, raw: filtered(p, 4, 3, [0, 0, 0]) });
  const diff = compareScreenshots(getPng(pixels), getPng(next));
  assert.equal(diff.width, 4);
  assert.equal(diff.height, 3);
  assert.equal(diff.changedPixels, 2);
  assert.equal(diff.totalPixels, 12);
  assert.deepEqual(diff.bounds, { x: 1, y: 1, width: 3, height: 2 });
  assert.ok(diff.overlay.subarray(0, 8).equals(signature));
  // The generated RGB overlay uses one IDAT after its 13-byte IHDR.
  const rows = inflateSync(diff.overlay.subarray(41, 41 + diff.overlay.readUInt32BE(33)));
  assert.deepEqual([...rows.subarray(1, 4)], [40, 40, 40]);
  assert.deepEqual([...rows.subarray(17, 20)], [214, 0, 102]);
  assert.deepEqual([...rows.subarray(36, 39)], [214, 0, 102]);
  assert.equal(compareScreenshots(diff.overlay, diff.overlay).changedPixels, 0);
});

test('alpha is composited on white before comparing RGB and RGBA', () => {
  const transparent = png({ channels: 4, raw: [0, 13, 72, 91, 0] });
  const white = png({ raw: [0, 255, 255, 255] });
  assert.equal(compareScreenshots(transparent, white).changedPixels, 0);
  const translucent = png({ channels: 4, raw: [0, 1, 20, 251, 128] });
  assert.equal(compareScreenshots(translucent, png({ raw: [0, 128, 137, 253] })).changedPixels, 0);
  assert.deepEqual(compareScreenshots(translucent, white).bounds, { x: 0, y: 0, width: 1, height: 1 });
});

test('mismatched, unsupported, corrupt and oversized inputs return null', () => {
  const valid = png();
  const badCrc = Buffer.from(valid);
  badCrc[29] ^= 1;
  const cases = [
    null, {}, valid.subarray(0, 10), valid.subarray(0, -1), badCrc, Buffer.concat([valid, Buffer.from([0])]),
    png({ width: 2, raw: [0, 1, 2, 3, 4, 5, 6] }), png({ width: 0 }), png({ width: 4000001 }),
    png({ depth: 16 }), png({ color: 3 }), png({ interlace: 1 }), png({ raw: [5, 0, 0, 0] }),
    png({ raw: [0, 0, 0] }), png({ raw: Buffer.alloc(100_000) }), png({ compressed: Buffer.from([1, 2, 3]) }),
    png({ compressed: Buffer.concat([deflateSync(Buffer.from([0, 1, 2, 3])), Buffer.from([0])]) }),
    png({ extra: [chunk('tRNS', Buffer.alloc(6))] }), png({ extra: [chunk('WXYZ', Buffer.alloc(0))] }),
    Buffer.alloc(24 * 1024 * 1024 + 1),
  ];
  for (const item of cases) assert.equal(compareScreenshots(valid, item), null);
});
