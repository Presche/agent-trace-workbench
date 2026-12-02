// t3 thread show/list --json, tag v0.1.14-nightly.20261201.5550:
// apps/server/src/cli/thread.ts, packages/contracts/src/{orchestratorMcp,orchestrationV2}.ts.
const statuses = new Set(['idle', 'preparing', 'queued', 'starting', 'running', 'waiting',
  'completed', 'interrupted', 'failed', 'cancelled', 'rolled_back']);
const messageRoles = new Set(['user', 'assistant', 'system']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = value => typeof value === 'string' && value.trim().length > 0;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function isT3Snapshot(value) {
  if (!object(value) || !object(value.thread)) return false;
  const { thread } = value;
  return identifier(thread.threadId) && identifier(thread.projectId) && identifier(thread.providerInstanceId) &&
    Object.hasOwn(thread, 'latestRunId') && Object.hasOwn(value, 'messages') && Object.hasOwn(value, 'error');
}

export function isT3ThreadList(value) {
  return Array.isArray(value) && value.length > 0 && value.every(thread =>
    object(thread) && identifier(thread.threadId) && identifier(thread.projectId) &&
    identifier(thread.providerInstanceId) && (thread.latestRunId === null || identifier(thread.latestRunId)) &&
    typeof thread.title === 'string' && typeof thread.settled === 'boolean' && typeof thread.snoozed === 'boolean' &&
    identifier(thread.createdAt) && identifier(thread.updatedAt) &&
    statuses.has(thread.status) && count(thread.itemCount) !== null);
}

export function parseT3ThreadList(threads) {
  const seen = new Set();
  const groups = threads.map((thread, index) => {
    if (seen.has(thread.threadId)) throw new Error('T3 thread list contains a duplicate thread. Export it again.');
    seen.add(thread.threadId);
    const number = index + 1;
    return { id: 'snapshot-' + number, label: 'T3 thread ' + number, steps: [],
      snapshot: { status: thread.status, itemCount: thread.itemCount,
        runCount: null, pendingRequestCount: null, hasError: null } };
  });
  return { format: 't3-snapshot', groups, diagnostics: [] };
}

export function parseT3Snapshot(value) {
  const { thread, messages, error } = value;
  const snapshot = {
    status: statuses.has(thread.status) ? thread.status : null,
    runCount: count(thread.runCount),
    itemCount: count(thread.itemCount),
    pendingRequestCount: count(thread.pendingRequestCount),
    hasError: error === null ? false : typeof error === 'string' ? error.trim().length > 0 : null,
  };
  const validMessages = Array.isArray(messages) && messages.every(message =>
    object(message) && messageRoles.has(message.role) && typeof message.text === 'string' &&
    (message.runId === null || identifier(message.runId)));
  const incomplete = Object.values(snapshot).includes(null) || !validMessages;
  return {
    format: 't3-snapshot',
    groups: [{ id: 'snapshot-1', label: 'T3 thread', steps: [], snapshot }],
    diagnostics: incomplete ? [{ code: 'invalid_t3_snapshot', severity: 'error',
      message: 'The T3 snapshot has missing or unsupported fields.' }] : [],
  };
}
