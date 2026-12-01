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
