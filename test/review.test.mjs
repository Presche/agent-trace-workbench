import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { formatHandoff, summarizeRun } from '../src/review.mjs';
import { normalizeTrace } from '../src/workbench.mjs';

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

test('the importer identifies a different Codex file type and explains the supported export', () => {
  const history = '{"type":"session_meta","payload":{"id":"must-not-print"}}\n{"type":"event_msg","payload":{}}';
  assert.throws(() => normalizeTrace(history), { message:
    'This is a Codex conversation history. Open a file from codex exec --json to review it in this version.' });
});
