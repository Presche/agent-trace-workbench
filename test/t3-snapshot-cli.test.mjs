import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { normalizeTrace } from '../src/workbench.mjs';
import { collectRuns } from '../src/collection.mjs';
import { formatHandoff, snapshotFacts } from '../src/review.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../fixtures/t3-thread-snapshot.json', import.meta.url));
const listFixture = fileURLToPath(new URL('../fixtures/t3-thread-list.json', import.meta.url));
const legacy = fileURLToPath(new URL('../fixtures/history-candidate.jsonl', import.meta.url));
const original = JSON.parse(await readFile(fixture, 'utf8'));
const marker = 'PRIVATE_SNAPSHOT_RECORD';

function cmd(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 10_000,
  });
  if (result.error) throw result.error;
  assert.ok(!(result.stdout + result.stderr).includes(marker));
  return result;
}

function withStatus(status, pendingRequestCount, error = null) {
  const value = structuredClone(original);
  Object.assign(value.thread, { status, pendingRequestCount, title: marker, threadId: marker,
    projectId: marker, worktreePath: marker, model: marker });
  value.messages = [{ role: 'user', runId: marker, text: marker }];
  value.error = error;
  return value;
}

async function stored(t, value) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 't3-test-'));
  t.after(async () => {
    assert.equal(dirname(await realpath(root)), parent);
    await rm(root, { recursive: true, force: true });
  });
  const path = join(root, 'saved.json');
  await writeFile(path, JSON.stringify(value));
  return path;
}

test('review, inbox and inspect show only safe exported facts', async t => {
  const path = await stored(t, withStatus('waiting', 2));
  const review = cmd('review', path, '--json');
  assert.equal(review.status, 0, review.stderr);
  const summary = JSON.parse(review.stdout);
  assert.deepEqual(summary.counts, { steps: 0, successful: 0, failed: 0, pending: 0 });
  assert.equal(summary.outcome, 'snapshotRequests');
  assert.equal(summary.firstFailure, null);
  assert.equal(summary.lastSuccess, null);
  assert.deepEqual(summary.snapshot, { status: 'waiting', pendingRequestCount: 2,
    runCount: 1, itemCount: 4, hasError: false });
  const human = cmd('review', path);
  assert.equal(human.stdout, formatHandoff(summary));
  assert.match(human.stdout, /Thread state at export: waiting/);
  assert.match(human.stdout, /Pending requests: 2/);
  assert.doesNotMatch(human.stdout, /approval|failed step|successful step/i);
  const inspect = cmd('inspect', path);
  assert.equal(inspect.status, 0, inspect.stderr);
  assert.match(inspect.stdout, /Items in thread: 4/);
  const inbox = cmd('inbox', path, legacy);
  assert.equal(inbox.status, 0, inbox.stderr);
  assert.match(inbox.stdout, /Pending requests: 2/);
  const json = JSON.parse(cmd('inbox', legacy, path, '--json').stdout);
  assert.deepEqual(json.rows.find(row => row.name === 'saved.json').summary, summary);
});

test('snapshots separate exported state from evidence of a task outcome', () => {
  const cases = [
    ['idle', 0, null, 'snapshot', 'other'], ['completed', 0, null, 'snapshot', 'other'],
    ['running', 0, null, 'snapshot', 'other'], ['waiting', 0, null, 'snapshotWaiting', 'attention'],
    ['interrupted', 0, null, 'snapshotStopped', 'attention'], ['cancelled', 0, null, 'snapshotStopped', 'attention'],
    ['rolled_back', 0, null, 'snapshotStopped', 'attention'], ['idle', 0, marker, 'snapshotError', 'attention'],
    ['failed', 2, null, 'snapshotError', 'attention'],
  ];
  for (const [status, count, error, outcome, category] of cases) {
    const trace = normalizeTrace(JSON.stringify(withStatus(status, count, error)));
    const [row] = collectRuns([{ name: 'a.json', trace }]).rows;
    assert.equal(row.summary.outcome, outcome, status);
    assert.equal(row.category, category, status);
    assert.equal(row.summary.counts.steps, 0);
    assert.equal(row.summary.firstFailure, null);
    assert.equal(row.summary.snapshot.hasError, Boolean(error));
    assert.ok(!JSON.stringify(row).includes(marker));
    assert.ok(!formatHandoff(row.summary).includes(marker));
  }
});

test('invalid snapshot fields exit 2 and remain unknown', async t => {
  const path = await stored(t, withStatus(marker, null));
  for (const command of ['inspect', 'review', 'inbox']) {
    const result = cmd(command, path, '--json');
    assert.equal(result.status, 2, command);
    const data = JSON.parse(result.stdout);
    if (command === 'inspect') assert.equal(data.diagnostics[0].severity, 'error');
    else {
      const summary = command === 'review' ? data : data.rows[0].summary;
      assert.equal(summary.outcome, 'invalid');
      const facts = Object.fromEntries(snapshotFacts(summary));
      assert.equal(facts['Thread state at export'], 'Unknown');
      assert.equal(facts['Pending requests'], 'Unknown');
    }
  }
});

test('step timeline and comparisons of snapshots return a specific input error', () => {
  for (const args of [['timeline', fixture], ['compare', fixture, fixture],
    ['compare', legacy, fixture], ['compare', fixture, legacy]]) {
    const result = cmd(...args, '--json');
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /snapshot/i);
    assert.match(result.stderr, /step|timeline/i);
  }
});

test('project thread lists expose numbered groups and do not invent unavailable facts', async t => {
  const list = JSON.parse(await readFile(listFixture, 'utf8'));
  for (const [index, thread] of list.entries()) {
    Object.assign(thread, {
      threadId: marker + '-' + index,
      projectId: marker + '-project',
      providerInstanceId: marker + '-provider',
      title: marker + '-title',
      model: marker + '-model',
      link: 'https://example.invalid/' + marker,
    });
    if (thread.latestRunId !== null) thread.latestRunId = marker + '-run';
  }
  const path = await stored(t, list);
  const inspect = cmd('inspect', path, '--json');
  assert.equal(inspect.status, 0, inspect.stderr);
  const trace = JSON.parse(inspect.stdout);
  assert.equal(trace.format, 't3-snapshot');
  assert.deepEqual(trace.diagnostics, []);
  const states = [['running', 7], ['waiting', 5], ['failed', 9], ['idle', 0]];
  const evidence = (status, itemCount) => ({
    status, itemCount, runCount: null, pendingRequestCount: null, hasError: null,
  });
  assert.deepEqual(trace.groups, states.map(([status, items], index) => ({
    id: 'snapshot-' + (index + 1), label: 'T3 thread ' + (index + 1), steps: [],
    snapshot: evidence(status, items),
  })));

  const ambiguous = cmd('review', path, '--json');
  assert.equal(ambiguous.status, 2);
  assert.equal(ambiguous.stdout, '');
  assert.match(ambiguous.stderr, /multiple groups/i);

  const review = cmd('review', path, '--group', 'snapshot-2', '--json');
  assert.equal(review.status, 0, review.stderr);
  const summary = JSON.parse(review.stdout);
  assert.equal(summary.outcome, 'snapshotWaiting');
  assert.deepEqual(summary.snapshot, evidence('waiting', 5));
  assert.equal(summary.firstFailure, null);
  assert.equal(summary.lastSuccess, null);
  assert.deepEqual(summary.counts, { steps: 0, successful: 0, failed: 0, pending: 0 });
  const human = cmd('review', path, '--group', 'snapshot-2');
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /Thread state at export: waiting/);
  assert.match(human.stdout, /Runs in thread: Unknown/);
  assert.match(human.stdout, /Pending requests: Unknown/);
  assert.match(human.stdout, /Error reported: Unknown/);

  const output = join(dirname(path), 'handoff.html');
  const inbox = cmd('inbox', path, '--json', '--html', output);
  assert.equal(inbox.status, 0, inbox.stderr);
  const report = JSON.parse(inbox.stdout);
  assert.deepEqual(report.counts, { files: 1, runs: 4, attention: 2, other: 2, unreadable: 0 });
  assert.deepEqual(report.rows.map(row => [row.groupId, row.summary.outcome]), [
    ['snapshot-3', 'snapshotError'], ['snapshot-2', 'snapshotWaiting'],
    ['snapshot-1', 'snapshot'], ['snapshot-4', 'snapshot'],
  ]);
  const exported = await readFile(output, 'utf8');
  assert.match(exported, /T3 thread 2/);
  assert.match(exported, /Pending requests<\/dt><dd>Unknown<\/dd>/);
  assert.doesNotMatch(exported, /https:\/\/example\.invalid|example-model/);
  assert.ok(!exported.includes(marker) && !exported.includes(dirname(path)));

  for (const args of [[], ['--group', 'snapshot-2']]) {
    const timeline = cmd('timeline', path, '--json', ...args);
    assert.equal(timeline.status, 2);
    assert.equal(timeline.stdout, '');
    assert.match(timeline.stderr, /snapshot/i);
    assert.match(timeline.stderr, /step|timeline/i);
  }
  const comparison = cmd('compare', path, path, '--json');
  assert.equal(comparison.status, 2);
  assert.equal(comparison.stdout, '');
  assert.match(comparison.stderr, /snapshots contain no recorded step history to compare/i);
});
