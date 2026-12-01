import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MAX_HISTORY_BYTES, readHistoryAnchorStream, readTraceStream } from '../src/capture-reader.mjs';
import { MAX_INPUT_BYTES, normalizeTrace } from '../src/workbench.mjs';

const header = JSON.stringify({ type: 'session_meta', payload: { id: 'private-🔒' } });
const event = type => JSON.stringify({ type: 'event_msg', payload: { type, turn_id: 'private-turn' } });
const fixture = name => readFile(new URL('../fixtures/' + name, import.meta.url), 'utf8');

test('UTF-8, BOM, CRLF, leading blanks and a final record can span arbitrary byte boundaries', async () => {
  const input = '\uFEFF\r\n  \r\n' + [header, event('task_started'), event('task_complete')].join('\r\n');
  const bytes = Buffer.from(input);
  const progress = [];
  async function* singleBytes() {
    for (let i = 0; i < bytes.length; i++) yield bytes.subarray(i, i + 1);
  }
  const trace = await readTraceStream(singleBytes(), { size: bytes.length, onProgress: p => progress.push(p) });
  assert.deepEqual(trace, normalizeTrace(input));
  assert.equal(trace.groups[0].steps[0].line, 4);
  assert.deepEqual(progress.at(-1), { bytesRead: bytes.length, totalBytes: bytes.length });
  assert.ok(progress.every((p, i) => p.bytesRead > (progress[i - 1]?.bytesRead ?? 0)));
  assert.doesNotMatch(JSON.stringify(trace), /private|🔒/u);
});

test('ordinary captures pass through their existing normalizers', async () => {
  for (const name of ['codex-baseline.jsonl', 'acp-baseline.jsonl', 'otlp-baseline.json']) {
    const input = await fixture(name);
    assert.deepEqual(await readTraceStream(new Blob([input]).stream()), normalizeTrace(input));
  }
  const preamble = '\n'.repeat(200_001);
  const otlp = preamble + await fixture('otlp-baseline.json');
  assert.deepEqual(await readTraceStream(new Blob([otlp]).stream()), normalizeTrace(otlp));
  await assert.rejects(readTraceStream(new Blob([preamble, header]).stream()), /200,000 lines/);
});

test('a file above 10 MiB imports and drops private payloads while preserving later evidence', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'trace-history-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'session.jsonl');
  const ignored = JSON.stringify({ type: 'turn_context', payload: { private: 'x'.repeat(192) } }) + '\n';
  const block = ignored.repeat(256);
  async function* records() {
    yield header + '\n' + event('task_started') + '\n';
    for (let i = 0; i < 200; i++) yield block;
    yield event('task_complete');
  }
  await writeFile(path, records());
  const { size } = await stat(path);
  assert.ok(size > MAX_INPUT_BYTES);
  const trace = await readTraceStream(createReadStream(path), { size });
  assert.equal(trace.format, 'codex-history');
  assert.deepEqual(trace.diagnostics, []);
  const [turn] = trace.groups[0].steps;
  assert.equal(turn.state, 'ok');
  assert.equal(turn.line, 2);
  assert.equal(turn.endLine, 3 + 200 * 256);
  assert.doesNotMatch(JSON.stringify(trace), /private|xxxx/);
});

test('capture limits apply to declared sizes and to the bytes actually received', async () => {
  const cli = Buffer.from('{"type":"thread.started","thread_id":"private"}\n');
  await assert.rejects(readTraceStream([cli], { size: MAX_INPUT_BYTES + 1 }), /10 MiB limit/);
  const spaces = Buffer.alloc(64 * 1024, 32);
  async function* oversizedOrdinary() {
    yield cli;
    for (let i = 0; i < MAX_INPUT_BYTES / spaces.length; i++) yield spaces;
  }
  await assert.rejects(readTraceStream(oversizedOrdinary(), { size: 1 }), /10 MiB limit/);
  for (const read of [readTraceStream, readHistoryAnchorStream]) {
    await assert.rejects(read([], { size: MAX_HISTORY_BYTES + 1 }), /64 MiB limit/);
    await assert.rejects(read([new Uint8Array(MAX_HISTORY_BYTES + 1)], { size: 1 }), /64 MiB limit/);
  }
});

test('invalid or incomplete UTF-8 fails without exposing raw content', async () => {
  for (const bytes of [[0xff], [0xf0, 0x9f]]) {
    await assert.rejects(readTraceStream([Buffer.from(header + '\nprivate'), Uint8Array.from(bytes)]),
      /^Error: Capture must be valid UTF-8\.$/);
  }
});

test('only malformed final JSON can be recovered, including after trailing whitespace', async () => {
  const prefix = Buffer.from(header + '\r\n' + event('task_started') + '\r\n{private');
  const trace = await readTraceStream([prefix, Buffer.from('\n \r\n')]);
  assert.deepEqual(trace.diagnostics.map(item => [item.code, item.line]),
    [['history_truncated', 3], ['history_incomplete_turn', 2]]);
  await assert.rejects(readTraceStream([prefix, Buffer.from('\n \n' + event('task_complete'))]),
    /^Error: Invalid Codex history record on line 3\.$/);
});

test('anchor lookup stops at the first nonblank physical header and validates its UTF-8', async () => {
  const commit = 'ab'.repeat(20);
  const line = JSON.stringify({ type: 'session_meta', payload: { id: 'private', git: { commit_hash: commit } } });
  async function* source() {
    yield Buffer.from('\uFEFF\r\n \n' + line.slice(0, 20));
    yield Buffer.concat([Buffer.from(line.slice(20) + '\r\n'), Buffer.from([0xff])]);
    assert.fail('must not read past the first header');
  }
  assert.deepEqual(await readHistoryAnchorStream(source()), { commit });
  assert.deepEqual(await readHistoryAnchorStream([Buffer.from('{}\n' + line)]), { commit: null });
  assert.deepEqual(await readHistoryAnchorStream([Buffer.from(line)]), { commit });
  await assert.rejects(readHistoryAnchorStream([Buffer.from([0xc3, 0x0a])]), /valid UTF-8/);
});
