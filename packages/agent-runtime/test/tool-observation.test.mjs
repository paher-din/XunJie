import assert from 'node:assert/strict';
import test from 'node:test';
import { executeTools } from '../dist/tools.js';

test('command exits are observable separately from tool delivery, without stdout or command text', async () => {
  for (const [name, exitCode, status] of [['run_command', 0, 'success'], ['run_command', 2, 'command_failed'], ['other', 1, 'success']]) {
    let attributes;
    const call = { toolCallId:'id', name, input:{command:'private input'}, executionMode:'foreground' };
    const receipt = { kind:'completed', outcome:'success', summary:'private output', data:{exitCode, stdout:'private output'} };
    await executeTools({
      calls:[call], registry:new Map([[name,{execute:async () => receipt}]]), budget:{},
      signal:new AbortController().signal, isActive:async () => true, contextFor:() => ({assertActive:async () => {}}),
      store:{startToolCall:async () => true, saveToolResult:async (_,saved) => assert.deepEqual(saved,receipt)},
      async traceSpan(_,meta,run) { const result = await run(); attributes = {...meta}; return result; },
    });
    assert.equal(attributes['xunjie.tool.status'],status);
    assert.equal(attributes['xunjie.command.exit_code'],name === 'run_command' ? exitCode : undefined);
    assert.doesNotMatch(JSON.stringify(attributes),/private/);
  }
});

test('tool observations surround execution and cannot replace the persisted result', async () => {
  const timeline = [];
  const call = { toolCallId: 'call', nativeCallId: 'native', callIndex: 0, name: 'example', input: {}, executionMode: 'foreground' };
  const receipt = { kind: 'completed', outcome: 'success', summary: 'ok' };
  const tool = {
    definition: { name: call.name },
    observe(event) {
      timeline.push(event.status ? `${event.event}:${event.status}` : event.event);
      throw new Error('diagnostics failed');
    },
    async execute() { timeline.push('execute'); return receipt; },
  };
  const result = await executeTools({
    calls: [call], registry: new Map([[call.name, tool]]), signal: new AbortController().signal,
    budget: { deadline: new Date(Date.now() + 5000).toISOString(), maxCallMs: 1000 },
    isActive: async () => true, contextFor: () => ({ assertActive: async () => {} }),
    store: {
      startToolCall: async () => true,
      async saveToolResult(_id, saved) { assert.deepEqual(saved, receipt); timeline.push('persist'); return false; },
    },
  });
  assert.equal(result, 'done');
  assert.deepEqual(timeline, ['PreToolUse', 'execute', 'persist', 'PostToolUse:success']);
});
