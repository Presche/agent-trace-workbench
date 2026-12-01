const SESSION_METHODS = new Set([
  'session/new', 'session/load', 'session/list', 'session/resume', 'session/fork',
  'session/prompt', 'session/cancel', 'session/close', 'session/delete',
  'session/rewind', 'session/set_config_option', 'session/set_mode',
  'session/request_permission', 'session/archive', 'session/unarchive',
  'session/set_title', 'session/status',
]);

const PROTOCOL_METHODS = new Set([
  'initialize', 'authenticate', 'auth/status', 'auth/status_update',
  'fs/read_text_file', 'fs/write_text_file', 'terminal/create', 'terminal/output',
  'terminal/release', 'terminal/wait_for_exit', 'terminal/kill',
]);

const UPDATE_NAMES = new Set([
  'user_message', 'user_message_chunk', 'agent_message', 'agent_message_chunk',
  'agent_thought', 'agent_thought_chunk', 'tool_call', 'tool_call_update',
  'plan', 'available_commands_update', 'current_mode_update', 'config_option_update',
  'session_info_update', 'state_update', 'subagent_update', 'session_replay_complete',
  'replay_complete', 'usage_update', 'prompt_suggestions_update',
]);

const TOOL_STATES = new Set(['pending', 'in_progress', 'completed', 'failed']);
const SESSION_STATES = new Set(['idle', 'running', 'starting', 'waiting', 'working']);
const STOP_REASONS = new Set([
  'end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled',
]);
const CONNECTION_EVENTS = new Set(['connect', 'disconnect']);
const MAX_STEPS = 40_000;

function diagnostic(code, message, line) {
  return { code, message, severity: 'warning', line };
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value) {
  return typeof value === 'string' && value !== '' ? value : null;
}

function requestId(value) {
  return typeof value === 'string' || Number.isSafeInteger(value);
}

function statusForUpdate(name, update) {
  if ((name === 'tool_call' || name === 'tool_call_update') && TOOL_STATES.has(update.status)) {
    return update.status;
  }
  if (name === 'state_update' && SESSION_STATES.has(update.state)) return update.state;
  return null;
}

function duration(request, responseTimestamp) {
  if (request.timestamp === null || responseTimestamp === null) return null;
  const elapsed = responseTimestamp - request.timestamp;
  return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null;
}

export function parseAcp(text) {
  const lines = text.split(/\r?\n/);
  const diagnostics = [];
  const steps = [];
  const activeConnections = new Map();
  const groupsBySession = new Map();
  const protocol = { id: 'protocol', label: 'Protocol', steps: [] };

  function sessionGroup(id) {
    if (id === null) return protocol;
    if (!groupsBySession.has(id)) {
      const ordinal = groupsBySession.size + 1;
      groupsBySession.set(id, { id: 'session-' + ordinal, label: 'Session ' + ordinal, steps: [] });
    }
    return groupsBySession.get(id);
  }

  function record(line, session, kind, label, state, timestamp, details = {}) {
    if (steps.length >= MAX_STEPS) throw new Error('ACP captures may produce up to 40,000 steps.');
    const step = { id: 's' + (steps.length + 1), parentId: null, kind, label, state,
      startMs: null, durationMs: null, line, details };
    const entry = { step, session, timestamp };
    steps.push(entry);
    return entry;
  }

  function connectionFor(name) {
    if (!activeConnections.has(name)) {
      activeConnections.set(name, { client: new Map(), agent: new Map(), sessions: new Set() });
    }
    return activeConnections.get(name);
  }

  for (const [index, lineText] of lines.entries()) {
    if (!lineText.trim()) continue;
    const line = index + 1;
    let frame;
    try {
      frame = JSON.parse(lineText);
    } catch {
      throw new Error('Invalid ACP JSON on line ' + line + '.');
    }

    if (!object(frame) || identifier(frame.connection) === null) {
      throw new Error('Expected an ACP JSONL capture envelope on line ' + line + '.');
    }
    if (line > MAX_STEPS) throw new Error('ACP captures may contain up to 40,000 lines.');

    // Epoch milliseconds are optional. Never infer time from frame positions.
    const timestamp = Number.isSafeInteger(frame.timestampMs) && frame.timestampMs >= 0
      ? frame.timestampMs : null;
    const connection = connectionFor(frame.connection);

    if (CONNECTION_EVENTS.has(frame.event) && frame.message === undefined) {
      const label = 'Connection ' + (frame.event === 'connect' ? 'opened' : 'closed');
      if (connection.sessions.size) {
        for (const session of connection.sessions) {
          record(line, session, 'connection', label, 'event', timestamp);
        }
      } else {
        record(line, null, 'connection', label, 'event', timestamp);
      }
      if (frame.event === 'disconnect') activeConnections.delete(frame.connection);
      continue;
    }

    const message = frame.message;
    if (!object(message) || message.jsonrpc !== '2.0' ||
        (frame.from !== 'client' && frame.from !== 'agent')) {
      throw new Error('Expected a directed JSON-RPC 2.0 message on line ' + line + '.');
    }
    const params = object(message.params) ? message.params : {};
    const session = identifier(params.sessionId);
    if (session !== null) {
      sessionGroup(session);
      connection.sessions.add(session);
    }

    if (typeof message.method === 'string') {
      if (message.id !== undefined && !requestId(message.id)) {
        throw new Error('Invalid ACP request ID on line ' + line + '.');
      }
      if (message.method === 'session/update' && message.id === undefined && object(params.update)) {
        const name = UPDATE_NAMES.has(params.update.sessionUpdate) ? params.update.sessionUpdate : 'other_update';
        const status = statusForUpdate(name, params.update);
        const state = status === 'failed' ? 'error' : 'event';
        const details = status === null ? {} : { status };
        if (name === 'state_update' && STOP_REASONS.has(params.update.stopReason)) {
          details.stopReason = params.update.stopReason;
        }
        record(line, session, 'update', name, state, timestamp, details);
        continue;
      }
      const method = SESSION_METHODS.has(message.method) || PROTOCOL_METHODS.has(message.method)
        ? message.method : 'other JSON-RPC method';
      if (message.id === undefined) {
        record(line, session, 'notification', method, 'event', timestamp, { direction: frame.from });
        continue;
      }
      const pending = connection[frame.from];
      if (pending.has(message.id)) {
        diagnostics.push(diagnostic('acp_duplicate_request', 'Request ID was already in flight in this direction.', line));
      }
      const entry = record(line, session, 'request', method, 'pending', timestamp, { direction: frame.from });
      pending.set(message.id, entry);
      continue;
    }

    const hasResult = Object.hasOwn(message, 'result');
    const hasError = Object.hasOwn(message, 'error');
    if ((!requestId(message.id) && message.id !== null) || hasResult === hasError) {
      throw new Error('Expected a JSON-RPC result or error on line ' + line + '.');
    }
    const opposing = connection[frame.from === 'client' ? 'agent' : 'client'];
    const entry = opposing.get(message.id);
    if (!entry) {
      diagnostics.push(diagnostic('acp_orphan_response', 'No matching request in this connection and direction.', line));
      record(line, null, 'response', 'Unmatched response', hasError ? 'error' : 'event', timestamp);
      continue;
    }

    opposing.delete(message.id);
    entry.step.state = hasError ? 'error' : 'ok';
    entry.step.durationMs = duration(entry, timestamp);
    if (entry.step.label === 'session/prompt' && STOP_REASONS.has(message.result?.stopReason)) {
      entry.step.details.stopReason = message.result.stopReason;
    }
    const returnedSession = object(message.result) ? identifier(message.result.sessionId) : null;
    if (returnedSession !== null && (entry.step.label === 'session/new' ||
        entry.step.label === 'session/fork' || entry.step.label === 'session/load')) {
      entry.session = returnedSession;
      sessionGroup(returnedSession);
      connection.sessions.add(returnedSession);
    }
    if (hasError && Number.isSafeInteger(message.error?.code)) entry.step.details.errorCode = message.error.code;
  }

  for (const entry of steps) sessionGroup(entry.session).steps.push(entry.step);
  const groups = [...groupsBySession.values()].filter(group => group.steps.length);
  if (protocol.steps.length) groups.push(protocol);
  if (!groups.length) throw new Error('The ACP capture contains no recorded steps.');

  const starts = new Map();
  for (const entry of steps) {
    if (entry.timestamp !== null) {
      starts.set(entry.session, Math.min(entry.timestamp, starts.get(entry.session) ?? Infinity));
    }
  }
  for (const entry of steps) {
    if (entry.timestamp !== null) entry.step.startMs = entry.timestamp - starts.get(entry.session);
  }
  const unresolved = steps.filter(entry => entry.step.state === 'pending').length;
  if (unresolved) {
    diagnostics.push({ code: 'acp_incomplete_requests', message: unresolved + ' request(s) have no captured response.',
      severity: 'warning' });
  }
  return { format: 'acp', groups, diagnostics };
}
