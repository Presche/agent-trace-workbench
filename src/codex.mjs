const EVENT_TYPES = new Set([
  'thread.started', 'turn.started', 'turn.completed', 'turn.failed',
  'item.started', 'item.updated', 'item.completed', 'error',
]);
const ITEMS = new Map([
  ['command_execution', ['command', 'Run command']],
  ['file_change', ['files', 'Change files']],
  ['agent_message', ['message', 'Final message']],
  ['reasoning', ['reasoning', 'Reasoning']],
  ['mcp_tool_call', ['tool', 'Call tool']],
  ['collab_tool_call', ['tool', 'Call agent']],
  ['web_search', ['search', 'Search web']],
  ['todo_list', ['plan', 'Update plan']],
  ['error', ['notice', 'Agent notice']],
]);
const USAGE = new Map([
  ['input_tokens', 'inputTokens'], ['cached_input_tokens', 'cachedInputTokens'],
  ['cache_write_input_tokens', 'cacheWriteInputTokens'], ['output_tokens', 'outputTokens'],
  ['reasoning_output_tokens', 'reasoningOutputTokens'],
]);
const STATUS_ITEMS = new Set(['command_execution', 'file_change', 'mcp_tool_call', 'collab_tool_call']);
const STATUSES = new Set(['completed', 'in_progress', 'failed']);
const CHANGE_COUNTS = new Map([['add', 'filesAdded'], ['update', 'filesUpdated'], ['delete', 'filesDeleted']]);
const LIMIT = 40_000;

export function isCodexEvent(value) {
  return EVENT_TYPES.has(value?.type);
}

function itemDetails(item) {
  const details = {};
  const knownStatus = STATUS_ITEMS.has(item.type) && STATUSES.has(item.status);
  const declined = item.type === 'command_execution' && item.status === 'declined';
  if (knownStatus || declined) details.status = item.status;
  if (item.type === 'command_execution' && Number.isInteger(item.exit_code) &&
      item.exit_code >= -2147483648 && item.exit_code <= 2147483647) details.exitCode = item.exit_code;
  if (item.type === 'file_change' && Array.isArray(item.changes)) {
    Object.assign(details, { filesAdded: 0, filesUpdated: 0, filesDeleted: 0 });
    for (const change of item.changes) {
      const key = CHANGE_COUNTS.get(change?.kind);
      if (key) details[key]++;
    }
  }
  return details;
}

function itemOutcome(item, details) {
  // The exec processor also uses error items for config warnings and reroutes.
  if (item.type === 'error') return 'event';
  if (details.status === 'failed' || details.status === 'declined' ||
      (details.exitCode !== undefined && details.exitCode !== 0)) return 'error';
  if (details.status === 'in_progress') return 'pending';
  if (STATUS_ITEMS.has(item.type) && item.status != null && !details.status) return 'event';
  return 'ok';
}

export function parseCodex(text) {
  const lines = text.trimEnd().split(/\r?\n/, LIMIT + 1);
  if (lines.length > LIMIT) throw new Error('Codex captures may contain up to 40,000 lines.');
  const threads = new Map();
  const groups = [];
  const diagnostics = [];
  let thread, count = 0;

  function warn(code, message, line, severity = 'warning') {
    diagnostics.push({ code: 'codex_' + code, message, severity, line });
  }

  function newThread(key, line) {
    const ordinal = groups.length + 1;
    const group = { id: 'thread-' + ordinal, label: 'Thread ' + ordinal, steps: [] };
    const entry = { group, line, turn: null, lastTurn: null };
    threads.set(key, entry);
    groups.push(group);
    return entry;
  }

  function step(kind, label, line, parentId = null) {
    if (++count > LIMIT) throw new Error('Codex captures may produce up to 40,000 steps.');
    const entry = { id: 's' + count, parentId, kind, label, state: 'pending',
      startMs: null, durationMs: null, line, details: {} };
    thread.group.steps.push(entry);
    return entry;
  }

  function newTurn(line) {
    const turn = { step: step('turn', 'Turn', line), items: new Map() };
    thread.turn = turn;
    thread.lastTurn = turn.step;
    return turn;
  }

  function finishTurn(entry) {
    const turn = entry.turn;
    if (!turn) return;
    if (turn.step.state === 'pending') {
      warn('incomplete_turn', 'No terminal event was captured for this turn.', turn.step.line);
    }
    const pending = [...turn.items.values()].filter(item => item.state === 'pending');
    if (pending.length) {
      warn('incomplete_items', pending.length + ' item(s) have no confirmed outcome.', pending[0].line);
    }
    entry.turn = null;
  }

  for (const [index, raw] of lines.entries()) {
    if (!raw.trim()) continue;
    const line = index + 1;
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      if (groups.length && line === lines.length) {
        warn('invalid_final_line', 'The final line contains incomplete or invalid JSON.', line, 'error');
        break;
      }
      throw new Error('Invalid Codex JSON on line ' + line + '.');
    }
    if (typeof event?.type !== 'string') throw new Error('Expected a Codex event on line ' + line + '.');
    if (!isCodexEvent(event)) {
      warn('unknown_event', 'Skipped an unrecognized event type.', line);
      continue;
    }
    if (event.type === 'thread.started') {
      if (typeof event.thread_id !== 'string' || !event.thread_id) {
        throw new Error('Expected a Codex thread identifier on line ' + line + '.');
      }
      thread = threads.get(event.thread_id) ?? newThread(event.thread_id, line);
      continue;
    }
    if (!thread) {
      thread = newThread(null, line);
      warn('missing_thread_start', 'The capture has events before its first thread marker.', line);
    }
    if (event.type === 'turn.started') {
      finishTurn(thread);
      newTurn(line);
      continue;
    }
    if (event.type === 'error') {
      // The Rust processor can continue after reporting a stream error.
      const error = step('stream-error', 'Stream error', line, thread.turn?.step.id);
      error.state = 'error';
      error.endLine = line;
      continue;
    }
    if (event.type.startsWith('item.') &&
        (typeof event.item?.id !== 'string' || !event.item.id || typeof event.item.type !== 'string')) {
      warn('invalid_item', 'Skipped an item without a type or identifier.', line, 'error');
      continue;
    }
    if (!thread.turn && event.type === 'item.completed' && event.item.type === 'error') {
      // Config warnings can be emitted before the first turn.
      const notice = step('notice', 'Agent notice', line);
      notice.state = 'event';
      notice.endLine = line;
      continue;
    }
    if (!thread.turn && event.type.startsWith('turn.') && thread.lastTurn) {
      warn('unmatched_turn_end', 'Skipped a turn outcome following an already closed turn.', line);
      continue;
    }
    if (!thread.turn) {
      newTurn(line);
      warn('missing_turn_start', 'A turn was inferred from events without a start marker.', line);
    }
    const turn = thread.turn;
    if (event.type === 'turn.completed' || event.type === 'turn.failed') {
      turn.step.state = event.type === 'turn.completed' ? 'ok' : 'error';
      turn.step.endLine = line;
      for (const [key, target] of USAGE) {
        const value = event.usage?.[key];
        if (Number.isSafeInteger(value) && value >= 0) turn.step.details[target] = value;
      }
      finishTurn(thread);
      continue;
    }
    const { item } = event;
    const [kind, label] = ITEMS.get(item.type) ?? ['item', 'Other item'];
    let entry = turn.items.get(item.id);
    if (!entry) {
      entry = step(kind, label, line, turn.step.id);
      turn.items.set(item.id, entry);
      if (event.type === 'item.updated') warn('missing_item_start', 'Item update has no captured start.', line);
      if (!ITEMS.has(item.type)) warn('unknown_item', 'Unrecognized item type shown as Other item.', line);
    } else if (entry.endLine !== undefined || entry.label !== label) {
      warn('conflicting_item', 'Skipped an event for a closed item or a conflicting type.', line);
      continue;
    }
    entry.details = itemDetails(item);
    if (event.type === 'item.completed') {
      entry.state = itemOutcome(item, entry.details);
      if (entry.state !== 'pending') entry.endLine = line;
      if (entry.state === 'pending' || (entry.state === 'event' && STATUS_ITEMS.has(item.type))) {
        warn('uncertain_outcome', 'The terminal item event contains an unresolved status.', line);
      }
    }
  }
  for (const entry of threads.values()) {
    finishTurn(entry);
    if (!entry.group.steps.length) {
      warn('empty_thread', 'This thread contains no captured steps.', entry.line);
    }
  }
  if (!groups.length) throw new Error('The capture contains no recognized Codex events.');
  return { format: 'codex', groups, diagnostics };
}
