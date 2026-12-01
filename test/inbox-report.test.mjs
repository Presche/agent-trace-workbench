import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { collectRuns } from '../src/collection.mjs';
import { renderInboxReport } from '../src/inbox-report.mjs';
import { normalizeTrace } from '../src/workbench.mjs';

const failed = { id: 'internal-key', kind: 'command', label: 'Run command', state: 'error', line: 3,
  details: { exitCode: 7, output: 'private-output' } };
const completed = { id: 'internal-turn', kind: 'turn', label: 'Turn', state: 'ok', line: 6 };
const group = (id, steps) => ({ id, label: 'Group ' + id, steps });

test('offline snapshot handoff includes recorded facts and omits private identifiers and historical metrics', async () => {
  const fixture = await readFile(new URL('../fixtures/t3-thread-snapshot.json', import.meta.url), 'utf8');
  const html = renderInboxReport(collectRuns([{ name: 'thread.json', trace: normalizeTrace(fixture) }]));
  assert.match(html, /T3 Code snapshot/);
  assert.match(html, /Thread state at export<\/dt><dd>waiting/);
  assert.match(html, /Pending requests<\/dt><dd>1/);
  assert.match(html, /Items in thread<\/dt><dd>4/);
  assert.doesNotMatch(html, /First observed failure|Last successful step|recorded steps|example-thread|example-project|example-run|Synthetic review example/);
});

test('the portable handoff puts problematic runs and file notices ahead of other runs', () => {
  const report = collectRuns([
    { name: 'same.jsonl', trace: { format: 'codex', groups: [group('one', [completed]), group('two', [failed])] } },
    { name: 'same.jsonl', error: true },
    { name: 'trace.json', trace: { format: 'otlp', groups: [group('three', [])] } },
  ]);
  // Rendering also accepts a collection whose rows have been reordered for a different view.
  report.rows.reverse();
  const html = renderInboxReport(report);
  assert.match(html, /<dt>Files<\/dt><dd>3<\/dd>/);
  assert.match(html, /<dt>Need attention<\/dt><dd>1<\/dd>/);
  assert.match(html, /<dt>Other runs<\/dt><dd>2<\/dd>/);
  assert.match(html, /<dt>Files needing review<\/dt><dd>1<\/dd>/);
  assert.ok(html.indexOf('<section class="attention">') < html.indexOf('<section class="unreadable">'));
  assert.ok(html.indexOf('<section class="unreadable">') < html.indexOf('<section class="other">'));
  assert.match(html, /File 1 · <bdi>same.jsonl<\/bdi> · Codex CLI · <bdi>Group two/);
  assert.match(html, /File 2 · <bdi>same.jsonl<\/bdi>/);
  assert.match(html, /OpenTelemetry · <bdi>Group three/);
  assert.match(html, /Capture incomplete/);
  assert.match(html, /Run command<\/bdi> · line 3 · exit code 7/);
  assert.match(html, /Last successful step<\/dt><dd>None recorded/);
  assert.equal((html.match(/<details>/g) ?? []).length, 4);
  assert.doesNotMatch(html, /internal-key|internal-turn|private-output/);
});

test('only normalized display fields are escaped into a script-free document', () => {
  const step = { ...failed, label: '<img onerror="private"> \u202e', state: 'ok' };
  const g = { ...group('unexported-id', [failed, step]), label: '<script>alert(1)</script>&' };
  const report = collectRuns([{ name: 'C:\\private-dir\\a&b.json', trace: { format: 'acp', groups: [g] } }]);
  report.rows[0].summary.debug = 'raw-private-prompt';
  report.rows[0].summary.firstFailure.stdout = 'raw-private-stdout';
  const html = renderInboxReport(report);
  assert.match(html, /a&amp;b.json/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;&amp;/);
  assert.match(html, /&lt;img onerror=&quot;private&quot;&gt; \ufffd/);
  assert.match(html, /Last successful step<\/dt><dd><bdi>&lt;img/);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /<script|<img|\u202e|raw-private-|private-dir|unexported-id|\b(?:src|href)=|<[^>]+\son\w+=["']/i);
});

test('invalid and over-limit files remain distinct from empty collections and valid runs', () => {
  const empty = renderInboxReport(collectRuns([]));
  assert.match(empty, /No captures in this collection/);
  assert.doesNotMatch(empty, /<details>/);
  const groups = new Array(20_001);
  const report = collectRuns([{ name: 'too-many.json', trace: { format: 'otlp', groups } }]);
  const html = renderInboxReport(report);
  assert.match(html, /<dt>Runs<\/dt><dd>0<\/dd>/);
  assert.match(html, /Group limit reached/);
  assert.match(html, /Review this file separately/);
  assert.doesNotMatch(html, /No captures in this collection/);
});
