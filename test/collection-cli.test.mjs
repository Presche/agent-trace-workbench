import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MAX_COLLECTION_GROUPS } from '../src/collection.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const fixture = name => fileURLToPath(new URL('../fixtures/' + name, import.meta.url));
const secret = 'CAPTURE_PRIVATE_CONTENT_NOT_FOR_REPORT';

function run(...args) {
  const result = spawnSync(process.execPath, [cli, 'inbox', ...args], {
    windowsHide: true, encoding: 'utf8', timeout: 15_000,
  });
  if (result.error) throw result.error;
  return result;
}

async function workspace(t) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'trace-private-folder-'));
  t.after(async () => {
    assert.equal(dirname(await realpath(root)), parent);
    await rm(root, { recursive: true, force: true });
  });
  async function put(relative, content) {
    const path = join(root, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    return path;
  }
  return { root, put };
}

test('all four formats share an inbox, retaining every group and safe evidence for failed runs', async t => {
  const { put } = await workspace(t);
  const codex = (await readFile(fixture('codex-candidate.jsonl'), 'utf8'))
    .replaceAll('npm test', secret).replaceAll('One example check failed.', secret);
  const otlp = JSON.parse(await readFile(fixture('otlp-baseline.json'), 'utf8'));
  const spans = otlp.resourceSpans[0].scopeSpans[0].spans;
  spans.push({ ...spans[0], traceId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', name: secret });
  const [first, second] = await Promise.all([put('client-a/shared.log', codex), put('client-b/shared.log', JSON.stringify(otlp))]);
  const paths = [first, second, fixture('history-candidate.jsonl'), fixture('acp-baseline.jsonl')];
  const result = run(...paths, '--json');
  assert.equal(result.status, 0, result.stderr);
  const { counts, rows } = JSON.parse(result.stdout);
  assert.equal(counts.files, 4);
  assert.equal(counts.runs, 5);
  assert.equal(counts.unreadable, 0);
  assert.deepEqual([...new Set(rows.map(row => row.summary.format))].sort(), ['acp', 'codex', 'codex-history', 'otlp']);
  assert.deepEqual(rows.filter(row => row.fileIndex === 1).map(row => row.groupLabel).sort(), ['Trace 1', 'Trace 2']);
  assert.equal(rows.filter(row => row.name === 'shared.log').length, 3);
  const command = rows.find(row => row.fileIndex === 0).summary;
  assert.equal(command.outcome, 'finishedWithIssues');
  assert.equal(command.firstFailure.exitCode, 1);
  assert.equal(command.lastSuccess.label, 'Final message');
  const human = run(...paths);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /\[1\] "shared\.log".*Finished with failed steps/);
  assert.match(human.stdout, /First observed failure: Run command \(line 5\), exit code 1/);
  assert.match(human.stdout, /Last successful step: Final message \(line 6\)/);
  for (const output of [result.stdout, human.stdout]) {
    assert.doesNotMatch(output, /trace-private-folder-|client-a|client-b|CAPTURE_PRIVATE_CONTENT_NOT_FOR_REPORT|Check the sample\.|Review the example changelog\.|aggregated_output/);
  }
});

test('unreadable and oversized inputs exit 2 while retaining valid files on either side', async t => {
  const { root, put } = await workspace(t);
  const broken = await put('nested/broken.log', '[invalid ' + secret);
  const large = await put('large.log', '{"type":"turn.started"}\n');
  await truncate(large, 10 * 1024 * 1024 + 1);
  const result = run(fixture('codex-baseline.jsonl'), broken, large, join(root, 'no-file.log'), fixture('acp-baseline.jsonl'), '--json');
  assert.equal(result.status, 2, result.stderr);
  const { counts, rows } = JSON.parse(result.stdout);
  assert.equal(counts.files, 5);
  assert.equal(counts.unreadable, 3);
  assert.deepEqual(rows.filter(row => row.summary).map(row => row.summary.format).sort(), ['acp', 'codex']);
  assert.deepEqual(rows.filter(row => !row.summary).map(row => row.name).sort(), ['broken.log', 'large.log', 'no-file.log']);
  assert.doesNotMatch(result.stdout + result.stderr, /trace-private-folder-|CAPTURE_PRIVATE_CONTENT_NOT_FOR_REPORT/);
});

test('invalid diagnostics in a recognizable trace exit 2 and retain its group', async t => {
  const { put } = await workspace(t);
  const otlp = JSON.parse(await readFile(fixture('otlp-baseline.json'), 'utf8'));
  const [first, second] = otlp.resourceSpans[0].scopeSpans[0].spans;
  first.parentSpanId = second.spanId;
  const path = await put('cycle.json', JSON.stringify(otlp));
  const result = run(path, '--json');
  assert.equal(result.status, 2, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.rows[0].summary.outcome, 'invalid');
  assert.equal(report.counts.runs, 1);
});

test('human output explains a group-limit rejection and still lists later captures', async t => {
  const { put } = await workspace(t);
  const updates = Array.from({ length: MAX_COLLECTION_GROUPS + 1 }, (_, index) => JSON.stringify({
    connection: 'local', from: 'agent', message: { jsonrpc: '2.0', method: 'session/update',
      params: { sessionId: String(index), update: { sessionUpdate: 'state_update', state: 'idle' } } },
  }));
  const capture = await put('many-groups.jsonl', updates.join('\n'));
  const result = run(capture, fixture('codex-baseline.jsonl'));
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stdout, /many-groups\.jsonl.*Collection group limit reached; review this file separately\./);
  assert.match(result.stdout, /codex-baseline\.jsonl.*Run finished/);
});

test('requires one to thirty-two explicitly supplied files', () => {
  for (const args of [[], Array(33).fill(fixture('codex-baseline.jsonl'))]) {
    const result = run(...args, '--json');
    assert.equal(result.status, 2);
    assert.match(result.stderr, /1 and 32/);
    assert.equal(result.stdout, '');
  }
  const maximum = run(...Array(32).fill(fixture('codex-baseline.jsonl')), '--json');
  assert.equal(maximum.status, 0, maximum.stderr);
  assert.equal(JSON.parse(maximum.stdout).counts.runs, 32);
});

test('inbox HTML is written exclusively, including when JSON is requested for a partial collection', async t => {
  const { root, put } = await workspace(t);
  const output = join(root, 'report.html');
  const broken = await put('broken.jsonl', '[unreadable ' + secret);
  const result = run(fixture('history-candidate.jsonl'), broken, '--html', output, '--json');
  assert.equal(result.status, 2, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.counts.files, 2);
  const html = await readFile(output, 'utf8');
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /history-candidate\.jsonl/);
  assert.match(html, /broken\.jsonl/);
  assert.doesNotMatch(html, /CAPTURE_PRIVATE_CONTENT_NOT_FOR_REPORT|trace-private-folder-|\/synthetic\/project/);
  const again = run(fixture('acp-baseline.jsonl'), '--html', output, '--json');
  assert.equal(again.status, 2);
  assert.match(again.stderr, /exists/);
  assert.equal(await readFile(output, 'utf8'), html);
});
