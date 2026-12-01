import { deflateSync, inflateSync } from 'node:zlib';

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxPixels = 4_000_000;
const maxFileBytes = 24 * 1024 * 1024;
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  for (let bit = 0; bit < 8; bit++) byte = (byte >>> 1) ^ ((byte & 1) ? 0xedb88320 : 0);
  return byte >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function readChunks(input) {
  if (!(input instanceof Uint8Array) || input.byteLength > maxFileBytes) return null;
  const file = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (!file.subarray(0, 8).equals(signature)) return null;
  let width, height, channels;
  const compressed = [];
  let paletteSeen = false;
  let dataEnded = false;
  let offset = 8;
  for (let count = 0; count < 8192 && offset + 12 <= file.length; count++) {
    const length = file.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (end + 4 > file.length) return null;
    const type = file.toString('latin1', offset + 4, offset + 8);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)) return null;
    if (crc32(file.subarray(offset + 4, end)) !== file.readUInt32BE(end)) return null;
    const data = file.subarray(offset + 8, end);
    offset = end + 4;
    if (count === 0 && type !== 'IHDR') return null;
    if (type !== 'IDAT' && compressed.length) dataEnded = true;
    switch (type) {
      case 'IHDR':
        if (count !== 0 || length !== 13) return null;
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        if (!width || !height || width * height > maxPixels) return null;
        if (data[8] !== 8 || (data[9] !== 2 && data[9] !== 6)) return null;
        if (data[10] || data[11] || data[12]) return null;
        channels = data[9] === 2 ? 3 : 4;
        break;
      case 'PLTE':
        if (paletteSeen || compressed.length || !length || length > 768 || length % 3) return null;
        paletteSeen = true;
        break;
      case 'IDAT':
        if (dataEnded) return null;
        compressed.push(data);
        break;
      case 'IEND':
        if (length || !compressed.length || offset !== file.length) return null;
        return { width, height, channels, compressed: Buffer.concat(compressed) };
      default:
        // Color-key transparency and animated PNGs need additional decoding.
        if (/^[A-Z]/.test(type) || ['tRNS', 'acTL', 'fcTL', 'fdAT'].includes(type)) return null;
    }
  }
  return null;
}

function paeth(left, up, corner) {
  const estimate = left + up - corner;
  const a = Math.abs(estimate - left);
  const b = Math.abs(estimate - up);
  const c = Math.abs(estimate - corner);
  if (a <= b && a <= c) return left;
  return b <= c ? up : corner;
}

function decodePixels({ width, height, channels, compressed }) {
  const stride = width * channels + 1;
  const expectedBytes = stride * height;
  let rows;
  try {
    const { buffer, engine } = inflateSync(compressed, { info: true, maxOutputLength: expectedBytes });
    if (buffer.length !== expectedBytes || engine.bytesWritten !== compressed.length) return null;
    rows = buffer;
  } catch {
    return null;
  }
  const pixels = Buffer.allocUnsafe(width * height * 3);
  for (let y = 0; y < height; y++) {
    const start = y * stride + 1;
    const end = start + stride - 1;
    const filter = rows[start - 1];
    if (filter > 4) return null;
    if (filter !== 0) {
      for (let i = start; i < end; i++) {
        const left = i - start >= channels ? rows[i - channels] : 0;
        const up = y ? rows[i - stride] : 0;
        const corner = y && i - start >= channels ? rows[i - stride - channels] : 0;
        if (filter === 1) rows[i] += left;
        else if (filter === 2) rows[i] += up;
        else if (filter === 3) rows[i] += (left + up) >>> 1;
        else rows[i] += paeth(left, up, corner);
      }
    }
    let dest = y * width * 3;
    if (channels === 3) {
      rows.copy(pixels, dest, start, end);
    } else {
      for (let i = start; i < end; i += 4) {
        const alpha = rows[i + 3];
        for (let c = 0; c < 3; c++) {
          pixels[dest++] = Math.round((rows[i + c] * alpha + 255 * (255 - alpha)) / 255);
        }
      }
    }
  }
  return pixels;
}

function chunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
  return out;
}

function encodeOverlay(width, height, rows) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

export function compareScreenshots(baselinePng, candidatePng) {
  const baseline = readChunks(baselinePng);
  const candidate = readChunks(candidatePng);
  if (!baseline || !candidate || baseline.width !== candidate.width || baseline.height !== candidate.height) return null;
  const before = decodePixels(baseline);
  const after = decodePixels(candidate);
  if (!before || !after) return null;

  const { width, height } = candidate;
  const rows = Buffer.alloc((1 + width * 3) * height);
  let changedPixels = 0;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const dest = i + y + 1;
      const r = after[i], g = after[i + 1], b = after[i + 2];
      if (before[i] === r && before[i + 1] === g && before[i + 2] === b) {
        const gray = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
        rows.fill(gray, dest, dest + 3);
      } else {
        rows[dest] = 214;
        rows[dest + 1] = 0;
        rows[dest + 2] = 102;
        changedPixels++;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  const bounds = changedPixels ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null;
  return { width, height, changedPixels, totalPixels: width * height, bounds, overlay: encodeOverlay(width, height, rows) };
}
