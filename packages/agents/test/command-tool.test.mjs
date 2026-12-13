import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { test } from 'node:test';
import { AgentError, portableHistory } from '@xunjie/agent-runtime';
import {
  CommandRefusal, commandSandboxDenial, commandToolName, createCommandPolicy, createCommandTool, resolveCommandWorkdir,
} from '../dist/capabilities/command/index.js';
import { toolFeedbackBytes } from '../dist/capabilities/tool-support.js';
import { createComponentWorkflow } from '../dist/teacher-assistant/component-workflow.js';

const root = path.resolve('/tmp/xunjie-command-a');

function context() {
  return { identity: { actorId: randomUUID(), role: 'student' }, sessionId: randomUUID(), turnId: randomUUID(),
    stepId: randomUUID(), toolCallId: randomUUID(), signal: new AbortController().signal, inputIds: [],
    originInputId: null, visibleAnswerInputIds: [], assertActive: async () => {}, ask: async () => ({ kind: 'closed' }) };
}

function harness(runner) {
  const calls = [];
  const tool = createCommandTool({
    policyFor: () => createCommandPolicy({ sessionRoot: root, platform: 'darwin' }),
    runner: { async run(request, signal) { calls.push({ request, aborted: signal.aborted }); return runner(request, signal); } },
  });
  const run = input => tool.execute({ toolCallId: randomUUID(), nativeCallId: 'run_command', callIndex: 0,
    name: commandToolName, input, executionMode: 'foreground' }, context());
  return { tool, calls, run };
}

test('component calculations survive a fresh step, detect repeated work and cannot cross teacher requests', async () => {
  const history = [], receipts = new Map(), ctx = context(), inputId = randomUUID();
  let executions = 0;
  const run = async (command, stdout, exitCode = 0) => {
    const toolCallId = randomUUID(), input = {command};
    const tool = createCommandTool({
      component: {inputId, history}, policyFor: () => createCommandPolicy({ sessionRoot: root, platform:'darwin' }),
      runner: {async run() { executions++; return {exitCode, stdout, stderr:'', truncated:false, cwd:root, sandboxDenied:false}; }},
    });
    const result = await tool.execute({name:'run_command',toolCallId,input,executionMode:'foreground'}, {...ctx,toolCallId});
    receipts.set(toolCallId, {state:'closed',name:'run_command',input,result});
    history.push({turnId:ctx.turnId,id:toolCallId,role:'user',version:1,kind:'tool-result',toolName:'run_command',toolOutcome:result.outcome,text:result.summary});
    return JSON.parse(result.summary);
  };
  const first = await run('node calc.js --peak 805.58','slope=57');
  assert.equal(first.calculationId,history[0].id);
  assert.doesNotMatch(history[0].text,/calc\.js/);
  const read = async (originId, id, turnId = ctx.turnId, offset = 0) => {
    const [tool] = await createComponentWorkflow(async key => receipts.get(key),undefined,undefined,originId,true,true,{contractAudit:true});
    return tool.execute({input:{mode:'read',field:'calculation',id,offset}}, {...ctx,turnId});
  };
  const [rebuilt] = portableHistory(history);
  const restored = await read(inputId,JSON.parse(rebuilt.text).calculationId);
  assert.equal(restored.outcome,'success',restored.summary);
  assert.match(restored.summary,/805\.58/);
  assert.match(restored.summary,/slope=57/);
  assert.equal((await read(randomUUID(),first.calculationId)).outcome,'error');
  assert.equal((await read(inputId,first.calculationId,randomUUID())).outcome,'error');
  assert.equal(executions,1);
  const repeat = await run('node calc.js --peak 805.58','slope=57');
  assert.match(repeat.note,/重复/);
  const third = await run('node calc.js --peak 805.61','slope=57');
  assert.match(third.note,/相同/);
  const next = await run('node calc.js --peak 814','slope=59');
  assert.match(next.note,/连续/);
  assert.equal(executions,4);
  const failed = await run('node bad.js','',1);
  assert.equal(failed.calculationId,undefined);
  assert.equal((await read(inputId,history.at(-1).id)).outcome,'error');
  history.push({turnId:ctx.turnId,kind:'tool-result',toolName:'design_course_component',toolOutcome:'success'});
  assert.equal((await run('node calc.js --peak 814','slope=59')).note,undefined);
  const long = '测量🌊'.repeat(2500);
  const large = await run(long, 'x'.repeat(12000));
  assert.ok(Buffer.byteLength(history.at(-1).text) <= toolFeedbackBytes);
  let text = '', offset = 0;
  do {
    const page = await read(inputId,large.calculationId,ctx.turnId,offset);
    assert.ok(Buffer.byteLength(page.summary) <= toolFeedbackBytes);
    const chunk = JSON.parse(page.summary);
    text += chunk.text;
    offset = chunk.nextOffset;
  } while (offset !== null);
  assert.equal(JSON.parse(text).command,long);
  assert.equal(JSON.parse(text).result,history.at(-1).text);
});

test('run_command 只向模型暴露命令和相对工作目录', () => {
  const { tool } = harness(async () => { throw new Error('unused'); });
  assert.equal(tool.definition.name, 'run_command');
  assert.equal(tool.supportsBackground, false);
  assert.equal(tool.timeoutPolicy, 'business');
  assert.ok(tool.definition.description.length <= 1000);
  assert.match(tool.definition.description, /命令目录/);
  assert.match(tool.definition.description, /由你决定/);
  assert.match(tool.definition.description, /exitCode/);
  assert.doesNotMatch(tool.definition.description, /已授权/);
  assert.equal(tool.definition.inputSchema.additionalProperties, false);
  const names = Object.keys(tool.definition.inputSchema.properties);
  assert.deepEqual(names.sort(), ['command', 'workdir']);
  assert.match(tool.definition.inputSchema.properties.workdir.description, /相对路径/);
  assert.match(tool.definition.inputSchema.properties.command.description, /一条命令/);
  assert.doesNotMatch(tool.definition.description, /绝对路径/);
});

test('相对工作目录留在命令目录内，绝对路径和越界路径在执行前拒绝', async () => {
  const { calls, run } = harness(async () => ({ exitCode: 0, stdout: '', stderr: '', truncated: false, cwd: root, sandboxDenied: false }));
  assert.equal(resolveCommandWorkdir(root, 'out/result'), path.join(root, 'out', 'result'));
  assert.equal(resolveCommandWorkdir(root), root);
  const accepted = await run({ command: 'echo ok', workdir: 'out/result' });
  assert.equal(accepted.outcome, 'success');
  assert.equal(calls[0].request.cwd, path.join(root, 'out', 'result'));
  assert.equal(calls[0].request.command, 'echo ok');
  const empty = await run({ command: '' });
  assert.equal(empty.outcome, 'error');
  assert.equal(empty.data.code, 'empty-command');
  assert.equal(calls.length, 1);
  for (const workdir of ['/etc', '../etc', 'out/../../etc', 'C:\\Windows', '\\\\server\\share']) {
    calls.length = 0;
    const refused = await run({ command: 'echo no', workdir });
    assert.equal(refused.outcome, 'error', workdir);
    assert.equal(refused.data.code, 'outside-root');
    assert.equal(calls.length, 0);
  }
});

test('模型只收到反馈上限内的输出尾部，完整输出留在记录里', async () => {
  const head = 'HEAD-MARKER';
  const tail = 'TAIL-MARKER';
  const stdout = head + 'x'.repeat(20_000) + tail;
  const result = await harness(async () => ({ exitCode: 0, stdout, stderr: '', truncated: false, cwd: root, sandboxDenied: false })).run({ command: 'yes' });
  assert.equal(result.outcome, 'success');
  assert.ok(Buffer.byteLength(result.summary) <= toolFeedbackBytes);
  assert.match(result.summary, new RegExp(tail));
  assert.doesNotMatch(result.summary, new RegExp(head));
  assert.match(result.summary, /尾部/);
  assert.equal(result.data.stdout, stdout);
  const short = await harness(async () => ({ exitCode: 0, stdout: '391', stderr: '', truncated: false, cwd: root, sandboxDenied: false })).run({ command: 'expr' });
  assert.match(short.summary, /391/);
  assert.doesNotMatch(short.summary, /尾部/);
  assert.equal(short.data.truncated, false);
});

test('非零退出码是命令结果，沙箱拒绝带上固定策略句', async () => {
  const failed = await harness(async () => ({ exitCode: 2, stdout: '', stderr: 'nope', truncated: false, cwd: root, sandboxDenied: false })).run({ command: 'false' });
  assert.equal(failed.outcome, 'success');
  assert.match(failed.summary, /"exitCode":2/);
  const denied = await harness(async () => ({ exitCode: 1, stdout: '', stderr: '', truncated: false, cwd: root, sandboxDenied: true })).run({ command: 'cat /etc/passwd' });
  assert.equal(denied.outcome, 'success');
  assert.equal(denied.data.note, commandSandboxDenial);
  assert.equal(denied.data.sandboxDenied, true);
});

test('沙箱没就绪或启动失败时命令没有成功结果，宿主异常原文不进模型', async () => {
  const missing = await harness(async () => { throw new CommandRefusal('sandbox-unavailable'); }).run({ command: 'echo hi' });
  assert.equal(missing.outcome, 'error');
  assert.equal(missing.data.code, 'sandbox-unavailable');
  assert.doesNotMatch(missing.summary, /sandbox-unavailable/);
  const leaked = await harness(async () => { throw new Error('secret /Users/teacher/.ssh/id_rsa'); }).run({ command: 'echo hi' });
  assert.equal(leaked.outcome, 'error');
  assert.equal(leaked.data.code, 'spawn-failed');
  assert.doesNotMatch(leaked.summary, /ssh/);
});

test('工作目录离开命令目录时丢弃结果', async () => {
  const escaped = await harness(async () => ({ exitCode: 0, stdout: 'gone', stderr: '', truncated: false, cwd: '/etc', sandboxDenied: false })).run({ command: 'pwd' });
  assert.equal(escaped.outcome, 'error');
  assert.equal(escaped.data.code, 'escaped-cwd');
  assert.doesNotMatch(escaped.summary, /gone/);
});

test('取消仍交给内核，不改写成命令失败', async () => {
  const tool = createCommandTool({
    policyFor: () => createCommandPolicy({ sessionRoot: root }),
    runner: { async run() { return { exitCode: 0, stdout: '', stderr: '', truncated: false, cwd: root, sandboxDenied: false }; } },
  });
  const ctx = context();
  ctx.assertActive = async () => { throw new AgentError('cancelled'); };
  await assert.rejects(() => tool.execute({ toolCallId: randomUUID(), nativeCallId: 'run_command', callIndex: 0,
    name: commandToolName, input: { command: 'echo hi' }, executionMode: 'foreground' }, ctx), AgentError);
});
