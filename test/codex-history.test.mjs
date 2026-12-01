import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createCodexHistoryReader, parseCodexHistory, readHistoryGitAnchor } from '../src/codex-history.mjs';

const fixture = name => readFileSync(new URL('../fixtures/history-' + name + '.jsonl', import.meta.url), 'utf8');
const row = (type, payload, timestamp = '2026-01-01T00:00:00Z') => ({ timestamp, type, payload });
const header = fields => row('session_meta', { id: 'private-thread', ...fields });
const ev = (type, fields = {}) => row('event_msg', { type, ...fields });
const response = (type, fields) => row('response_item', { type, ...fields });
const data = records => records.map(r => JSON.stringify(r)).join('\n');
const parse = (...records) => parseCodexHistory(data(records));
const started = ev('task_started', { turn_id: 'private-turn' });
const ended = ev('task_complete', { turn_id: 'private-turn', last_agent_message: null });
const call = (name, id, args = '{}') => response('function_call', { name, call_id: id, arguments: args });
const result = (id, output) => response('function_call_output', { call_id: id, output });
const wrapper = code => 'Chunk ID: 123abc\nWall time: 0.1000 seconds\nProcess exited with code ' + code + '\nOutput:\n';
const paginated = header({ history_mode: 'paginated' });
const ts = Date.parse('2026-01-01T00:00:00Z');
function typed(item) {
  return ev('item_completed', { thread_id: '00000000-0000-4000-8000-000000000001', turn_id: 'private-turn',
    started_at_ms: ts + 100, completed_at_ms: ts + 350, item });
}
const command = { type: 'CommandExecution', id: 'private-item', command: ['private-command'],
  cwd: '/private-path', parsed_cmd: [], source: 'agent', status: 'failed', exit_code: 9 };
const steps = trace => trace.groups[0].steps;

test('released legacy rollout records separate command evidence from the turn outcome', () => {
  for (const [name, code, outcome] of [['baseline', 0, 'ok'], ['candidate', 2, 'error']]) {
    const trace = parseCodexHistory(fixture(name));
    assert.equal(trace.format, 'codex-history');
    assert.deepEqual(trace.diagnostics, []);
    const [turn, user, action, assistant] = steps(trace);
    assert.equal(turn.state, 'ok');
    assert.equal(turn.line, 2);
    assert.equal(turn.endLine, 7);
    assert.equal(turn.durationMs, 5000);
    assert.equal(user.state, 'event');
    assert.equal(assistant.state, 'ok');
    assert.deepEqual(action, { id: 's3', parentId: turn.id, kind: 'command', label: 'Run command',
      state: outcome, line: 4, endLine: 5, startMs: 3000, durationMs: 1000, details: { exitCode: code } });
    assert.doesNotMatch(JSON.stringify(trace), /demo-|synthetic|00000000|aaaaaaaaaa|sample/i);
  }
});

test('the Git helper uses only the initial physical session header and full hash', () => {
  const full = 'AB'.repeat(20), fields = { cwd: '/private', git: { commit_hash: full, branch: 'private', repository_url: 'private' } };
  assert.deepEqual(readHistoryGitAnchor('\uFEFF\r\n' + data([header(fields), header({ git: { commit_hash: 'c'.repeat(40) } })])), { commit: full.toLowerCase() });
  assert.equal(readHistoryGitAnchor(data([header({ git: { commit_hash: 'c'.repeat(64) } })])).commit, 'c'.repeat(64));
  for (const value of ['abc', 'a'.repeat(41), 'HEAD', ['a'.repeat(40)], null]) {
    assert.deepEqual(readHistoryGitAnchor(data([header({ git: { commit_hash: value } }), header(fields)])), { commit: null });
  }
  assert.deepEqual(readHistoryGitAnchor(data([started, header(fields)])), { commit: null });
  assert.doesNotMatch(JSON.stringify(parse(header(fields), started, ended)), /private|ABAB|abab/);
});

test('paginated canonical actions supply status and timing without double counting raw calls', () => {
  const trace = parse(paginated, started, call('exec_command', 'private-item'), typed(command),
    result('private-item', wrapper(0)), ended);
  const [turn, action] = steps(trace);
  assert.equal(steps(trace).length, 2);
  assert.equal(turn.state, 'ok');
  assert.equal(action.state, 'error');
  assert.equal(action.startMs, 100);
  assert.equal(action.durationMs, 250);
  assert.equal(action.endLine, 4);
  assert.equal(action.details.exitCode, 9);
  assert.doesNotMatch(JSON.stringify(trace), /private/);
});

test('only known typed fields can set outcomes', () => {
  const trace = parse(paginated, started,
    typed({ ...command, status: 'private-status', exit_code: null, aggregated_output: 'Process exited with code 1' }),
    typed({ type: 'FileChange', id: 'private-file', status: 'declined', changes: { '/private': { type: 'delete' } } }),
    typed({ type: 'McpToolCall', id: 'private-tool', status: 'completed', tool: 'private', arguments: { private: true } }),
    typed({ type: 'AgentMessage', id: 'private-message', content: [{ text: 'private' }] }), ended);
  assert.deepEqual(steps(trace).map(s => s.state), ['ok', 'event', 'error', 'ok', 'ok']);
  assert.doesNotMatch(JSON.stringify(trace), /private/);
});

test('opaque output and output bodies never set an exit code', () => {
  const trace = parse(header(), started, call('exec_command', 'c1'), result('c1', wrapper(0) + wrapper(7)),
    call('exec_command', 'c2'), result('c2', 'Output:\n' + wrapper(8)),
    call('private-name', 'c3'), result('c3', wrapper(9)),
    response('function_call', { call_id: 'c4', namespace: 'private-ns', name: 'exec_command', arguments: '{}' }),
    result('c4', wrapper(10)), call('shell', 'c5'),
    result('c5', JSON.stringify({ metadata: { exit_code: 2 }, output: wrapper(0) })), ended);
  assert.deepEqual(steps(trace).slice(1).map(s => [s.state, s.details.exitCode]), [
    ['ok', 0], ['event', undefined], ['event', undefined], ['event', undefined], ['error', 2],
  ]);
  assert.doesNotMatch(JSON.stringify(trace), /private/);
});

test('a follow-up poll confirms a running process and preserves the initiating row', () => {
  const running = 'Wall time: 0.1000 seconds\nProcess running with session ID 81234\nOutput:\nstill busy';
  const trace = parse(header(), started, call('exec_command', 'c1'), result('c1', running),
    call('write_stdin', 'c2', '{"session_id":81234,"chars":""}'), result('c2', wrapper(3)), ended);
  assert.equal(steps(trace).length, 2);
  assert.equal(steps(trace)[1].line, 3);
  assert.equal(steps(trace)[1].endLine, 6);
  assert.equal(steps(trace)[1].state, 'error');
  assert.doesNotMatch(JSON.stringify(trace), /81234|still busy/);
});

test('approval requests, prose and reasoning are never proof of pending approval', () => {
  const trace = parse(header(), started, response('reasoning', { summary: [{ text: 'private' }] }),
    ev('exec_approval_request', { call_id: 'private' }), ev('request_permissions', { reason: 'private' }),
    ev('agent_message', { message: 'private awaiting approval' }), ended);
  assert.deepEqual(steps(trace).map(s => s.kind), ['turn', 'message']);
  assert.doesNotMatch(JSON.stringify(trace), /private|approval/);
});

test('interruptions are terminal and become failures only with explicit error evidence', () => {
  const abort = fields => ev('turn_aborted', { turn_id: 'private-turn', reason: 'interrupted', ...fields });
  const [interrupted] = steps(parse(header(), started, abort({})));
  assert.equal(interrupted.state, 'event');
  assert.equal(interrupted.details.status, 'aborted');
  assert.equal(interrupted.endLine, 3);
  const bad = parse(header(), started, abort({ error: { message: 'private-reason' } }));
  assert.equal(steps(bad)[0].state, 'error');
  assert.equal(steps(parse(header(), started, ev('task_complete', { turn_id: 'private-turn', error: { message: 'private' } })))[0].state, 'error');
  assert.doesNotMatch(JSON.stringify(bad), /private/);
});

test('truncation preserves recoverable rows and never includes raw malformed text', () => {
  const trace = parseCodexHistory(data([header(), started, call('exec_command', 'private-call')]) + '\n{"private":');
  assert.deepEqual(steps(trace).map(s => s.state), ['pending', 'pending']);
  assert.deepEqual(trace.diagnostics.map(d => [d.code, d.line]), [
    ['history_truncated', 4], ['history_incomplete_turn', 2], ['history_incomplete_item', 3],
  ]);
  assert.doesNotMatch(JSON.stringify(trace), /private/);
  assert.throws(() => parseCodexHistory(data([header()]) + '\n{private\n' + JSON.stringify(ended)), /line 2\./);
});

test('incremental rows preserve recovered steps and distinguish trailing blanks from a later record', () => {
  const rows = ['\uFEFF', JSON.stringify(header()), JSON.stringify(started), '{private', '  ', ''];
  const reader = createCodexHistoryReader();
  for (const line of rows) reader.push(line);
  const expected = parseCodexHistory(rows.join('\r\n'));
  assert.deepEqual(reader.finish(), expected);
  assert.deepEqual(reader.finish(), expected);
  assert.throws(() => reader.push(JSON.stringify(ended)), /already finished/);
  const middle = createCodexHistoryReader();
  for (const line of rows) middle.push(line);
  assert.throws(() => middle.push(JSON.stringify(ended)), /^Error: Invalid Codex history record on line 4\.$/);
});

test('history readers accept 200,000 physical lines and cap normalized steps at 40,000', () => {
  const reader = createCodexHistoryReader();
  reader.push(JSON.stringify(header()));
  for (let i = 1; i < 200_000; i++) reader.push('');
  assert.equal(reader.finish().diagnostics[0].code, 'history_empty');
  const oneTooMany = '\n'.repeat(200_000) + JSON.stringify(header());
  assert.throws(() => parseCodexHistory(oneTooMany), /200,000 lines/);

  const actions = createCodexHistoryReader();
  actions.push(JSON.stringify(header()));
  actions.push(JSON.stringify(started));
  const message = JSON.stringify(ev('agent_message'));
  for (let i = 1; i < 40_000; i++) actions.push(message);
  assert.throws(() => actions.push(message), /40,000 steps/);
});

test('a terminal marker for an earlier turn cannot close a different current turn', () => {
  const trace = parse(header(), started, ev('turn_started', { turn_id: 'second' }), ended,
    ev('turn_complete', { turn_id: 'second' }));
  assert.deepEqual(steps(trace).map(s => [s.line, s.endLine]), [[2, 4], [3, 5]]);
  assert.deepEqual(trace.diagnostics, []);
});

test('extended 0.116.0 command outcomes override opaque raw results without double counting', () => {
  const typedEnd = ev('exec_command_end', { call_id: 'c1', turn_id: 'private-turn', command: ['private'], cwd: '/private',
    parsed_cmd: [], source: 'agent', stdout: '', stderr: 'private', aggregated_output: 'private', exit_code: 13,
    duration: { secs: 1, nanos: 500000000 }, formatted_output: 'private', status: 'failed' });
  for (const [rows, terminal] of [
    [[call('exec_command', 'c1'), result('c1', 'private output'), typedEnd], 5],
    [[call('exec_command', 'c1'), typedEnd, result('c1', wrapper(0))], 4],
    [[typedEnd, call('exec_command', 'c1'), result('c1', wrapper(0))], 3],
  ]) {
    const trace = parse(header(), started, ...rows, ended);
    const [turn, action] = steps(trace);
    assert.equal(steps(trace).length, 2);
    assert.equal(action.endLine, terminal);
    assert.equal(action.durationMs, 1500);
    assert.equal(action.state, 'error');
    assert.equal(action.details.exitCode, 13);
    assert.equal(turn.state, 'ok');
    assert.doesNotMatch(JSON.stringify(trace), /private/);
  }
});

test('extended patch end and standalone errors retain distinct source evidence', () => {
  const trace = parse(header(), started,
    response('custom_tool_call', { name: 'apply_patch', call_id: 'private-call', input: 'private' }),
    ev('patch_apply_end', { call_id: 'private-call', turn_id: 'private-turn', status: 'declined',
      success: false, changes: { '/private': {} }, stdout: '', stderr: 'private' }),
    response('custom_tool_call_output', { call_id: 'private-call', output: 'private' }),
    ev('error', { message: 'private', codex_error_info: 'internal_server_error' }), ended);
  assert.deepEqual(steps(trace).map(s => [s.kind, s.state, s.endLine]), [
    ['turn', 'error', 7], ['files', 'error', 4], ['notice', 'error', 6],
  ]);
  assert.doesNotMatch(JSON.stringify(trace), /private/);
  const rollback = parse(header(), started, ev('error', { message: 'private', codex_error_info: 'thread_rollback_failed' }), ended);
  assert.equal(steps(rollback)[0].state, 'ok');
});
