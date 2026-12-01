import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { readTraceStream } from '../src/capture-reader.mjs';
import { compareTraces, normalizeTrace } from '../src/workbench.mjs';

const fixture = await readFile(new URL('../fixtures/t3-thread-snapshot.json', import.meta.url), 'utf8');

test('reads a thread show JSON export through both supported intake paths', async () => {
  const direct = normalizeTrace(fixture);
  const bytes = Buffer.from(fixture);
  const streamed = await readTraceStream([bytes.subarray(0, 17), bytes.subarray(17)], { size: bytes.length });
  assert.deepEqual(streamed, direct);
  assert.deepEqual(direct, {
    format: 't3-snapshot', diagnostics: [],
    groups: [{ id: 'snapshot-1', label: 'T3 thread', steps: [], snapshot: {
      status: 'waiting', runCount: 1, itemCount: 4, pendingRequestCount: 1, hasError: false,
    } }],
  });
});

test('retains only documented status and count facts even when message and error text were exported', () => {
  const data = JSON.parse(fixture);
  Object.assign(data.thread, { threadId: 'private-thread', title: 'private-title', worktreePath: '/private/path',
    branch: 'private-branch', model: 'private-model', latestRunId: 'private-run' });
  data.messages = ['system', 'user', 'assistant'].map(role => ({ role, runId: null, text: 'private-content' }));
  data.error = 'private-diagnostic';
  const trace = normalizeTrace(JSON.stringify(data));
  assert.equal(trace.groups[0].snapshot.hasError, true);
  assert.deepEqual(trace.groups[0].steps, []);
  assert.deepEqual(trace.diagnostics, []);
  assert.doesNotMatch(JSON.stringify(trace), /private|worktreePath|createdAt|latestRunId/);
});

test('all pinned statuses remain distinct, including idle, waiting, cancelled and rolled back', () => {
  const data = JSON.parse(fixture);
  for (const status of ['idle', 'preparing', 'queued', 'starting', 'running', 'waiting', 'completed',
    'interrupted', 'failed', 'cancelled', 'rolled_back']) {
    data.thread.status = status;
    const trace = normalizeTrace(JSON.stringify(data));
    assert.equal(trace.groups[0].snapshot.status, status);
    assert.deepEqual(trace.diagnostics, []);
  }
});

test('invalid fields are reported without echoing input or filling in a status or counts', () => {
  const data = JSON.parse(fixture);
  data.thread.status = 'private-unknown-state';
  delete data.thread.itemCount;
  data.thread.runCount = -1;
  data.thread.pendingRequestCount = 1.5;
  data.error = { unexpected: 'private-error-text' };
  const trace = normalizeTrace(JSON.stringify(data));
  assert.deepEqual(trace.groups[0].snapshot, { status: null, runCount: null, itemCount: null,
    pendingRequestCount: null, hasError: null });
  assert.equal(trace.diagnostics[0].severity, 'error');
  assert.doesNotMatch(JSON.stringify(trace), /private/);
  const malformed = JSON.parse(fixture);
  malformed.messages = [{ text: 'private-message', role: 'unknown' }];
  assert.equal(normalizeTrace(JSON.stringify(malformed)).diagnostics[0].severity, 'error');
});

test('unrelated JSON and MCP page results cannot be mistaken for a thread show snapshot', () => {
  assert.throws(() => normalizeTrace(JSON.stringify({ thread: { title: 'example', status: 'completed' },
    messages: [], error: null })), /Unsupported run file/);
  assert.throws(() => normalizeTrace(JSON.stringify({ thread: JSON.parse(fixture).thread,
    recentRuns: [], items: [], nextPosition: null, hasMore: false })), /Unsupported run file/);
});

test('step comparison cannot silently report equal results for an empty snapshot timeline', () => {
  const snapshot = normalizeTrace(fixture);
  const other = normalizeTrace('{"type":"thread.started","thread_id":"example"}');
  for (const [left, right] of [[snapshot, snapshot], [snapshot, other], [other, snapshot]]) {
    assert.throws(() => compareTraces(left, right), /snapshots contain no recorded step history/i);
  }
});
