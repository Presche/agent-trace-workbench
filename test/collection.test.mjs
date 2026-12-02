import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_COLLECTION_FILES, MAX_COLLECTION_GROUPS, appendRunReports, classifyRun, collectRuns, createRunCollection,
  selectReportRows } from '../src/collection.mjs';
import { summarizeRun } from '../src/review.mjs';
import { normalizeTrace } from '../src/workbench.mjs';

function codex(outcomes) {
  const events = [];
  for (const [index, outcome] of outcomes.entries()) {
    events.push({ type: 'thread.started', thread_id: 'private-thread-' + index }, { type: 'turn.started' });
    if (outcome) events.push({ type: outcome });
  }
  return normalizeTrace(events.map(event => JSON.stringify(event)).join('\n'));
}

test('triage distinguishes state at export from incomplete or unreadable evidence', () => {
  const base = {
    thread: { threadId: 't', projectId: 'p', providerInstanceId: 'a', latestRunId: null,
      runCount: 1, itemCount: 1, pendingRequestCount: 0 },
    messages: [], error: null,
  };
  const cases = [
    ['running', 0, 'recorded-active'], ['queued', 0, 'recorded-active'], ['waiting', 0, 'waiting'],
    ['running', 1, 'waiting'], ['completed', 0, 'finished'], ['idle', 0, 'unclear'],
    ['cancelled', 0, 'stopped'], ['failed', 1, 'failed'], ['unsupported', 3, 'unclear'],
  ];
  for (const [status, pendingRequestCount, category] of cases) {
    const trace = normalizeTrace(JSON.stringify({ ...base, thread: { ...base.thread, status, pendingRequestCount } }));
    const { rows: [row] } = collectRuns([{ name: 'snapshot.json', trace }]);
    assert.equal(classifyRun(row.summary), category, status);
  }
  const events = codex(['turn.completed', null, 'turn.failed']);
  const { rows } = collectRuns([{ name: 'events.jsonl', trace: events }, { error: true }]);
  assert.deepEqual(rows.map(row => classifyRun(row.summary)), ['failed', 'unclear', 'unreadable', 'finished']);
});

test('a selected report counts only included evidence, including a single source with multiple runs', () => {
  const trace = codex(['turn.completed', 'turn.failed', null]);
  const report = collectRuns([{ name: 'selected.jsonl', trace }, { name: 'private-unselected.json', error: true }]);
  assert.deepEqual(selectReportRows(report, [1, 0, 1, 50]), {
    counts: { files: 1, runs: 2, attention: 2, other: 0, unreadable: 0 },
    rows: report.rows.slice(0, 2),
  });
  assert.deepEqual(selectReportRows(report, new Set([2])), {
    counts: { files: 1, runs: 0, attention: 0, other: 0, unreadable: 1 },
    rows: [{ ...report.rows[2], fileIndex: 0 }],
  });
});

test('appended reports keep prior row indices and rebase only the new source-file indices', () => {
  const previous = collectRuns([{ name: 'same.jsonl', trace: codex(['turn.completed', 'turn.failed']) },
    { name: 'older-bad.json', error: true }]);
  const input = createRunCollection({ previousCounts: previous.counts });
  input.add({ name: 'same.jsonl', trace: codex([null]) });
  input.add({ name: '', error: true });
  const batch = input.finish();
  const merged = appendRunReports(previous, batch);

  assert.deepEqual(merged.counts, { files: 4, runs: 3, attention: 2, other: 1, unreadable: 2 });
  assert.deepEqual(merged.rows.slice(0, previous.rows.length), previous.rows);
  assert.strictEqual(merged.rows[0], previous.rows[0]);
  assert.deepEqual(batch.rows.map(row => [row.fileIndex, row.name]), [[0, 'same.jsonl'], [1, 'Capture 4']]);
  assert.deepEqual(merged.rows.slice(previous.rows.length).map(row => [row.fileIndex, row.name]),
    [[2, 'same.jsonl'], [3, 'Capture 4']]);
  assert.deepEqual(selectReportRows(merged, [0]), selectReportRows(previous, [0]));
});

test('an append shares the earlier file and group budgets without truncating a new capture', () => {
  const input = createRunCollection({ previousCounts: { files: 30, runs: 19_999 } });
  input.add({ name: 'too-many.jsonl', trace: codex(['turn.completed', 'turn.completed']) });
  input.add({ name: 'fits.jsonl', trace: codex(['turn.completed']) });
  assert.throws(() => input.add({ name: 'extra.jsonl', error: true }), /up to 32 capture files/);
  const result = input.finish();

  assert.deepEqual(result.counts, { files: 2, runs: 1, attention: 0, other: 1, unreadable: 1 });
  assert.deepEqual(result.rows.map(row => [row.fileIndex, row.name, row.reason]),
    [[0, 'too-many.jsonl', 'group-limit'], [1, 'fits.jsonl', undefined]]);
  assert.throws(() => createRunCollection({ previousCounts: { files: 0, runs: NaN } }), /Invalid existing collection budget/);
  assert.throws(() => appendRunReports(collectRuns(Array.from({ length: 31 }, () => ({ error: true }))), result),
    /up to 32 capture files/);
});

test('same-name captures stay independent and observed failures precede incomplete runs', () => {
  const first = codex(['turn.completed', null, 'turn.failed']);
  const second = codex(['turn.failed', 'turn.completed']);
  const items = [{ name: '/private/home/run.jsonl', trace: first },
    { name: 'C:\\private\\home\\run.jsonl', trace: second }, { name: 'broken', error: true }];
  const result = collectRuns(items);
  assert.deepEqual(result.counts, { files: 3, runs: 5, attention: 3, other: 2, unreadable: 1 });
  assert.deepEqual(result.rows.map(row => [row.fileIndex, row.groupId, row.category]), [
    [0, 'thread-3', 'attention'], [1, 'thread-1', 'attention'], [0, 'thread-2', 'attention'],
    [2, null, 'unreadable'], [0, 'thread-1', 'other'], [1, 'thread-2', 'other'],
  ]);
  assert.equal(result.rows[0].name, 'run.jsonl');
  assert.equal(result.rows[1].name, 'run.jsonl');
  assert.deepEqual(result.rows[0].summary, summarizeRun(first.format, first.groups[2]));
  assert.deepEqual(collectRuns(items), result);
});

test('a file-level parser error appears once alongside independent group evidence', () => {
  const trace = codex(['turn.completed', 'turn.failed']);
  trace.diagnostics.push({ severity: 'error', message: 'private parser data' });
  const report = collectRuns([{ name: 'many.jsonl', trace }]);
  assert.deepEqual(report.counts, { files: 1, runs: 2, attention: 1, other: 1, unreadable: 1 });
  assert.deepEqual(report.rows.map(row => row.summary?.outcome), ['failed', undefined, 'finished']);
  const single = codex(['turn.completed']);
  single.diagnostics.push(...trace.diagnostics);
  const partial = collectRuns([{ name: 'one.jsonl', trace: single }]);
  assert.equal(partial.rows[0].category, 'attention');
  assert.equal(partial.rows[0].summary.outcome, 'invalid');
  assert.equal(partial.counts.unreadable, 0);
});

test('a closed turn with a pending command still needs attention', () => {
  const trace = normalizeTrace([
    '{"type":"thread.started","thread_id":"example"}', '{"type":"turn.started"}',
    '{"type":"item.started","item":{"id":"a","type":"command_execution","status":"in_progress"}}',
    '{"type":"turn.completed"}'
  ].join('\n'));
  const { rows } = collectRuns([{ name: 'unfinished-command.jsonl', trace }]);
  assert.equal(rows[0].summary.outcome, 'finished');
  assert.equal(rows[0].summary.counts.pending, 1);
  assert.equal(rows[0].category, 'attention');
});

test('empty or unreadable captures remain visible without creating fictional runs', () => {
  const noGroups = normalizeTrace('{"resourceSpans":[]}');
  const report = collectRuns([
    { name: 'empty.json', trace: noGroups }, { name: '/x/bad.json', error: new Error('secret') },
    { name: '', trace: null },
  ]);
  assert.deepEqual(report.counts, { files: 3, runs: 0, attention: 0, other: 0, unreadable: 3 });
  assert.deepEqual(report.rows.map(row => row.name), ['empty.json', 'bad.json', 'Capture 3']);
  for (const row of report.rows) {
    assert.equal(row.groupId, null);
    assert.equal(row.groupLabel, 'Capture could not be reviewed');
    assert.equal(row.summary, null);
  }
  assert.doesNotMatch(JSON.stringify(report), /secret|resourceSpans|\/x\//);
});

test('only selected basenames and compact normalized evidence enter the output', () => {
  const events = [
    { type: 'thread.started', thread_id: 'private-session' }, { type: 'turn.started' },
    { type: 'item.completed', item: { type: 'command_execution', id: 'private-id',
      command: 'private-command', aggregated_output: 'private-stdout', exit_code: 3, status: 'failed' } },
    { type: 'item.completed', item: { type: 'agent_message', id: 'private-message', text: 'private-prompt' } },
    { type: 'turn.completed' }
  ];
  const trace = normalizeTrace(events.map(event => JSON.stringify(event)).join('\n'));
  trace.groups[0].steps[1].details.notes = 'private-extra-field';
  trace.diagnostics.push({ severity: 'warning', message: 'private-diagnostic' });
  const result = collectRuns([{ name: 'C:\\private-path\\review.jsonl', trace }]);
  const row = result.rows[0];
  assert.equal(row.summary.firstFailure.exitCode, 3);
  assert.equal(row.summary.firstFailure.label, 'Run command');
  assert.equal(row.name, 'review.jsonl');
  assert.doesNotMatch(JSON.stringify(result), /private-|aggregated_output|details|diagnostics/);
  assert.equal(collectRuns([{ name: 'dir/a\nb.json', error: true }]).rows[0].name, 'a\ufffdb.json');
});

test('incremental collection snapshots retain summaries after a capture is released', () => {
  const collector = createRunCollection();
  const trace = codex(['turn.completed']);
  collector.add({ name: 'file', trace });
  const expected = collectRuns([{ name: 'file', trace }]);
  trace.groups[0].label = 'modified';
  trace.groups[0].steps.length = 0;
  assert.deepEqual(collector.finish(), expected);
  collector.add({ name: 'missing', error: true });
  assert.equal(collector.finish().counts.files, 2);
  assert.equal(expected.counts.files, 1);
});

test('both APIs enforce the same 32-file limit and never silently truncate', () => {
  assert.equal(MAX_COLLECTION_FILES, 32);
  const items = Array.from({ length: MAX_COLLECTION_FILES }, () => ({ name: 'file', error: true }));
  const input = createRunCollection();
  for (const item of items) input.add(item);
  assert.deepEqual(input.finish(), collectRuns(items));
  const limit = { name: 'RangeError', message: 'Select up to 32 capture files.' };
  assert.throws(() => input.add(items[0]), limit);
  assert.throws(() => collectRuns([...items, items[0]]), limit);
  assert.equal(input.finish().counts.files, MAX_COLLECTION_FILES);
  assert.deepEqual(collectRuns([]), {
    counts: { files: 0, runs: 0, attention: 0, other: 0, unreadable: 0 }, rows: [],
  });
});

test('the aggregate budget skips a whole file before inspecting groups and admits later files that fit', () => {
  assert.equal(MAX_COLLECTION_GROUPS, 20_000);
  const groups = Array.from({ length: MAX_COLLECTION_GROUPS - 1 }, (_, i) =>
    ({ id: 't' + (i + 1), label: 'Trace ' + (i + 1), steps: [] }));
  const tooMany = new Array(2);
  Object.defineProperty(tooMany, 0, { get() { throw new Error('Rejected group was inspected'); } });
  const report = collectRuns([
    { name: 'large', trace: { format: 'otlp', groups } },
    { name: '/private/too-many', trace: { format: 'otlp', groups: tooMany } },
    { name: 'fits', trace: codex(['turn.completed']) },
  ]);
  assert.deepEqual(report.counts, { files: 3, runs: 20_000, other: 20_000, attention: 0, unreadable: 1 });
  assert.equal(report.rows.length, 20_001);
  assert.deepEqual(report.rows[0], { fileIndex: 1, name: 'too-many', groupId: null,
    groupLabel: 'Collection group limit reached; review this file separately.', category: 'unreadable',
    summary: null, reason: 'group-limit' });
  assert.equal(report.rows[1].groupId, 't1');
  assert.equal(report.rows.at(-2).groupId, 't19999');
  assert.equal(report.rows.at(-1).name, 'fits');
});
