import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isCodexEvent, parseCodex } from '../src/codex.mjs';

const thread = (thread_id = 'example') => ({ type: 'thread.started', thread_id });
const start = { type: 'turn.started' };
const done = { type: 'turn.completed', usage: {} };
const item = (phase, id, type, fields = {}) => ({
  type: 'item.' + phase, item: { id, type, ...fields },
});
const capture = (...events) => parseCodex(events.map(event => JSON.stringify(event)).join('\r\n'));

test('the example comparison isolates one failed command and keeps its source lines', async () => {
  for (const [name, state, exitCode] of [['baseline', 'ok', 0], ['candidate', 'error', 1]]) {
    const text = await readFile(new URL('../fixtures/codex-' + name + '.jsonl', import.meta.url), 'utf8');
    const result = parseCodex(text);
    const [group] = result.groups;
    assert.equal(result.format, 'codex');
    assert.equal(group.id, 'thread-1');
    assert.equal(group.label, 'Thread 1');
    assert.deepEqual(result.diagnostics, []);
    const [turn, reasoning, command, message] = group.steps;
    assert.deepEqual(group.steps.map(step => step.label), ['Turn', 'Reasoning', 'Run command', 'Final message']);
    assert.deepEqual(group.steps.map(step => step.state), ['ok', 'ok', state, 'ok']);
    assert.deepEqual([turn.line, turn.endLine, command.line, command.endLine], [2, 7, 4, 5]);
    assert.deepEqual(command.details, { status: exitCode ? 'failed' : 'completed', exitCode });
    assert.deepEqual(turn.details, { inputTokens: 120, cachedInputTokens: 32, cacheWriteInputTokens: 0,
      outputTokens: 24, reasoningOutputTokens: 8 });
    assert.equal(turn.parentId, null);
    for (const step of [reasoning, command, message]) assert.equal(step.parentId, turn.id);
    for (const step of group.steps) {
      assert.equal(step.startMs, null);
      assert.equal(step.durationMs, null);
    }
  }
});

test('wire IDs are scoped per thread and turn; overlapping lifecycles preserve first-seen order', () => {
  const result = capture(thread(), start,
    item('started', 'x', 'todo_list'), item('started', 'y', 'web_search'),
    item('updated', 'x', 'todo_list'), item('completed', 'y', 'web_search'),
    item('completed', 'x', 'todo_list'), done, thread('second'), start,
    item('completed', 'x', 'agent_message'), done, thread(), start,
    item('completed', 'x', 'reasoning'), done);
  const [a, b] = result.groups;
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(a.steps.map(s => [s.label, s.line, s.endLine]), [
    ['Turn', 2, 8], ['Update plan', 3, 7], ['Search web', 4, 6],
    ['Turn', 14, 16], ['Reasoning', 15, 15],
  ]);
  assert.equal(a.steps[4].parentId, a.steps[3].id);
  assert.deepEqual(b.steps.map(s => s.label), ['Turn', 'Final message']);
  assert.equal(new Set([...a.steps, ...b.steps].map(s => s.id)).size, 7);
});

test('a failed command and its successful retry are separate observed outcomes', () => {
  const trace = capture(thread(), start,
    item('completed', 'a', 'command_execution', { exit_code: 1, status: 'completed' }),
    item('completed', 'b', 'command_execution', { exit_code: 0 }),
    item('completed', 'c', 'command_execution', { status: 'declined', exit_code: null }), done);
  assert.deepEqual(trace.groups[0].steps.map(s => s.state), ['ok', 'error', 'ok', 'error']);
});

test('stream error may be followed by success; explicit turn failure leaves unfinished items pending', () => {
  for (const [closing, state] of [[done, 'ok'], [{ type: 'turn.failed', error: { message: 'hidden' } }, 'error']]) {
    const trace = capture(thread(), start, item('started', 'a', 'mcp_tool_call', { status: 'in_progress' }),
      { type: 'error', message: 'hidden' }, closing);
    const [turn, tool, error] = trace.groups[0].steps;
    assert.equal(turn.state, state);
    assert.equal(turn.endLine, 5);
    assert.equal(tool.state, 'pending');
    assert.equal(tool.endLine, undefined);
    assert.equal(error.endLine, 4);
    assert.equal(error.kind, 'stream-error');
    assert.equal(error.parentId, turn.id);
    assert.deepEqual(trace.diagnostics.map(d => d.code), ['codex_incomplete_items']);
    assert.ok(!JSON.stringify(trace).includes('hidden'));
  }
});

test('summaries and diagnostics contain only allowlisted labels, statuses and numbers', () => {
  const secret = 'PRIVATE-MARKER';
  const trace = capture(thread(secret), item('completed', secret + '0', 'error', { message: secret }), start,
    { type: secret },
    item('completed', secret + '1', 'file_change', { status: 'completed', changes: [
      { kind: 'add', path: secret }, { kind: 'update', path: secret }, { kind: 'delete', path: secret },
      { kind: secret, path: secret }, { kind: 'add', path: secret },
    ] }),
    item('completed', secret + '2', 'mcp_tool_call', { server: secret, tool: secret, arguments: secret,
      result: { content: [{ text: secret }] }, error: { message: secret }, status: 'failed' }),
    item('completed', secret + '3', secret, { text: secret, status: secret, exit_code: 71 }),
    item('completed', secret + '4', 'command_execution', { command: secret, aggregated_output: secret, status: secret }),
    item('completed', secret + '5', 'web_search', { query: secret, action: { url: 'https://' + secret } }),
    item('completed', secret + '6', 'reasoning', { text: secret }),
    item('completed', secret + '7', 'collab_tool_call', { tool: secret, sender_thread_id: secret, prompt: secret,
      receiver_thread_ids: [secret], agents_states: { [secret]: { message: secret } }, status: 'completed' }),
    item('completed', secret + '8', 'agent_message', { text: secret }),
    item('completed', secret + '9', 'todo_list', { items: [{ text: secret, completed: false }] }),
    { type: 'turn.completed', usage: { input_tokens: 0, output_tokens: -5, cached_input_tokens: secret,
      reasoning_output_tokens: 3.5, [secret]: 8 } });
  const [notice, turn, files, tool, unknown, command] = trace.groups[0].steps;
  assert.equal(notice.parentId, null);
  assert.equal(notice.state, 'event');
  assert.deepEqual(turn.details, { inputTokens: 0 });
  assert.deepEqual(files.details, { status: 'completed', filesAdded: 2, filesUpdated: 1, filesDeleted: 1 });
  assert.equal(tool.state, 'error');
  assert.deepEqual(unknown.details, {});
  assert.equal(command.state, 'event');
  assert.ok(!JSON.stringify(trace).includes(secret));
});

test('partial streams retain source lines, inferred hierarchy, and unknown timing', () => {
  const text = '\n' + JSON.stringify(item('updated', 'p', 'todo_list')) + '\n{"message":"PRIVATE';
  const trace = parseCodex(text);
  assert.deepEqual(trace.groups[0].steps.map(s => [s.state, s.line, s.endLine, s.durationMs]),
    [['pending', 2, undefined, null], ['pending', 2, undefined, null]]);
  assert.deepEqual(trace.diagnostics.map(d => d.code), ['codex_missing_thread_start', 'codex_missing_turn_start',
    'codex_missing_item_start', 'codex_invalid_final_line', 'codex_incomplete_turn', 'codex_incomplete_items']);
  assert.equal(trace.diagnostics[3].severity, 'error');
  assert.ok(!JSON.stringify(trace).includes('PRIVATE'));
});

test('invalid and conflicting records are bounded and do not expose source values', () => {
  assert.equal(isCodexEvent({ type: 'error' }), true);
  assert.equal(isCodexEvent({ type: '__proto__' }), false);
  assert.throws(() => parseCodex('{"PRIVATE":1}\n'), /Expected a Codex event on line 1/);
  assert.throws(() => parseCodex('\n'.repeat(40_000) + '{}'), /40,000 lines/);
  const trace = capture(thread(), start, item('completed', '', 'reasoning'),
    item('completed', 'x', '__proto__'), item('updated', 'x', 'constructor'), done, done);
  assert.deepEqual(trace.groups[0].steps.map(s => s.label), ['Turn', 'Other item']);
  assert.deepEqual(trace.diagnostics.map(d => d.code), ['codex_invalid_item', 'codex_unknown_item',
    'codex_conflicting_item', 'codex_unmatched_turn_end']);
});
