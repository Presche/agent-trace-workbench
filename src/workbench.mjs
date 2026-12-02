import { parseAcp } from './acp.mjs';
import { isCodexEvent, parseCodex } from './codex.mjs';
import { parseCodexHistory } from './codex-history.mjs';
import { parseOtlp } from './otlp.mjs';
import { isT3Snapshot, isT3ThreadList, parseT3Snapshot, parseT3ThreadList } from './t3-snapshot.mjs';

export const MAX_INPUT_BYTES = 10 * 1024 * 1024;
export const DEFAULT_POLICY = Object.freeze({ maxIncreaseMs: 100, maxIncreasePercent: 25 });

function parseLines(source) {
  const firstLine = source.trimStart().split('\n', 1)[0];
  let event;
  try {
    event = JSON.parse(firstLine);
  } catch {
    return parseAcp(source);
  }
  if (event?.type === 'session_meta') return parseCodexHistory(source);
  return isCodexEvent(event) ? parseCodex(source) : parseAcp(source);
}

export function normalizeTrace(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Provide a Codex, ACP, or OTLP run file.');
  if (text.length > MAX_INPUT_BYTES || new TextEncoder().encode(text).length > MAX_INPUT_BYTES) {
    throw new Error('Capture exceeds the 10 MiB limit.');
  }
  const source = text.replace(/^\uFEFF/, '');
  let value;
  try {
    value = JSON.parse(source);
  } catch {
    if (/^\s*\[/.test(source) || /^\s*\{\s*"resourceSpans"\s*:/.test(source)) {
      throw new Error('Malformed OTLP JSON capture.');
    }
    return parseLines(source);
  }
  if (value && typeof value === 'object' && Object.hasOwn(value, 'resourceSpans')) return parseOtlp(value);
  if (isT3Snapshot(value)) return parseT3Snapshot(value);
  if (isT3ThreadList(value)) return parseT3ThreadList(value);
  if (value && typeof value === 'object' && Object.hasOwn(value, 'connection')) return parseAcp(source);
  if (isCodexEvent(value)) return parseCodex(source);
  if (value?.type === 'session_meta') return parseCodexHistory(source);
  throw new Error('Unsupported run file. Use a Codex session or CLI log, ACP JSONL, an OTLP/HTTP JSON trace, or T3 thread show/list JSON.');
}

export function selectGroup(trace, id) {
  const group = trace.groups.find(entry => entry.id === id);
  if (!group) throw new Error('Unknown group identifier. Inspect the trace to list available groups.');
  return { ...trace, groups: [group] };
}

function childrenByParent(steps) {
  const children = new Map();
  for (const step of steps) {
    let siblings = children.get(step.parentId);
    if (!siblings) {
      siblings = [];
      children.set(step.parentId, siblings);
    }
    siblings.push(step);
  }
  return children;
}

function indexSiblings(steps) {
  const occurrences = new Map();
  const indexed = new Map();
  for (const step of steps) {
    const signature = JSON.stringify([step.kind, step.label, step.details?.direction]);
    const occurrence = (occurrences.get(signature) ?? 0) + 1;
    occurrences.set(signature, occurrence);
    indexed.set(signature + ':' + occurrence, { step, occurrence });
  }
  return indexed;
}

function metadataEqual(baseline, candidate) {
  const left = Object.entries(baseline ?? {}).sort(([a], [b]) => a < b ? -1 : Number(a > b));
  const right = Object.entries(candidate ?? {}).sort(([a], [b]) => a < b ? -1 : Number(a > b));
  return JSON.stringify(left) === JSON.stringify(right);
}

function isFailure(state) {
  return state === 'error' || state === 'pending';
}

function diff(a, b, policy, orderChanged) {
  const reasons = [];
  let regression = false;
  if (a.state !== b.state) {
    reasons.push('State changed from ' + a.state + ' to ' + b.state);
    regression = b.state === 'error' || (!isFailure(a.state) && b.state === 'pending');
  }
  const deltaMs = a.durationMs !== null && b.durationMs !== null
    ? b.durationMs - a.durationMs : null;
  if (deltaMs !== null && deltaMs > policy.maxIncreaseMs &&
      (a.durationMs === 0 || deltaMs / a.durationMs * 100 > policy.maxIncreasePercent)) {
    reasons.push('Duration increase exceeded both latency limits');
    regression = true;
  }
  if ((a.durationMs === null) !== (b.durationMs === null)) reasons.push('Timing availability changed');
  if (!metadataEqual(a.details, b.details)) reasons.push('Structural metadata changed');
  if (orderChanged) {
    reasons.push('Relative order changed');
    regression = true;
  }
  return { reasons, regression, deltaMs };
}

/**
 * Pairs each group by parent, step kind, safe label, direction and occurrence.
 * The walk stays iterative so deeply nested captures do not grow the call stack.
 */
export function assertComparableTraces(baseline, candidate) {
  if (baseline.format === 't3-snapshot' || candidate.format === 't3-snapshot') {
    throw new Error('T3 thread snapshots contain no recorded step history to compare.');
  }
  if (baseline.format !== candidate.format) throw new Error('Compare captures with the same format.');
}

export function compareTraces(baseline, candidate, options = {}) {
  assertComparableTraces(baseline, candidate);
  if ([baseline, candidate].some(trace => trace.diagnostics.some(item => item.code === 'history_truncated'))) {
    throw new Error('A Codex session has a truncated final record. Use a complete file to compare.');
  }
  if (baseline.groups.length !== 1 || candidate.groups.length !== 1) {
    throw new Error('Select one trace or session on each side before comparing.');
  }
  const policy = { ...DEFAULT_POLICY, ...options };
  for (const key of Object.keys(DEFAULT_POLICY)) {
    if (!Number.isFinite(policy[key]) || policy[key] < 0) {
      throw new Error('Latency limits must be finite, nonnegative numbers.');
    }
  }

  const left = baseline.groups[0].steps;
  const right = candidate.groups[0].steps;
  const leftChildren = childrenByParent(left);
  const rightChildren = childrenByParent(right);
  const counts = { baseline: left.length, candidate: right.length, matched: 0, added: 0,
    removed: 0, changed: 0, regressions: 0 };
  const changes = [];
  const queue = [{ a: null, b: null, ancestry: [] }];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const { a, b, ancestry } = queue[cursor];
    const before = indexSiblings(a === false ? [] : leftChildren.get(a) ?? []);
    const after = indexSiblings(b === false ? [] : rightChildren.get(b) ?? []);
    const sharedAfter = [...after.keys()].filter(key => before.has(key));
    let sharedBeforeIndex = 0;

    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const previous = before.get(key);
      const current = after.get(key);
      const previousStep = previous?.step ?? null;
      const currentStep = current?.step ?? null;
      const { step, occurrence } = previous ?? current;
      const parents = [...ancestry, step.label + ' #' + occurrence];
      const path = parents.join(' › ');
      queue.push({ a: previousStep?.id ?? false, b: currentStep?.id ?? false,
        ancestry: parents.length >= 7 ? ['…', ...parents.slice(-5)] : parents });

      let change, result;
      if (!previousStep) {
        change = 'added';
        result = { reasons: [isFailure(currentStep.state) ? 'New step is ' + currentStep.state : 'New step'],
          regression: isFailure(currentStep.state), deltaMs: null };
      } else if (!currentStep) {
        change = 'removed';
        result = { reasons: ['Baseline step is missing'], regression: true, deltaMs: null };
      } else {
        counts.matched++;
        const orderChanged = sharedAfter[sharedBeforeIndex++] !== key && baseline.format === 'acp';
        result = diff(previousStep, currentStep, policy, orderChanged);
        if (!result.reasons.length) continue;
        change = 'changed';
      }
      counts[change]++;
      if (result.regression) counts.regressions++;
      changes.push({ change, kind: step.kind, label: step.label, path,
        baseline: previousStep, candidate: currentStep, ...result });
    }
  }

  const diagnostics = {
    baseline: baseline.diagnostics,
    candidate: candidate.diagnostics,
  };
  const hasInvalidGraph = Object.values(diagnostics).some(items => items.some(item => item.severity === 'error'));
  return { format: baseline.format, passed: counts.regressions === 0 && !hasInvalidGraph,
    policy: { maxIncreaseMs: policy.maxIncreaseMs, maxIncreasePercent: policy.maxIncreasePercent },
    counts, changes, diagnostics };
}
