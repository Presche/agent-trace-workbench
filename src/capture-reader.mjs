import { createCodexHistoryReader, readHistoryGitAnchor } from './codex-history.mjs';
import { MAX_INPUT_BYTES, normalizeTrace } from './workbench.mjs';

export const MAX_HISTORY_BYTES = 64 * 1024 * 1024;
const DECODE_BLOCK_BYTES = 64 * 1024;

function isHistoryHeader(line) {
  try { return JSON.parse(line)?.type === 'session_meta'; } catch { return false; }
}

function checkCaptureSize(size) {
  if (size > MAX_HISTORY_BYTES) throw new Error('Capture exceeds the 64 MiB limit.');
}

function decode(decoder, bytes) {
  try {
    return bytes === undefined ? decoder.decode() : decoder.decode(bytes, { stream: true });
  } catch {
    throw new Error('Capture must be valid UTF-8.');
  }
}

export async function readHistoryAnchorStream(chunks, { size } = {}) {
  checkCaptureSize(size);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytesRead = 0, tail = '';
  for await (const chunk of chunks) {
    bytesRead += chunk.byteLength;
    checkCaptureSize(bytesRead);
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      // Decode through the newline only. Later rows aren't evidence about the starting commit.
      tail += decode(decoder, chunk.subarray(start, end + 1));
      if (tail.trim()) return readHistoryGitAnchor(tail);
      tail = '';
      start = end + 1;
    }
    tail += decode(decoder, chunk.subarray(start));
  }
  return readHistoryGitAnchor(tail + decode(decoder));
}

export async function readTraceStream(chunks, { size, onProgress } = {}) {
  checkCaptureSize(size);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let format, history, leadingBlankLines = 0, bytesRead = 0, tail = '', fallback = '';

  function checkOrdinarySize() {
    if (bytesRead > MAX_INPUT_BYTES || size > MAX_INPUT_BYTES) throw new Error('Capture exceeds the 10 MiB limit.');
  }

  function acceptLine(line) {
    if (format === undefined) {
      if (!line.trim()) {
        leadingBlankLines++;
        return;
      }
      format = isHistoryHeader(line) ? 'history' : 'ordinary';
      if (format === 'ordinary') {
        checkOrdinarySize();
        return;
      }
      fallback = '';
      history = createCodexHistoryReader(leadingBlankLines);
    }
    history.push(line);
  }

  function consume(text) {
    if (format !== 'history') {
      if (format === 'ordinary') checkOrdinarySize();
      // Keep the original small input for formats whose parser needs the entire document.
      fallback = bytesRead <= MAX_INPUT_BYTES ? fallback + text : '';
      if (format === 'ordinary') return;
    }
    let start = 0;
    for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
      acceptLine(tail + text.slice(start, end));
      tail = '';
      if (format === 'ordinary') return;
      start = end + 1;
    }
    tail += text.slice(start);
  }

  for await (const chunk of chunks) {
    checkCaptureSize(bytesRead + chunk.byteLength);
    // An iterable may supply a whole file as one chunk. Decode only a window at a time.
    for (let start = 0; start < chunk.byteLength; start += DECODE_BLOCK_BYTES) {
      const block = chunk.subarray(start, start + DECODE_BLOCK_BYTES);
      bytesRead += block.byteLength;
      consume(decode(decoder, block));
    }
    onProgress?.({ bytesRead, totalBytes: size });
  }
  consume(decode(decoder));
  if (tail) acceptLine(tail);
  if (format === 'history') return history.finish();
  checkOrdinarySize();
  return normalizeTrace(fallback);
}
