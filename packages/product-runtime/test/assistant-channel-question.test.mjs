import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChannelRouter, matchQuestionOption, waitForChannelReply } from '@xunjie/product-runtime/assistant-channels';

const presentation = {
  questionId: 'question-1',
  sourceInputId: 'input-1',
  question: '要创建这个项目吗？',
  source: '主页助手',
  options: [{ id: 'create', label: '创建项目' }, { id: 'cancel', label: '暂不创建' }],
  allowText: false,
  skippable: false,
};

function question(overrides = {}) {
  return {
    questionId: 'question-1', sessionId: 'session-1', turnId: 'turn-1', stepId: 'step-1', toolCallId: 'tool-1',
    version: 3, state: 'pending', presentation, answer: null, answerRequestId: null, deadline: null,
    createdAt: '2026-12-06T10:00:00.000Z', updatedAt: '2026-12-06T10:00:00.000Z', ...overrides,
  };
}

test('a phone reply matches a pending option by label or id', () => {
  assert.equal(matchQuestionOption([question()], '创建项目')?.optionId, 'create');
  assert.equal(matchQuestionOption([question()], '  创建项目  ')?.optionId, 'create');
  assert.equal(matchQuestionOption([question()], 'CREATE')?.optionId, 'create');
});

test('unmatched text and answered questions stay normal messages', () => {
  assert.equal(matchQuestionOption([question()], '我想先看看'), null);
  assert.equal(matchQuestionOption([question({ state: 'answered' })], '创建项目'), null);
  assert.equal(matchQuestionOption([question({ presentation: { ...presentation, options: [] } })], '创建项目'), null);
});

test('the newest pending question wins when options overlap', () => {
  const older = question({ questionId: 'older', createdAt: '2026-12-06T10:00:00.000Z' });
  const newer = question({ questionId: 'newer', createdAt: '2026-12-06T10:01:00.000Z', version: 4 });
  assert.equal(matchQuestionOption([older, newer], '创建项目')?.question.questionId, 'newer');
  assert.equal(matchQuestionOption([newer, older], '创建项目')?.question.version, 4);
});

test('an inbound phone option answers the pending question instead of creating another turn', async () => {
  const identity = { environmentId: 'env', spaceId: 'space', principalId: 'person', kind: 'personal' };
  const binding = {
    bindingId: 'binding-1', identity, kind: 'wechat', state: 'connected', sessionId: 'session-1',
    accountKey: 'account', accountName: '微信', credentials: { kind: 'wechat' }, notice: null,
  };
  const conversation = {
    sessionId: 'session-1', lastSeq: 0, messages: [], inputs: [],
    turns: [{ turnId: 'turn-1', state: 'completed' }], questions: [question()], tools: [], workspaces: [],
  };
  let answerInput = null, submitted = null;
  const port = {
    conversation: async () => conversation,
    answerQuestion: async (_identity, _sessionId, input) => {
      answerInput = input;
      return { requestId: input.requestId, questionId: input.questionId, questionVersion: 3,
        turnId: 'turn-1', status: 'accepted', reason: '' };
    },
    submit: async (_identity, input) => { submitted = input; throw new Error('should not submit'); },
  };
  const router = createChannelRouter({
    channels: {
      readById: async () => binding,
      list: async () => [binding],
    },
    sessions: { read: async () => ({ sessionId: 'session-1', title: '微信', deleted: false, archived: false }) },
    agent: async () => port,
    images: { upload: async () => { throw new Error('unused'); } },
    identity: async () => identity,
    authorize: async () => {},
    log: () => {},
  });
  await router.receive('binding-1', { peerId: 'peer', peerName: null, text: '创建项目', image: null,
    externalMessageId: 'message-1', contextToken: null, at: new Date().toISOString() });
  assert.equal(submitted, null);
  assert.equal(answerInput.answer.optionId, 'create');
  assert.equal(answerInput.questionId, 'question-1');
  assert.equal(answerInput.expectedVersion, 3);
});

test('a pending question is sent to the phone with its option labels', async () => {
  const identity = { environmentId: 'env', spaceId: 'space', principalId: 'person', kind: 'personal' };
  const conversation = {
    sessionId: 'session-1', lastSeq: 0,
    messages: [{ inputId: 'input-1', turnId: 'turn-1', role: 'user', state: 'settled', text: '帮我建个项目' }],
    inputs: [{ inputId: 'input-1', turnId: 'turn-1', state: 'adopted', text: '帮我建个项目' }],
    turns: [{ turnId: 'turn-1', state: 'active' }], questions: [question()], tools: [], workspaces: [],
  };
  const event = await waitForChannelReply({ conversation: async () => conversation }, identity, 'session-1', 'input-1');
  assert.equal(event.kind, 'question');
  assert.match(event.text, /要创建这个项目吗/);
  assert.match(event.text, /创建项目/);
  assert.match(event.text, /暂不创建/);
});
