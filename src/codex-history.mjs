// Wire sources in openai/codex: rust-v0.100.0 core/src/tools/handlers/unified_exec.rs
// and tools/mod.rs, rust-v0.116.0 core/src/rollout/policy.rs (extended recordings),
// and rust-v0.172.0 codex-rs/{history,rollout/src/policy.rs,protocol/src/{items.rs,protocol.rs}}.
const MAX_HISTORY_LINES = 200_000;
const MAX_HISTORY_STEPS = 40_000;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const key = value => typeof value === 'string' && value.length ? value : null;
const natural = value => Number.isSafeInteger(value) && value >= 0;
const exitCode = value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
const labels = new Map([
  ['turn', 'Turn'], ['command', 'Run command'], ['files', 'Change files'], ['tool', 'Call tool'],
  ['message', 'Assistant message'], ['input', 'User message'], ['plan', 'Update plan'], ['notice', 'Recorded error'],
]);
const canonicalKinds = new Map([
  ['CommandExecution', 'command'], ['FileChange', 'files'], ['McpToolCall', 'tool'],
  ['DynamicToolCall', 'tool'], ['AgentMessage', 'message'], ['UserMessage', 'input'], ['Plan', 'plan'],
]);

function jsonOrNull(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function stamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function rustDuration(value) {
  if (!natural(value?.secs) || !natural(value?.nanos) || value.nanos >= 1e9) return null;
  const ms = value.secs * 1000 + value.nanos / 1e6;
  return ms <= Number.MAX_SAFE_INTEGER ? ms : null;
}

// A fork can contain copied session headers. Only the physical rollout's first header is its anchor.
export function readHistoryGitAnchor(text) {
  const first = typeof text === 'string' ? jsonOrNull(text.trimStart().split('\n', 1)[0]) : null;
  const hash = first?.type === 'session_meta' && key(first.payload?.id) ? first.payload.git?.commit_hash : null;
  return { commit: typeof hash === 'string' && /^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(hash) ? hash.toLowerCase() : null };
}

function classifyCall(p) {
  if (p.namespace != null && p.namespace !== 'functions') return 'tool';
  if (p.name === 'apply_patch') return 'files';
  if (p.type === 'function_call' && ['exec_command', 'write_stdin', 'shell', 'shell_command'].includes(p.name)) return 'command';
  return 'tool';
}

// Inspect only the recognized wrapper for the matching built-in. Output bodies can contain
// arbitrary copies of these strings. They must never supply an outcome or an exported value.
function commandResult(name, output) {
  if (typeof output !== 'string') return null;
  if (name === 'shell' || name === 'shell_command') {
    const wrapped = output.startsWith('{') ? jsonOrNull(output) : null;
    if (typeof wrapped?.output === 'string' && exitCode(wrapped.metadata?.exit_code)) return { code: wrapped.metadata.exit_code };
    const match = /^Exit code: (-?\d+)\r?\nWall time: \d+(?:\.\d+)? seconds\r?\n(?:Total output lines: \d+\r?\n)?Output:(?:\r?\n|$)/.exec(output);
    return match && exitCode(Number(match[1])) ? { code: Number(match[1]) } : null;
  }
  const match = /^(?:Command: [^\r\n]*\r?\n)?(?:Chunk ID: [A-Fa-f\d]+\r?\n)?Wall time: \d+(?:\.\d+)? seconds\r?\n(?:Process exited with code (-?\d+)|Process running with session ID (\d+))\r?\n(?:Original token count: \d+\r?\n)?Output:(?:\r?\n|$)/.exec(output);
  if (!match) return null;
  if (match[2]) return { process: match[2] };
  return exitCode(Number(match[1])) ? { code: Number(match[1]) } : null;
}

function setOutcome(step, status, code, success) {
  const known = ['completed', 'failed', 'declined', 'in_progress', 'inProgress'].includes(status);
  if (known) step.details.status = status === 'inProgress' ? 'in_progress' : status;
  if (exitCode(code)) step.details.exitCode = code;
  if (status === 'failed' || status === 'declined' || success === false || (exitCode(code) && code !== 0)) step.state = 'error';
  else if (status === 'in_progress' || status === 'inProgress') step.state = 'pending';
  else if (status === 'completed' || code === 0 || success === true) step.state = 'ok';
  else step.state = 'event';
}

export function createCodexHistoryReader(leadingBlankLines = 0) {
  const steps = [], diagnostics = [];
  const group = { id: 'session-1', label: 'Session 1', steps };
  const turns = new Map();
  const processes = new Map();
  let current, headerLine = 0, mode, row = leadingBlankLines, time, origin = Infinity;
  let invalidLine = 0, finishedTrace;

  function warn(code, message, line = row, severity = 'warning') {
    diagnostics.push({ code: 'history_' + code, message, line, severity });
  }

  function create(kind, state, parentId = null, startMs = time) {
    if (steps.length >= MAX_HISTORY_STEPS) throw new Error('Codex histories may produce up to 40,000 steps.');
    const step = { id: 's' + (steps.length + 1), parentId, kind: kind === 'input' ? 'message' : kind,
      label: labels.get(kind), state, startMs, durationMs: null, line: row, details: {} };
    steps.push(step);
    return step;
  }

  function newTurn(id, inferred) {
    const turn = { step: create('turn', 'pending', null, inferred ? null : time), calls: new Map(), typed: new Map() };
    if (id) turns.set(id, turn);
    if (inferred) warn('missing_turn_start', 'This turn has no captured start marker.');
    current = turn;
    return turn;
  }

  function owner(id) {
    return (id ? turns.get(id) : current) ?? newTurn(id, true);
  }

  function finish(step, state, endTime = time) {
    step.state = state;
    step.endLine = row;
    if (endTime !== null && step.startMs !== null && endTime >= step.startMs) step.durationMs = endTime - step.startMs;
  }

  function legacyResponse(p) {
    const output = p.type === 'function_call_output' || p.type === 'custom_tool_call_output';
    if (!output && p.type !== 'function_call' && p.type !== 'custom_tool_call') return;
    const id = key(p.call_id);
    if (!id) { warn('missing_call_id', 'Skipped a tool record without a call identifier.'); return; }
    if (output && !current) { warn('unmatched_output', 'A tool result has no matching open call.'); return; }
    const turn = owner(null);
    if (!output) {
      if (turn.calls.has(id)) { warn('duplicate_call', 'Skipped a repeated tool call identifier.'); return; }
      const kind = classifyCall(p);
      let processId;
      if (kind === 'command' && p.name === 'write_stdin' && typeof p.arguments === 'string') {
        const value = jsonOrNull(p.arguments)?.session_id;
        if (natural(value)) processId = String(value);
      }
      const typed = turn.typed.get(id);
      const step = processes.get(processId) ?? (typed?.kind === kind ? typed : create(kind, 'pending', turn.step.id));
      turn.calls.set(id, { step, name: kind === 'command' ? p.name : null, processId, type: p.type, received: false });
      return;
    }
    const call = turn.calls.get(id);
    if (!call || call.type + '_output' !== p.type || call.received) {
      warn('unmatched_output', 'A tool result has no matching open call.'); return;
    }
    call.received = true;
    const { step } = call;
    if (step.endLine !== undefined) return; // A typed record already supplied the outcome.
    const result = step.kind === 'command' ? commandResult(call.name, p.output) : null;
    if (result?.process) {
      processes.set(result.process, step);
      step.details.status = 'running';
      return;
    }
    if (call.processId && !result) return; // Poll returned without a confirmed exit.
    if (call.processId) processes.delete(call.processId);
    delete step.details.status;
    setOutcome(step, null, result?.code);
    finish(step, step.state);
  }

  function itemEnd(p) {
    const item = p.item;
    const kind = canonicalKinds.get(item?.type);
    if (!kind) return;
    const turn = owner(key(p.turn_id));
    const id = key(item.id);
    if (!id || turn.typed.has(id)) { warn('invalid_item', 'Skipped a completed item with a missing or repeated identifier.'); return; }
    const start = natural(p.started_at_ms) ? p.started_at_ms : null;
    const end = natural(p.completed_at_ms) && p.completed_at_ms > 0 ? p.completed_at_ms : time;
    const action = kind === 'command' || kind === 'files' || kind === 'tool';
    const step = create(kind, 'event', turn.step.id, start ?? (action ? null : end));
    turn.typed.set(id, step);
    if (action) setOutcome(step, item.status, kind === 'command' ? item.exit_code : null);
    else step.state = kind === 'input' ? 'event' : 'ok';
    if (step.state !== 'pending') finish(step, step.state, end);
    const duration = rustDuration(item.duration);
    if (duration !== null) {
      step.durationMs = duration;
      if (step.startMs === null && end !== null) step.startMs = end - duration;
    }
  }

  function handleEvent(p) {
    const id = key(p.turn_id);
    if (p.type === 'task_started' || p.type === 'turn_started') {
      if (id && turns.has(id)) { warn('duplicate_turn', 'Skipped a repeated turn start.'); return; }
      newTurn(id, false);
    } else if (['task_complete', 'turn_complete', 'turn_aborted'].includes(p.type)) {
      const turn = owner(id);
      if (turn.step.endLine !== undefined) { warn('duplicate_end', 'Skipped a second terminal event for a turn.'); return; }
      const aborted = p.type === 'turn_aborted';
      if (aborted) turn.step.details.status = 'aborted';
      const failed = object(p.error) && typeof p.error.message === 'string' || (!aborted && turn.reportedError);
      finish(turn.step, failed ? 'error' : aborted ? 'event' : 'ok');
      if (natural(p.duration_ms)) turn.step.durationMs = p.duration_ms;
      if (current === turn) current = null;
    } else if (p.type === 'item_completed') {
      itemEnd(p);
    } else if (mode !== 'paginated' && (p.type === 'agent_message' || p.type === 'user_message')) {
      const parent = owner(id).step;
      const user = p.type === 'user_message';
      const step = create(user ? 'input' : 'message', user ? 'event' : 'ok', parent.id);
      step.endLine = row;
    } else if (mode !== 'paginated' && (p.type === 'patch_apply_end' || p.type === 'exec_command_end')) {
      const turn = owner(id);
      const callId = key(p.call_id);
      const kind = p.type === 'patch_apply_end' ? 'files' : 'command';
      if (!callId || turn.typed.has(callId)) { warn('invalid_item', 'Skipped an action with a missing or repeated identifier.'); return; }
      const call = turn.calls.get(callId);
      const step = call?.step.kind === kind ? call.step : create(kind, 'event', turn.step.id, null);
      turn.typed.set(callId, step);
      setOutcome(step, p.status, kind === 'command' ? p.exit_code : null, kind === 'files' ? p.success : null);
      finish(step, step.state);
      const duration = rustDuration(p.duration);
      if (duration !== null) {
        step.durationMs = duration;
        if (step.startMs === null && time !== null) step.startMs = time - duration;
      }
    } else if (mode !== 'paginated' && p.type === 'error' && typeof p.message === 'string') {
      const step = create('notice', 'error', current?.step.id);
      step.endLine = row;
      if (current && p.codex_error_info !== 'thread_rollback_failed') current.reportedError = true;
    } else if (p.type === 'thread_rolled_back') {
      warn('rollback', 'The session recorded a rollback. Earlier steps are shown in capture order.');
    }
  }

  function push(raw) {
    if (finishedTrace) throw new Error('This Codex history reader has already finished.');
    row++;
    if (row === 1 && raw.startsWith('\uFEFF')) raw = raw.slice(1);
    if (row > MAX_HISTORY_LINES) throw new Error('Codex histories may contain up to 200,000 lines.');
    if (!raw.trim()) return;
    if (invalidLine) throw new Error('Invalid Codex history record on line ' + invalidLine + '.');
    const record = jsonOrNull(raw);
    if (!record && headerLine) {
      // Only EOF can distinguish a truncated tail from corruption in the middle.
      invalidLine = row;
      return;
    }
    if (!object(record) || !object(record.payload) || typeof record.type !== 'string') {
      throw new Error('Invalid Codex history record on line ' + row + '.');
    }
    time = stamp(record.timestamp);
    if (time !== null) origin = Math.min(origin, time);
    const p = record.payload;
    if (!headerLine) {
      if (record.type !== 'session_meta' || !key(p.id)) throw new Error('Expected Codex session metadata on line ' + row + '.');
      headerLine = row;
      mode = p.history_mode ?? 'legacy';
      if (mode !== 'paginated' && mode !== 'legacy') throw new Error('Unsupported Codex history mode on line ' + row + '.');
    } else if (record.type === 'session_meta') {
      warn('additional_header', 'Additional session metadata appears in this history.');
    } else if (record.type === 'event_msg') {
      if (!key(p.type)) warn('invalid_event', 'Skipped a history event without its type.', row, 'error');
      else handleEvent(p);
    } else if (record.type === 'response_item' && mode === 'legacy') {
      legacyResponse(p);
    }
  }
  function finishHistory() {
    if (finishedTrace) return finishedTrace;
    if (!headerLine) throw new Error('The capture contains no Codex session metadata.');
    if (invalidLine) warn('truncated', 'The final history row contains incomplete or invalid JSON.', invalidLine);
    for (const step of steps) {
      if (step.state === 'pending') warn('incomplete_' + (step.kind === 'turn' ? 'turn' : 'item'),
        'No terminal outcome was captured for this ' + (step.kind === 'turn' ? 'turn.' : 'action.'), step.line);
      if (step.startMs !== null) origin = Math.min(origin, step.startMs);
    }
    for (const step of steps) if (step.startMs !== null) step.startMs -= origin;
    if (!steps.length) warn('empty', 'This session contains no recognized turn or action.', headerLine);
    current = undefined;
    turns.clear();
    processes.clear();
    finishedTrace = { format: 'codex-history', groups: [group], diagnostics };
    return finishedTrace;
  }

  return { push, finish: finishHistory };
}

export function parseCodexHistory(text) {
  const reader = createCodexHistoryReader();
  let start = 0;
  for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
    reader.push(text.slice(start, end));
    start = end + 1;
  }
  if (start < text.length) reader.push(text.slice(start));
  return reader.finish();
}
