import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { formatHandoff, summarizeRun } from '../src/review.mjs';
import { compareTraces, normalizeTrace } from '../src/workbench.mjs';

const root = new URL('../', import.meta.url);
const fixture = 'fixtures/codex-candidate.jsonl';
const source = await readFile(new URL(fixture, root), 'utf8');

function review(text) {
  const trace = normalizeTrace(text);
  return summarizeRun(trace.format, trace.groups[0], trace.diagnostics);
}

test('single-run review separates the failed command from the completed Codex turn', () => {
  const result = review(source);
  assert.equal(result.outcome, 'finishedWithIssues');
  assert.equal(result.firstFailure.label, 'Run command');
  assert.equal(result.firstFailure.line, 5);
  assert.equal(result.firstFailure.exitCode, 1);
  assert.equal(result.lastSuccess.label, 'Final message');
  assert.equal(result.lastSuccess.line, 6);
  const handoff = formatHandoff(result);
  assert.match(handoff, /Run command \(line 5\), exit code 1/);
  assert.doesNotMatch(handoff, /aggregated_output|thread_id|command_execution/);
});

test('an interrupted capture is shown as incomplete, with no inferred failure', () => {
  const partial = source.trimEnd().split('\n').slice(0, 4).join('\n');
  const result = review(partial);
  assert.equal(result.outcome, 'incomplete');
  assert.ok(result.counts.pending);
  assert.equal(result.firstFailure, null);
  assert.deepEqual(result.usage, {});
});

test('only usage reported at the latest completed turn is surfaced', () => {
  const step = (id, endLine, inputTokens) => ({ id, kind: 'turn', state: 'ok',
    label: 'Turn', endLine, details: { inputTokens, outputTokens: 25 } });
  const trace = { label: 'Thread 1', steps: [step('first', 5, 10), step('second', 10, 50)] };
  assert.deepEqual(summarizeRun('codex', trace).usage, { inputTokens: 50, outputTokens: 25 });
});

test('CLI review generates the browser handoff without requiring a second run', () => {
  const result = spawnSync(process.execPath, ['src/cli.mjs', 'review', fixture], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trimEnd(), formatHandoff(review(source)).trimEnd());
});

test('Codex interactive session opens directly and produces a single-run report', async () => {
  const history = await readFile(new URL('fixtures/history-candidate.jsonl', root), 'utf8');
  const result = review(history);
  assert.equal(result.format, 'codex-history');
  assert.equal(result.outcome, 'finishedWithIssues');
  assert.equal(result.firstFailure.state, 'error');
  assert.match(formatHandoff(result), /Codex session/);
  const complete = normalizeTrace(history);
  const truncated = normalizeTrace(history.trimEnd() + '\n{"timestamp":');
  assert.throws(() => compareTraces(complete, truncated), /truncated final record/);
  assert.throws(() => normalizeTrace('{"arbitrary": "example"}'), /Unsupported run file/);
});

test('review separates recorded interruption and incomplete capture from actual failures', () => {
  const stopped = { id: 's1', kind: 'turn', label: 'Turn', state: 'event',
    endLine: 6, details: { status: 'aborted' } };
  const group = { label: 'Session 1', steps: [stopped] };
  const result = summarizeRun('codex-history', group);
  assert.equal(result.outcome, 'stopped');
  assert.equal(result.firstFailure, null);
  assert.equal(summarizeRun('codex-history', group, [
    { code: 'history_truncated', severity: 'warning' },
  ]).outcome, 'incomplete');
});

test('an incomplete last turn remains visible after a previously failed turn', () => {
  const previous = { id: 's1', kind: 'turn', label: 'Turn', state: 'error', endLine: 3 };
  const current = { id: 's2', kind: 'turn', label: 'Turn', state: 'pending', line: 4 };
  const group = { label: 'Session 1', steps: [previous, current] };
  const result = summarizeRun('codex-history', group);
  assert.equal(result.outcome, 'incomplete');
  assert.equal(result.firstFailure.id, 's1');
});
