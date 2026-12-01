import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseOtlp } from '../src/otlp.mjs';

const TRACE_ID = '63be11aaa3174494b733d9668a10ade1';
const SPAN_ID = 'abcdef0000000001';
const CHILD_ID = 'abcdef0000000002';

function span(overrides = {}) {
  return {
    traceId: TRACE_ID,
    spanId: SPAN_ID,
    kind: 3,
    name: 'untrusted span display name',
    startTimeUnixNano: '1795996800000000100',
    endTimeUnixNano: '1795996800000000425',
    ...overrides,
  };
}

function request(...spans) {
  return { resourceSpans: [{ scopeSpans: [{ spans }] }] };
}

function operation(value) {
  return { key: 'gen_ai.operation.name', value: { stringValue: value } };
}

function usage(field, value) {
  return { key: `gen_ai.usage.${field}`, value: { intValue: value } };
}

test('imports both demo exports with stable kinds, relative time, and numeric usage', async () => {
  const demo = async name => parseOtlp(JSON.parse(await readFile(
    new URL(`../fixtures/otlp-${name}.json`, import.meta.url), 'utf8',
  )));
  const baseline = await demo('baseline');
  const candidate = await demo('candidate');
  assert.equal(baseline.format, 'otlp');
  assert.deepEqual(baseline.diagnostics, []);
  assert.deepEqual(candidate.diagnostics, []);
  const [parent, model, tool] = baseline.groups[0].steps;
  assert.equal(parent.label, 'Invoke workflow');
  assert.deepEqual(parent.details, { spanKind: 'Internal' });
  assert.equal(parent.durationMs, 320);
  assert.equal(model.parentId, parent.id);
  assert.equal(model.kind, 'model');
  assert.equal(model.startMs, 20);
  assert.equal(model.durationMs, 120);
  assert.deepEqual(model.details, {
    spanKind: 'Client', inputTokens: 64, outputTokens: 24, cacheWriteInputTokens: 16,
  });
  assert.equal(tool.state, 'ok');
  assert.deepEqual(candidate.groups[0].steps.map(row => [row.durationMs, row.state]), [
    [620, 'ok'], [360, 'ok'], [50, 'error'], [60, 'ok'],
  ]);
});

test('sorts unsorted spans chronologically and correlates hex IDs case-insensitively', () => {
  const child = span({
    spanId: CHILD_ID,
    parentSpanId: SPAN_ID.toUpperCase(),
    startTimeUnixNano: '1795996800000000177',
    endTimeUnixNano: '1795996800000000355',
    traceId: TRACE_ID.toUpperCase(),
  });
  const result = parseOtlp(request(child, span()));
  assert.deepEqual(result.diagnostics, []);
  const [first, second] = result.groups[0].steps;
  assert.equal(first.id, 's1');
  assert.equal(first.startMs, 0);
  assert.equal(first.durationMs, 0.000325);
  assert.equal(second.id, 's2');
  assert.equal(second.parentId, first.id);
  assert.equal(second.startMs, 0.000077);
  assert.equal(second.durationMs, 0.000178);
});

test('merges scopes across resources and keeps overlapping IDs in separate traces', () => {
  const otherTrace = TRACE_ID.slice(0, -1) + '2';
  const result = parseOtlp({
    resourceSpans: [
      { scopeSpans: [{ spans: [span()] }, { spans: [span({ traceId: otherTrace })] }] },
      { scopeSpans: [{ spans: [span({ spanId: CHILD_ID, parentSpanId: SPAN_ID })] }] },
    ],
  });
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.groups.map(group => [group.id, group.label, group.steps.length]), [
    ['t1', 'Trace 1', 2], ['t2', 'Trace 2', 1],
  ]);
  assert.equal(result.groups[0].steps[1].parentId, 's1');
  assert.equal(result.groups[1].steps[0].parentId, null);
});

test('omits span names, messages, semconv content, raw identity, and event payloads', () => {
  const marker = '<img src=x onerror=alert(1)>';
  const result = parseOtlp(request(
    span({
      name: marker,
      status: { code: 2, message: marker },
      attributes: [
        operation(marker),
        { key: 'gen_ai.input.messages', value: { stringValue: marker } },
      ],
      events: [{ name: marker }],
    }),
    span({ name: marker, spanId: CHILD_ID, attributes: [operation('execute_tool')] }),
  ));
  const [unknown, known] = result.groups[0].steps;
  const encoded = JSON.stringify(result);
  for (const secret of [marker, TRACE_ID, SPAN_ID, CHILD_ID]) assert.ok(!encoded.includes(secret));
  assert.equal(unknown.label, 'Client span');
  assert.equal(unknown.state, 'error');
  assert.equal(known.label, 'Execute tool');
  assert.equal(known.state, 'event');
});

test('handles equal and conflicting cache aliases without counting both', () => {
  const attributeSet = [operation('chat'), usage('cache_creation.input_tokens', '8')];
  const make = current => span({ attributes: [...attributeSet, usage('cache_write.input_tokens', current)] });
  const equal = parseOtlp(request(make('8')));
  assert.deepEqual(equal.diagnostics, []);
  assert.deepEqual(equal.groups[0].steps[0].details, { spanKind: 'Client', cacheWriteInputTokens: 8 });
  const conflict = parseOtlp(request(make('11')));
  assert.equal(conflict.groups[0].steps[0].details.cacheWriteInputTokens, 11);
  assert.deepEqual(conflict.diagnostics.map(issue => issue.code), ['conflicting-cache-usage']);
});

test('reports unavailable times and unsafe numeric usage without coercing them', () => {
  const result = parseOtlp(request(span({
    startTimeUnixNano: 1795996800000000100,
    attributes: [
      operation('chat'),
      usage('input_tokens', '9007199254740992'),
      usage('output_tokens', 0),
      usage('output_tokens', 1),
    ],
  })));
  const step = result.groups[0].steps[0];
  assert.equal(step.startMs, null);
  assert.equal(step.durationMs, null);
  assert.deepEqual(step.details, { spanKind: 'Client', outputTokens: 0 });
  assert.deepEqual(result.diagnostics.map(issue => issue.code), [
    'invalid-span-time', 'duplicate-attribute', 'invalid-token-count',
  ]);
  assert.equal(result.diagnostics[0].severity, 'error');
  const small = parseOtlp(request(span({ startTimeUnixNano: 100, endTimeUnixNano: 200 })));
  assert.equal(small.groups[0].steps[0].durationMs, 0.0001);
  assert.deepEqual(small.diagnostics, []);
});

test('marks corrupt IDs, duplicated IDs, missing parents, and cycles with an inspectable forest', () => {
  const orphan = span({ spanId: 'abcdef0000000003', parentSpanId: 'abcdef0000000004' });
  const result = parseOtlp(request(
    span({ parentSpanId: CHILD_ID }),
    span({ parentSpanId: SPAN_ID, spanId: CHILD_ID }),
    orphan,
    span({ traceId: '0'.repeat(32) }),
    span(),
  ));
  assert.deepEqual(result.groups[0].steps.map(step => step.parentId), ['s2', null, null]);
  assert.deepEqual(result.diagnostics.map(issue => [issue.code, issue.severity]), [
    ['invalid-span-id', 'error'], ['duplicate-span', 'error'], ['missing-parent', 'warning'], ['cyclic-parent', 'error'],
  ]);
});

test('bounds spans and summarizes repeated diagnostics', () => {
  const result = parseOtlp(request(...Array(20_001).fill(span())));
  assert.equal(result.groups[0].steps.length, 1);
  assert.deepEqual(result.diagnostics.map(issue => issue.code), ['duplicate-span', 'span-limit']);
  assert.match(result.diagnostics[0].message, /19999 occurrences/);
});

test('distinguishes empty exports from malformed collection shapes', () => {
  const empty = parseOtlp({ resourceSpans: [{ scopeSpans: [] }] });
  const malformed = parseOtlp({ resourceSpans: [{ scopeSpans: [{ spans: {} }] }] });
  assert.deepEqual(empty.diagnostics.map(issue => issue.code), ['empty-traces']);
  assert.deepEqual(malformed.diagnostics.map(issue => issue.code), ['invalid-otlp-shape', 'empty-traces']);
});
