import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { normalizeTrace } from '../src/workbench.mjs';
import { createRunTimeline, readRunTimeline, TIMELINE_PAGE_SIZE } from '../src/run-timeline.mjs';

test('the default page points at the first recorded failure, including overlapping Codex steps', () => {
  const steps = Array.from({ length: 81 }, (_, i) => ({
    id: 's' + i, kind: 'command', label: 'Run command', state: 'ok', line: i + 2, details: {},
  }));
  Object.assign(steps[0], { state: 'error', endLine: 100 });
  Object.assign(steps[40], { state: 'error', endLine: 86 });
  const trace = { format: 'codex', groups: [{ id: 'thread-1', label: 'Thread 1', steps }] };
  const page = createRunTimeline(trace, 'thread-1');
  assert.equal(page().firstFailureNumber, 41);
  assert.equal(page().page, 2);
  assert.equal(page().pageCount, 3);
  assert.equal(page().totalSteps, steps.length);
  assert.equal(page(1).steps.length, TIMELINE_PAGE_SIZE);
  assert.deepEqual(page().steps[0], { number: 41, label: 'Run command', state: 'error', line: 86 });
  assert.deepEqual([1, 2, 3].flatMap(n => page(n).steps.map(entry => entry.number)),
    steps.map((_, i) => i + 1));
  for (const bad of [0, -1, 4, 1.5, null, '1', NaN, Infinity]) {
    assert.throws(() => page(bad), RangeError);
  }
});

test('empty groups and groups without a failed step default to the first page', () => {
  const group = { id: 'session-2', steps: [], label: 'Session 2' };
  const trace = { format: 'acp', groups: [group] };
  assert.deepEqual(readRunTimeline(trace, group.id), {
    page: 1, pageCount: 1, totalSteps: 0, firstFailureNumber: null, steps: [],
  });
  group.steps.push({ id: 's1', kind: 'request', label: 'session/prompt', state: 'pending' });
  const timeline = readRunTimeline(trace, group.id);
  assert.equal(timeline.firstFailureNumber, null);
  assert.deepEqual(timeline.steps, [{ number: 1, label: 'session/prompt', state: 'pending' }]);
});

test('selection uses an exact normalized group and keeps raw capture values out of its response', () => {
  const events = [
    { type: 'thread.started', thread_id: 'private-first' }, { type: 'turn.started' }, { type: 'turn.failed' },
    { type: 'thread.started', thread_id: 'private-second' }, { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'private-item', type: 'command_execution',
      command: 'private-command', aggregated_output: 'private-output', exit_code: 3, status: 'failed' } },
    { type: 'item.completed', item: { id: 'private-message', type: 'agent_message', text: 'private-prompt' } },
    { type: 'turn.completed' },
  ];
  const trace = normalizeTrace(events.map(event => JSON.stringify(event)).join('\n'));
  trace.diagnostics.push({ message: 'private-diagnostic' });
  trace.groups[1].steps[1].details.extra = 'private-extra';
  const timeline = readRunTimeline(trace, 'thread-2');
  assert.equal(timeline.totalSteps, 3);
  assert.deepEqual(timeline.steps[timeline.firstFailureNumber - 1], {
    number: 2, label: 'Run command', state: 'error', line: 6, exitCode: 3,
  });
  assert.doesNotMatch(JSON.stringify(timeline), /private|details|"id"|"parentId"/);
  for (const id of ['thread-', 'Thread 2', 'private-second', null, undefined]) {
    assert.throws(() => readRunTimeline(trace, id), { message: 'The selected run group is unavailable.' });
  }
  assert.throws(() => readRunTimeline(null, 'session-1'), /unavailable/);
});

test('all four supported capture formats keep generated step labels and bounded page rows', async () => {
  for (const filename of ['codex-candidate.jsonl', 'history-candidate.jsonl', 'acp-candidate.jsonl', 'otlp-candidate.json']) {
    const file = await readFile(new URL('../fixtures/' + filename, import.meta.url), 'utf8');
    const trace = normalizeTrace(file);
    for (const group of trace.groups) {
      const timeline = readRunTimeline(trace, group.id);
      assert.equal(timeline.totalSteps, group.steps.length);
      assert.ok(timeline.steps.length <= TIMELINE_PAGE_SIZE);
      assert.deepEqual(timeline.steps.map(row => row.label), group.steps.map(step => step.label));
      if (trace.format === 'otlp') assert.ok(timeline.steps.every(row => !('line' in row)));
    }
  }
});
