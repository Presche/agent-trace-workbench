import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { compareScreenshots, inspectScreenshot } from './pixel-diff.mjs';

const maxEntriesPerSet = 4_096;
const maxPngsPerSet = 256;
const maxFileBytes = 24 * 1024 * 1024;
const maxInputBytes = 256 * 1024 * 1024;
const maxEvidenceBytes = 8 * 1024 * 1024;

async function checkPath(path) {
  if (relative(path, await realpath(path)) !== '') {
    throw new Error('A screenshot path changed or points through a symbolic link.');
  }
}

async function indexDirectory(directory) {
  const requested = resolve(directory);
  if (!(await lstat(requested)).isDirectory()) {
    throw new Error('Each screenshot input must be a directory. Symbolic link roots are unsupported.');
  }
  const root = await realpath(requested);
  const files = new Map();
  const pending = [''];
  let entries = 0;
  let skippedSymlinks = 0;
  while (pending.length) {
    const prefix = pending.pop();
    const current = join(root, prefix);
    await checkPath(current);
    for await (const entry of await opendir(current)) {
      if (++entries > maxEntriesPerSet) throw new Error('Screenshot directory exceeds the 4,096-entry limit.');
      const key = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isSymbolicLink()) {
        skippedSymlinks++;
      } else if (entry.isDirectory()) {
        pending.push(key);
      } else if (entry.isFile() && /\.png$/i.test(entry.name)) {
        if (files.size >= maxPngsPerSet) throw new Error('Screenshot directory exceeds the 256-PNG limit.');
        files.set(key, join(root, key));
      }
    }
  }
  return { files, skippedSymlinks };
}

async function readPng(path, budget) {
  if (!path) return null;
  await checkPath(path);
  const listed = await lstat(path);
  if (!listed.isFile()) throw new Error('A screenshot was replaced before comparison.');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || listed.dev !== stat.dev || listed.ino !== stat.ino) {
      throw new Error('A screenshot was replaced before comparison.');
    }
    if (stat.size > maxFileBytes) return null;
    if (stat.size > budget.remaining) throw new Error('Screenshot inputs exceed the combined 256 MiB limit.');
    budget.remaining -= stat.size;
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const end = await handle.stat();
    if (offset !== bytes.length || end.size !== stat.size || end.mtimeMs !== stat.mtimeMs) {
      throw new Error('A screenshot changed while being read. Finish capturing before comparing.');
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

function classify(path, before, after, hasBefore, hasAfter) {
  const row = { path, status: 'unsupported' };
  if ((hasBefore && !before) || (hasAfter && !after)) {
    row.reason = 'A PNG exceeds the 24 MiB per-file limit.';
    return { row };
  }
  // Header bytes only select the decoding path. Every verdict requires a full decode.
  if (before && after && before.length >= 24 && after.length >= 24
      && before.subarray(16, 24).equals(after.subarray(16, 24))) {
    let comparison;
    if (before.equals(after)) {
      const size = inspectScreenshot(before);
      if (size) comparison = { ...size, changedPixels: 0, totalPixels: size.width * size.height, bounds: null };
    } else {
      comparison = compareScreenshots(before, after);
    }
    if (comparison) {
      const { width, height, changedPixels, totalPixels, bounds, overlay } = comparison;
      Object.assign(row, {
        status: changedPixels ? 'changed' : 'unchanged',
        beforeSize: { width, height }, afterSize: { width, height }, changedPixels, totalPixels, bounds,
      });
      return { row, overlay };
    }
  } else {
    if (before) row.beforeSize = inspectScreenshot(before) ?? undefined;
    if (after) row.afterSize = inspectScreenshot(after) ?? undefined;
    if ((!hasBefore || row.beforeSize) && (!hasAfter || row.afterSize)) {
      row.status = !hasBefore ? 'added' : !hasAfter ? 'removed' : 'resized';
      return { row };
    }
  }
  row.reason = 'Invalid or unsupported PNG encoding.';
  return { row };
}

export async function compareScreenshotSets(beforeDir, afterDir, { includeImages = false } = {}) {
  const baseline = await indexDirectory(beforeDir);
  const candidate = await indexDirectory(afterDir);
  const paths = [...new Set([...baseline.files.keys(), ...candidate.files.keys()])].sort();
  const counts = { added: 0, removed: 0, unchanged: 0, changed: 0, resized: 0, unsupported: 0 };
  const rows = [];
  const budget = { remaining: maxInputBytes };
  let evidenceBytes = 0;
  for (const path of paths) {
    const beforePath = baseline.files.get(path);
    const afterPath = candidate.files.get(path);
    const before = await readPng(beforePath, budget);
    const after = await readPng(afterPath, budget);
    const { row, overlay } = classify(path, before, after, !!beforePath, !!afterPath);
    counts[row.status]++;
    if (includeImages && row.status !== 'unchanged' && row.status !== 'unsupported') {
      const size = (before?.length ?? 0) + (after?.length ?? 0) + (overlay?.length ?? 0);
      if (size > maxEvidenceBytes - evidenceBytes) {
        row.evidenceOmitted = true;
      } else {
        if (before) row.beforeImage = before;
        if (after) row.afterImage = after;
        if (overlay) row.overlay = overlay;
        evidenceBytes += size;
      }
    }
    rows.push(row);
  }
  return { rows, counts, skippedSymlinks: { before: baseline.skippedSymlinks, after: candidate.skippedSymlinks }, evidenceBytes };
}
