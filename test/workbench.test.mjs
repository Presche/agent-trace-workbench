import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { compareTraces, normalizeTrace, selectGroup } from '../src/workbench.mjs';

const dir = new URL('../', import.meta.url);
const fixture = name => readFile(new URL('fixtures/' + name, dir), 'utf8');
const acpBaseline = await fixture('acp-baseline.jsonl');
const acpCandidate = await fixture('acp-candidate.jsonl');

function cli(...args) {
  return spawnSync(process.execPath, ['src/cli.mjs', ...args], { cwd: dir, encoding: 'utf8' });
}

test('ACP example identifies the prompt slowdown, failed tool and lost replay marker', () => {
  const result = compareTraces(normalizeTrace(acpBaseline), normalizeTrace(acpCandidate));
  assert.deepEqual(result.counts, { baseline: 9, candidate: 8, matched: 8, added: 0,
    removed: 1, changed: 2, regressions: 3 });
  assert.equal(result.passed, false);
  assert.equal(result.changes.find(change => change.label === 'session/prompt').deltaMs, 200);
  assert.equal(result.changes.find(change => change.change === 'removed').label, 'replay_complete');
  const serialized = JSON.stringify(result);
  for (const payload of ['demo-baseline', 'Review the example', 'other-answer', '/demo']) {
    assert.equal(serialized.includes(payload), false);
  }
});

test('ACP handles overlapping request IDs from opposite directions and types', () => {
  const rows = [
    { from: 'client', message: { id: 1, method: 'initialize' } },
    { from: 'agent', message: { id: 1, method: 'fs/read_text_file' } },
    { from: 'client', message: { id: '1', method: 'authenticate' } },
    { from: 'client', message: { id: 1, error: { code: -32000, message: 'Private path' } } },
    { from: 'agent', message: { id: 1, result: {} } },
    { from: 'agent', message: { id: '1', result: {} } },
  ].map(row => JSON.stringify({ connection: 'stdin', ...row, message: { jsonrpc: '2.0', ...row.message } }));
  const trace = normalizeTrace(rows.join('\n'));
  assert.deepEqual(trace.groups[0].steps.map(step => step.state), ['ok', 'error', 'ok']);
  assert.equal(trace.groups[0].steps[1].details.errorCode, -32000);
  assert.equal(trace.groups[0].steps[0].durationMs, null);
  assert.equal(JSON.stringify(trace).includes('Private path'), false);
});

test('ACP compares recorded relative order and does not treat shifted wall-clock starts as regressions', () => {
  const rows = acpBaseline.trim().split('\n');
  [rows[5], rows[6]] = [rows[6], rows[5]];
  const left = normalizeTrace(acpBaseline);
  const right = normalizeTrace(rows.join('\n'));
  const report = compareTraces(left, right);
  assert.equal(report.counts.regressions, 2);
  assert.ok(report.changes.every(change => change.reasons.includes('Relative order changed')));
  assert.equal(compareTraces(left, normalizeTrace(acpBaseline.replace('timestampMs":10,', 'timestampMs":11,'))).passed, true);
});

test('OTLP example pairs regenerated IDs and keeps added healthy tools informational', async () => {
  const left = normalizeTrace(await fixture('otlp-baseline.json'));
  const right = normalizeTrace(await fixture('otlp-candidate.json'));
  const report = compareTraces(left, right);
  assert.equal(report.counts.regressions, 3);
  assert.equal(report.changes.filter(change => change.change === 'added').length, 1);
  assert.equal(report.changes.find(change => change.change === 'added').regression, false);
  assert.equal(report.changes.find(change => change.label === 'Chat').deltaMs, 240);
  assert.equal(compareTraces(left, right, { maxIncreaseMs: 1000 }).counts.regressions, 1);
  assert.throws(() => compareTraces(left, normalizeTrace(acpBaseline)), /same format/);
});

test('latency limits use strict absolute and relative comparisons', () => {
  const left = normalizeTrace(acpBaseline);
  const slower = acpBaseline.replace('timestampMs":120,', 'timestampMs":220,');
  const right = normalizeTrace(slower);
  assert.equal(compareTraces(left, right).passed, true);
  assert.equal(compareTraces(left, right, { maxIncreaseMs: 99, maxIncreasePercent: 250 }).passed, true);
  assert.equal(compareTraces(left, right, { maxIncreaseMs: 99, maxIncreasePercent: 249 }).passed, false);
  assert.throws(() => compareTraces(left, right, { maxIncreasePercent: NaN }), /finite/);
});

test('multi-session import requires explicit, valid selection', () => {
  const newSession = '{"connection":"one","from":"agent","message":{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"other-session","update":{"sessionUpdate":"agent_message"}}}}';
  const session = normalizeTrace(acpBaseline + newSession + '\n');
  assert.throws(() => compareTraces(session, session), /Select one/);
  assert.throws(() => selectGroup(session, 'other-session'), /Unknown group/);
  const group = selectGroup(session, 'session-1');
  assert.equal(compareTraces(group, group).passed, true);
});

test('CLI returns 0 for equality, 1 for regression and 2 for unusable input', () => {
  const baseline = 'fixtures/acp-baseline.jsonl';
  const candidate = 'fixtures/acp-candidate.jsonl';
  const equal = cli('compare', baseline, baseline, '--json');
  assert.equal(equal.status, 0, equal.stderr);
  assert.equal(JSON.parse(equal.stdout).passed, true);
  const regression = cli('compare', baseline, candidate, '--json');
  assert.equal(regression.status, 1, regression.stderr);
  assert.equal(JSON.parse(regression.stdout).counts.regressions, 3);
  const invalid = cli('compare', baseline, candidate, '--max-increase-ms', 'Infinity', '--json');
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /finite/);
});
