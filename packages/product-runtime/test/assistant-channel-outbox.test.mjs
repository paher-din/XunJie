import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChannelRouter } from '@xunjie/product-runtime/assistant-channels';

const identity = { environmentId: 'env', spaceId: 'space', principalId: 'person', kind: 'personal' };

function session() {
  return { sessionId: 'session-1', title: '微信', deleted: false, archived: false };
}

function answerPort(conversation) {
  return {
    conversation: async () => conversation,
    answerQuestion: async () => { throw new Error('no pending question'); },
    submit: async () => {
      conversation.messages.push({ inputId: 'input-2', turnId: 'turn-2', role: 'user', state: 'settled', text: '新的消息' });
      conversation.inputs.push({ inputId: 'input-2', turnId: 'turn-2', state: 'adopted', text: '新的消息' });
      conversation.messages.push({ inputId: 'input-2', turnId: 'turn-2', role: 'assistant', state: 'settled', text: '新的回复' });
      conversation.turns.push({ turnId: 'turn-2', state: 'completed' });
      return { inputId: 'input-2', turnId: 'turn-2' };
    },
  };
}

test('a queued reply is replayed after the next inbound message refreshes the channel token', async () => {
  const binding = { bindingId: 'binding-1', identity, kind: 'wechat', state: 'connected', sessionId: 'session-1',
    accountKey: 'account', accountName: '微信', credentials: { kind: 'wechat' }, notice: '微信会话已过期，回复待补发。请在手机上重新扫码。' };
  const conversation = { sessionId: 'session-1', lastSeq: 0, messages: [], inputs: [], turns: [], questions: [], tools: [], workspaces: [] };
  const pending = new Map([['outbox-1', { outboxId: 'outbox-1', bindingId: 'binding-1',
    sessionId: 'session-1', body: '过期前没有发出去的回复' }]]);
  const sent = [];
  let tokenValid = false;
  const channels = {
    list: async () => [binding],
    readById: async () => binding,
    update: async (_identity, _bindingId, change) => {
      if (change.notice !== undefined) binding.notice = change.notice;
      return binding;
    },
    pendingOutbox: async () => [...pending.values()],
    markOutboxSent: async (_identity, outboxId) => { pending.delete(outboxId); },
    enqueue: async (_identity, entry) => { pending.set(entry.outboxId, entry); },
  };
  const router = createChannelRouter({
    channels,
    sessions: { read: async () => session() },
    agent: async () => answerPort(conversation),
    images: { upload: async () => { throw new Error('unused'); } },
    subjects: async () => ({ active: [{ identity, scenario: 'student-assistant' }], unchecked: [] }),
    authorize: async () => {},
    log: () => {},
    createAdapter: async () => ({
      send: async text => {
        if (!tokenValid) throw new Error('context token expired');
        sent.push(text);
      },
      stop: async () => {},
    }),
  });

  await router.sync();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(sent, [], 'the first flush fails while the token is stale');

  tokenValid = true;
  await router.receive('binding-1', { peerId: 'peer', peerName: null, text: '新的消息', image: null,
    externalMessageId: 'message-2', contextToken: 'fresh-token', at: new Date().toISOString() });

  assert.deepEqual(sent, ['过期前没有发出去的回复', '新的回复'],
    'the next inbound message must replay the older queued reply before the new answer');
  assert.equal(pending.size, 0);
});

test('a successful new reply does not hide a still-queued older reply', async () => {
  const binding = { bindingId: 'binding-1', identity, kind: 'wechat', state: 'connected', sessionId: 'session-1',
    accountKey: 'account', accountName: '微信', credentials: { kind: 'wechat' }, notice: '微信暂时发不出去，回复已排队。' };
  const conversation = { sessionId: 'session-1', lastSeq: 0, messages: [], inputs: [], turns: [], questions: [], tools: [], workspaces: [] };
  const pending = new Map([['outbox-1', { outboxId: 'outbox-1', bindingId: 'binding-1',
    sessionId: 'session-1', body: '仍然发不出去的旧回复', runId: null }]]);
  const sent = [];
  const channels = {
    list: async () => [binding],
    readById: async () => binding,
    update: async (_identity, _bindingId, change) => {
      if (change.notice !== undefined) binding.notice = change.notice;
      return binding;
    },
    pendingOutbox: async () => [...pending.values()],
    markOutboxSent: async (_identity, outboxId) => { pending.delete(outboxId); },
    enqueue: async (_identity, entry) => { pending.set(entry.outboxId, entry); },
  };
  const router = createChannelRouter({
    channels,
    sessions: { read: async () => session() },
    agent: async () => answerPort(conversation),
    images: { upload: async () => { throw new Error('unused'); } },
    subjects: async () => ({ active: [{ identity, scenario: 'student-assistant' }], unchecked: [] }),
    authorize: async () => {},
    log: () => {},
    createAdapter: async () => ({
      send: async text => {
        if (text === '仍然发不出去的旧回复') throw new Error('still stale');
        sent.push(text);
      },
      stop: async () => {},
    }),
  });
  await router.sync();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(pending.size, 1);

  await router.receive('binding-1', { peerId: 'peer', peerName: null, text: '新的消息', image: null,
    externalMessageId: 'message-2', contextToken: 'fresh-token', at: new Date().toISOString() });

  assert.deepEqual(sent, ['新的回复']);
  assert.equal(pending.size, 1);
  assert.equal(binding.notice, '微信暂时发不出去，回复已排队。');
});

test('a reply queued for the current session still sends when an older session is also queued', async () => {
  const binding = { bindingId: 'binding-1', identity, kind: 'wechat', state: 'connected', sessionId: 'session-new',
    accountKey: 'account', accountName: '微信', credentials: { kind: 'wechat' }, notice: '微信暂时发不出去，回复已排队。' };
  const pending = new Map([
    ['outbox-old', { outboxId: 'outbox-old', bindingId: 'binding-1', sessionId: 'session-old', body: '旧会话的回复', runId: null }],
    ['outbox-new', { outboxId: 'outbox-new', bindingId: 'binding-1', sessionId: 'session-new', body: '新会话的回复', runId: null }],
  ]);
  const sent = [];
  const channels = {
    list: async () => [binding],
    readById: async () => binding,
    update: async (_identity, _bindingId, change) => {
      if (change.notice !== undefined) binding.notice = change.notice;
      return binding;
    },
    pendingOutbox: async () => [...pending.values()],
    markOutboxSent: async (_identity, outboxId) => { pending.delete(outboxId); },
    failStaleOutbox: async (_identity, _bindingId, sessionId) => {
      for (const [id, entry] of pending) if (entry.sessionId !== sessionId) pending.delete(id);
      return 1;
    },
  };
  const router = createChannelRouter({
    channels,
    sessions: { read: async () => ({ sessionId: 'session-new', title: '微信', deleted: false, archived: false }) },
    agent: async () => { throw new Error('unused'); },
    images: { upload: async () => { throw new Error('unused'); } },
    subjects: async () => ({ active: [{ identity, scenario: 'student-assistant' }], unchecked: [] }),
    authorize: async () => {},
    log: () => {},
    createAdapter: async () => ({
      send: async text => { sent.push(text); },
      stop: async () => {},
    }),
  });
  await router.sync();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(sent, ['新会话的回复']);
  assert.equal(pending.has('outbox-old'), false);
  assert.equal(pending.has('outbox-new'), false);
});
