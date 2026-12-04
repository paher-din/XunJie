import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { StorageError } from '@xunjie/storage';
import { selectWorkspaceTurnModel } from '../dist/workspace-model-routing.js';

const baseUrl = 'http://127.0.0.1:30901/v1/xunjie';
function choice(modelId, url) {
  const onDevice = url === baseUrl;
  return { kind: 'personal', origin: 'self', connection: { connectionId: randomUUID(), routeId: randomUUID(), modelId, baseUrl: url,
    protocol: 'chat-completions', path: '/chat/completions', dialect: 'standard', parameterMode: 'plain',
    enabled: true, hasCredential: true, adapterState: 'ready', maxOutputTokens: 384, imageInput: !onDevice,
    capabilities: { text: 'declared', tools: onDevice ? 'unsupported' : 'verified' } } };
}
const local = choice('wepocketmodel-4b', baseUrl);
const cloud = choice('remote-model', 'https://provider.example/v1');
const grant = { ...cloud, origin: 'grant', grantId: randomUUID() };
const action = { draft: { references: [] } };
const workspace = { activity: { goal: '页框实验' }, inputId: 'now', action, actions: [{ inputId: 'now', action }] };
const question = { inputId: 'now', text: '请抄出采样间隔', context: {} };
const input = { identity: { kind: 'personal' }, turnId: 'this-turn', inputs: [question], originInput: question, sessionState: {} };

async function route({ selected = local, options = [local, cloud], cloudScore = 0, turn = input, context = workspace,
  endpoint = baseUrl, modelId = local.connection.modelId, decide } = {}) {
  const signal = new AbortController().signal;
  return selectWorkspaceTurnModel(turn, { version: 3, selected, options }, signal, () => ({ baseUrl: endpoint,
    async decide(request, receivedSignal) {
      assert.equal(receivedSignal, signal);
      if (decide) await decide(request);
      return { modelId, scores: { local: 1 - cloudScore, cloud: cloudScore } };
    } }), async () => context);
}

test('dispatch uses the inclusive cloud threshold and pins an authorized owner or grant', async () => {
  assert.deepEqual(await route({ selected: cloud, cloudScore: 0.299 }), { kind: 'personal', connectionId: local.connection.connectionId, owner: 'self' });
  assert.deepEqual(await route({ options: [local, grant, { ...grant }], cloudScore: 0.30 }),
    { kind: 'personal', connectionId: cloud.connection.connectionId, grantId: grant.grantId });
  const extra = choice('second-remote-model', 'https://second.example/v1');
  assert.equal(await route({ selected: cloud, cloudScore: 0.99, options: [local, extra, cloud] }), undefined);
  assert.deepEqual(await route({ selected: cloud, options: [local, extra, cloud] }),
    { kind: 'personal', connectionId: local.connection.connectionId, owner: 'self' });
});

test('missing, disabled, ambiguous or out-of-scope routes retain the current choice without classifying', async () => {
  const disabled = { ...cloud, connection: { ...cloud.connection, enabled: false } };
  const other = choice('another', 'https://second.example/v1');
  const school = { ...cloud, kind: 'school' };
  for (const setup of [{ options: [local] }, { options: [local, disabled] }, { options: [local, school] },
    { options: [local, cloud, other] }, { turn: { ...input, identity: { kind: 'school' } } },
    { endpoint: 'http://127.0.0.1:30902/v1/xunjie' }]) {
    assert.equal(await route({ ...setup, decide: () => assert.fail('unexpected classifier call') }), undefined);
  }
});

test('an unavailable classifier, input overflow or a mismatched model ID preserves the saved connection', async () => {
  for (const code of ['unavailable', 'invalid']) {
    assert.equal(await route({ cloudScore: 1, decide: () => { throw new StorageError(code); } }), undefined);
  }
  assert.equal(await route({ cloudScore: 1, modelId: 'wepocketmodel-2b' }), undefined);
  assert.equal(await route({ turn: { ...input, inputs: [{ ...question, text: '长'.repeat(8193) }] },
    decide: () => assert.fail('oversized input') }), undefined);
});

test('a resumed follow-up receives only the approved labels and previous student text', async () => {
  const resumed = { ...question, text: '接着这一步呢？' };
  const turn = { ...input, inputs: [], originInput: undefined, resumedInput: resumed, sessionState: { history: [
    { role: 'user', id: 'old', text: '推演 FIFO' }, { role: 'assistant', text: '模型的答案' },
    { role: 'user', id: 'tool', kind: 'tool-result', text: '工具的输出' }] } };
  const withRef = { draft: { references: [{ sourceName: '记录 A', source: { kind: 'text', content: '引用的完整正文' } }] } };
  const context = { ...workspace, action: withRef, actions: [{ inputId: 'now', action: withRef }] };
  let state;
  await route({ turn, context, decide: request => { state = request.state; } });
  assert.equal(state, '学生原话：接着这一步呢？\n工作区线索：活动：页框实验。本次引用：记录 A。上次学生说：推演 FIFO');
  await route({ turn: { ...turn, inputs: [question] }, context, decide: request => { state = request.state; } });
  assert.equal(state, question.text);
});

test('current and retained images and explicit tools require a capable destination even with a local decision', async () => {
  const image = { draft: { references: [{ sourceName: '截图', source: { kind: 'image' } }] } };
  const plugin = { ...action, pluginRefs: ['selected-plugin'] };
  const target = { kind: 'personal', connectionId: cloud.connection.connectionId, owner: 'self' };
  for (const current of [image, plugin]) {
    assert.deepEqual(await route({ context: { ...workspace, action: current, actions: [{ inputId: 'now', action: current }] } }), target);
  }
  const history = [{ role: 'user', id: 'old', text: '查看波形图' }];
  assert.deepEqual(await route({ turn: { ...input, sessionState: { history } },
    context: { ...workspace, actions: [{ inputId: 'old', action: image }, ...workspace.actions] } }), target);
});
