import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const fixture = name => fileURLToPath(new URL('../fixtures/' + name, import.meta.url));
const secret = 'PRIVATE_TRANSCRIPT_MARKER';

function run(...args) {
  const result = spawnSync(process.execPath, [cli, 'timeline', ...args], {
    windowsHide: true, encoding: 'utf8', timeout: 10_000,
  });
  if (result.error) throw result.error;
  return result;
}

async function tempCapture(t, text) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'timeline-private-'));
  t.after(async () => {
    assert.equal(dirname(await realpath(root)), parent);
    await rm(root, { recursive: true, force: true });
  });
  const path = join(root, 'capture.json');
  await writeFile(path, text);
  return path;
}

test('opens the failure page and prints safe, numbered evidence with source lines', async t => {
  const candidate = (await readFile(fixture('codex-candidate.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const extra = Array.from({ length: 40 }, (_, index) => ({
    type: 'item.completed', item: { id: 'extra-' + index, type: 'agent_message', text: secret },
  }));
  candidate.splice(2, 0, ...extra);
  const path = await tempCapture(t, candidate.map(row => JSON.stringify(row)).join('\n'));
  const result = run(path, '--json');
  assert.equal(result.status, 0, result.stderr);
  const view = JSON.parse(result.stdout);
  assert.equal(view.page, 2);
  assert.equal(view.pageCount, 2);
  const failure = view.steps.find(step => step.number === view.firstFailureNumber);
  assert.equal(failure.state, 'error');
  assert.equal(failure.exitCode, 1);
  assert.equal(failure.line, 45);
  assert.deepEqual(view.captureDiagnostics, { errors: 0, warnings: 0 });
  const human = run(path);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /> \d+  error  Run command \(line 45\), exit code 1/);
  assert.doesNotMatch(human.stdout + result.stdout, /PRIVATE_TRANSCRIPT_MARKER|timeline-private-|npm test|aggregated_output/);
  const first = JSON.parse(run(path, '--page', '1', '--json').stdout);
  assert.deepEqual(first.steps.map(step => step.number), Array.from({ length: 40 }, (_, i) => i + 1));
  assert.equal(first.firstFailureNumber, view.firstFailureNumber);
});

test('a multi-group capture requires an explicit group and isolates each timeline', async t => {
  const capture = JSON.parse(await readFile(fixture('otlp-baseline.json'), 'utf8'));
  const spans = capture.resourceSpans[0].scopeSpans[0].spans;
  spans.push({ ...spans[0], traceId: 'dddddddddddddddddddddddddddddddd', name: secret });
  const path = await tempCapture(t, JSON.stringify(capture));
  assert.match(run(path).stderr, /multiple groups/i);
  const selected = run(path, '--group', 't2', '--json');
  assert.equal(selected.status, 0, selected.stderr);
  const view = JSON.parse(selected.stdout);
  assert.equal(view.groupId, 't2');
  assert.equal(view.totalSteps, 1);
  assert.doesNotMatch(selected.stdout, /PRIVATE_TRANSCRIPT_MARKER|dddddddddddddddddddddddddddddddd/);
});

test('bad options and unknown page or group return a sanitized usage error', () => {
  for (const args of [['--page', '1.5'], ['--page=0'], ['--page=1e1'], ['--page=-1'], ['--page', '20'],
    ['--page', '9007199254740993'], ['--' + secret], ['--group', secret]]) {
    const result = run(fixture('history-candidate.jsonl'), ...args, '--json');
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.trim());
    assert.doesNotMatch(result.stderr, /PRIVATE_TRANSCRIPT_MARKER|Error: |    at /);
  }
});

test('reports capture-level errors alongside recoverable steps and returns exit 2', async t => {
  const capture = JSON.parse(await readFile(fixture('otlp-baseline.json'), 'utf8'));
  const [parent, child] = capture.resourceSpans[0].scopeSpans[0].spans;
  parent.parentSpanId = child.spanId;
  const result = run(await tempCapture(t, JSON.stringify(capture)), '--json');
  assert.equal(result.status, 2, result.stderr);
  const view = JSON.parse(result.stdout);
  assert.ok(view.totalSteps >= 2);
  assert.ok(view.captureDiagnostics.errors > 0);
  assert.equal(view.captureDiagnostics.firstError.code, 'cyclic-parent');
});
