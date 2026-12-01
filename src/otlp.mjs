const MAX_SPANS = 20_000;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_SAFE_COUNT = BigInt(Number.MAX_SAFE_INTEGER);
const NANOS_PER_MS = 1_000_000;

const SPAN_KINDS = new Map([
  [0, 'Unspecified'],
  [1, 'Internal'],
  [2, 'Server'],
  [3, 'Client'],
  [4, 'Producer'],
  [5, 'Consumer'],
]);

// Span names and operation attributes can contain user-supplied values. All
// display labels are constants, including the fallback for unknown operations.
const OPERATIONS = new Map([
  ['chat', ['model', 'Chat']],
  ['text_completion', ['model', 'Text completion']],
  ['generate_content', ['model', 'Generate content']],
  ['embeddings', ['model', 'Embeddings']],
  ['realtime_inference', ['model', 'Realtime inference']],
  ['user_speech', ['model', 'User speech']],
  ['fetch_response', ['span', 'Fetch response']],
  ['create_agent', ['agent', 'Create agent']],
  ['invoke_agent', ['agent', 'Invoke agent']],
  ['invoke_workflow', ['agent', 'Invoke workflow']],
  ['execute_tool', ['tool', 'Execute tool']],
  ['retrieval', ['retrieval', 'Retrieval']],
]);

const OPERATION_KEY = 'gen_ai.operation.name';
const CACHE_WRITE_KEY = 'gen_ai.usage.cache_write.input_tokens';
const LEGACY_CACHE_WRITE_KEY = 'gen_ai.usage.cache_creation.input_tokens';
const USAGE_FIELDS = new Map([
  ['gen_ai.usage.input_tokens', 'inputTokens'],
  ['gen_ai.usage.output_tokens', 'outputTokens'],
  ['gen_ai.usage.cache_read.input_tokens', 'cacheReadInputTokens'],
  [CACHE_WRITE_KEY, 'cacheWriteInputTokens'],
  ['gen_ai.usage.reasoning.output_tokens', 'reasoningOutputTokens'],
]);

const TRACE_ID = /^[0-9a-f]{32}$/i;
const SPAN_ID = /^[0-9a-f]{16}$/i;

function hexId(value, pattern) {
  return typeof value === 'string' && pattern.test(value) && /[^0]/.test(value)
    ? value.toLowerCase()
    : null;
}

function uint64(value) {
  // Modern epoch timestamps cannot fit in a safe JS number. Reject an already
  // rounded JSON number instead of inventing precision for relative timings.
  const n = typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value)
    : typeof value === 'string' && /^[0-9]{1,20}$/.test(value) ? BigInt(value)
    : -1n;
  return n >= 0n && n <= MAX_UINT64 ? n : null;
}

function attributesOf(span, diagnostics) {
  const attributes = new Map();
  if (!Array.isArray(span.attributes)) return attributes;
  for (const attribute of span.attributes) {
    const key = attribute?.key;
    if (key !== OPERATION_KEY && key !== LEGACY_CACHE_WRITE_KEY && !USAGE_FIELDS.has(key)) continue;
    if (attributes.has(key)) {
      diagnostics.add('duplicate-attribute', 'A supported attribute appears more than once. The first value is used.');
      continue;
    }
    attributes.set(key, attribute.value);
  }
  return attributes;
}

function usageCount(attributes, key, diagnostics) {
  if (!attributes.has(key)) return null;
  const count = uint64(attributes.get(key)?.intValue);
  if (count === null || count > MAX_SAFE_COUNT) {
    diagnostics.add('invalid-token-count', 'A token count is outside the supported non-negative safe integer range.');
    return null;
  }
  return Number(count);
}

function spanDetails(span, attributes, kind, diagnostics) {
  const spanKind = SPAN_KINDS.get(span.kind ?? 0) ?? 'Unspecified';
  const details = { spanKind };
  // Keep model usage separate from agent aggregates to avoid double counting.
  if (kind !== 'model') return details;
  for (const [key, field] of USAGE_FIELDS) {
    const count = usageCount(attributes, key, diagnostics);
    if (count !== null) details[field] = count;
  }
  const legacyCount = usageCount(attributes, LEGACY_CACHE_WRITE_KEY, diagnostics);
  if (legacyCount !== null) {
    if (details.cacheWriteInputTokens === undefined) {
      details.cacheWriteInputTokens = legacyCount;
    } else if (details.cacheWriteInputTokens !== legacyCount) {
      diagnostics.add('conflicting-cache-usage', 'Cache write fields disagree. The current cache write value is used.');
    }
  }
  return details;
}

function parseSpan(span, index, diagnostics) {
  const traceId = hexId(span?.traceId, TRACE_ID);
  const rawId = hexId(span?.spanId, SPAN_ID);
  if (traceId === null || rawId === null) {
    diagnostics.add('invalid-span-id', 'A span has an invalid trace or span identifier and was skipped.', 'error');
    return null;
  }
  const hasParent = span.parentSpanId !== undefined && span.parentSpanId !== '';
  const rawParentId = hasParent ? hexId(span.parentSpanId, SPAN_ID) : null;
  if (hasParent && rawParentId === null) {
    diagnostics.add('invalid-parent-id', 'An invalid parent identifier was omitted.');
  }
  const start = uint64(span.startTimeUnixNano);
  const end = uint64(span.endTimeUnixNano);
  const duration = start !== null && end !== null && end >= start ? end - start : null;
  if (duration === null) {
    diagnostics.add('invalid-span-time',
      'A span duration is unavailable because its timestamps are missing, invalid, or reversed.', 'error');
  }
  const status = span.status?.code ?? 0;
  const state = status === 2 ? 'error' : status === 1 ? 'ok' : 'event';
  const attributes = attributesOf(span, diagnostics);
  const operation = OPERATIONS.get(attributes.get(OPERATION_KEY)?.stringValue);
  const spanKind = SPAN_KINDS.get(span.kind ?? 0) ?? 'Unspecified';
  const [kind, label] = operation ?? ['span', `${spanKind} span`];
  return {
    traceId, rawId, rawParentId, index, start, duration, kind, label, state,
    details: spanDetails(span, attributes, kind, diagnostics),
  };
}

function compareStart(a, b) {
  if (a.start === b.start) return a.index - b.index;
  if (a.start === null) return 1;
  if (b.start === null) return -1;
  return a.start < b.start ? -1 : 1;
}

function resolveParents(spans, diagnostics) {
  const byId = new Map(spans.map(span => [span.rawId, span]));
  for (const span of spans) {
    if (span.rawParentId !== null && !byId.has(span.rawParentId)) {
      span.rawParentId = null;
      diagnostics.add('missing-parent', 'A span parent is absent from its trace. The span is shown as a root.');
    }
  }

  // Iterative parent walks avoid a recursion limit on deep recorded traces.
  // A single back-edge removal per cycle preserves an inspectable forest.
  const visited = new Set();
  for (const span of spans) {
    const trail = new Set();
    let current = span;
    while (current !== undefined && !visited.has(current.rawId)) {
      trail.add(current.rawId);
      if (trail.has(current.rawParentId)) {
        current.rawParentId = null;
        diagnostics.add('cyclic-parent', 'A parent cycle was broken so the trace can be inspected.', 'error');
      }
      current = byId.get(current.rawParentId);
    }
    for (const id of trail) visited.add(id);
  }
}

function traceGroup(byId, index, diagnostics) {
  const spans = [...byId.values()].sort(compareStart);
  resolveParents(spans, diagnostics);
  const displayIds = new Map(spans.map((span, i) => [span.rawId, `s${i + 1}`]));
  const origin = spans[0].start;
  return {
    id: `t${index}`,
    label: `Trace ${index}`,
    steps: spans.map(span => ({
      id: displayIds.get(span.rawId),
      parentId: displayIds.get(span.rawParentId) ?? null,
      kind: span.kind,
      label: span.label,
      state: span.state,
      startMs: span.start === null ? null : Number(span.start - origin) / NANOS_PER_MS,
      durationMs: span.duration === null ? null : Number(span.duration) / NANOS_PER_MS,
      details: span.details,
    })),
  };
}

export function parseOtlp(value) {
  const traces = new Map();
  const byCode = new Map();
  const diagnostics = {
    add(code, message, severity = 'warning') {
      const previous = byCode.get(code);
      if (previous) previous.count += 1;
      else byCode.set(code, { code, message, severity, count: 1 });
    },
  };
  const array = (object, key) => {
    if (object && typeof object === 'object' && !Array.isArray(object)) {
      if (object[key] === undefined) return [];
      if (Array.isArray(object[key])) return object[key];
    }
    diagnostics.add('invalid-otlp-shape', 'An OTLP resource, scope, or span list has the wrong shape.', 'error');
    return [];
  };
  let count = 0;
  resources: for (const resource of array(value, 'resourceSpans')) {
    for (const scope of array(resource, 'scopeSpans')) {
      for (const input of array(scope, 'spans')) {
        count += 1;
        if (count > MAX_SPANS) {
          diagnostics.add('span-limit', 'The OTLP input exceeds the 20,000 span limit.', 'error');
          break resources;
        }
        const span = parseSpan(input, count, diagnostics);
        if (span === null) continue;
        if (!traces.has(span.traceId)) traces.set(span.traceId, new Map());
        const spans = traces.get(span.traceId);
        if (spans.has(span.rawId)) {
          diagnostics.add('duplicate-span', 'A span identifier was repeated within a trace. The first span is shown.', 'error');
          continue;
        }
        spans.set(span.rawId, span);
      }
    }
  }
  const groups = [...traces.values()].map((spans, i) => traceGroup(spans, i + 1, diagnostics));
  if (count === 0) diagnostics.add('empty-traces', 'The OTLP input contains no spans.', 'error');
  return {
    format: 'otlp',
    groups,
    diagnostics: [...byCode.values()].map(({ count: occurrences, ...issue }) => ({
      ...issue,
      message: occurrences === 1 ? issue.message : `${issue.message} (${occurrences} occurrences)`,
    })),
  };
}
