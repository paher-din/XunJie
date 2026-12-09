import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChannelRouter, matchQuestionOption, questionPrompt, waitForChannelReply } from '@xunjie/product-runtime/assistant-channels';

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
    subjects: async () => ({ active: [{ identity, scenario: 'student-assistant' }], unchecked: [] }),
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

test('a teacher send confirmation matches the option text without the student schema', () => {
  const teacher = question({
    presentation: {
      questionId: 'question-1', sourceInputId: 'input-1',
      question: '确认给以下 2 人发送这条消息？',
      options: [{ id: 'confirm', label: '确认发送' }, { id: 'cancel', label: '取消发送' }],
      allowText: true, skippable: true, purpose: 'confirm_teacher_send',
    },
  });
  assert.equal(matchQuestionOption([teacher], '确认发送')?.optionId, 'confirm');
  assert.equal(matchQuestionOption([teacher], '好的'), null);
  assert.match(questionPrompt(teacher), /确认给以下 2 人发送这条消息/);
  assert.match(questionPrompt(teacher), /确认发送/);
  assert.match(questionPrompt(teacher), /取消发送/);
});

test('a message on the teacher binding is submitted as the teacher home assistant', async () => {
  const student = { environmentId: 'env', spaceId: 'space', principalId: 'student', kind: 'personal' };
  const teacher = { environmentId: 'school-env', spaceId: 'school', principalId: 'teacher', kind: 'school' };
  const binding = {
    bindingId: 'binding-teacher', identity: teacher, kind: 'wechat', state: 'connected', sessionId: 'old-session',
    accountKey: 'account', accountName: '微信', credentials: { kind: 'wechat' }, notice: null,
  };
  const conversation = { sessionId: 'session-new', lastSeq: 0, messages: [], inputs: [], turns: [], questions: [], tools: [], workspaces: [] };
  const created = [];
  const submitted = [];
  let teacherAllowed = true;
  const router = createChannelRouter({
    channels: {
      readById: async (identity, bindingId) => identity.principalId === teacher.principalId && bindingId === binding.bindingId ? binding : null,
      list: async identity => identity.principalId === teacher.principalId ? [binding] : [],
      replaceSession: async () => {},
      failOutbox: async () => {},
    },
    sessions: {
      read: async () => null,
      create: async (identity, input) => {
        created.push({ identity, input });
        return { sessionId: input.sessionId, deleted: false, archived: false };
      },
    },
    agent: async () => ({
      conversation: async () => conversation,
      answerQuestion: async () => { throw new Error('unused'); },
      submit: async (identity, input) => {
        submitted.push({ identity, input });
        conversation.inputs.push({ inputId: 'input-1', turnId: 'turn-1', state: 'adopted', text: input.text });
        conversation.messages.push({ inputId: 'input-1', turnId: 'turn-1', role: 'user', state: 'settled', text: input.text });
        conversation.messages.push({ inputId: 'input-1', turnId: 'turn-1', role: 'assistant', state: 'settled', text: '已收到' });
        conversation.turns.push({ turnId: 'turn-1', state: 'completed' });
        return { inputId: 'input-1', turnId: 'turn-1' };
      },
    }),
    images: { upload: async () => { throw new Error('unused'); } },
    subjects: async () => ({ active: [
      { identity: student, scenario: 'student-assistant' },
      { identity: teacher, scenario: 'teacher-home-assistant' },
    ], unchecked: [] }),
    authorize: async identity => {
      if (identity.principalId === teacher.principalId && !teacherAllowed) throw new Error('logged out');
    },
    log: () => {},
    createAdapter: async () => ({ send: async () => {}, stop: async () => {} }),
  });
  const inbound = text => router.receive(binding.bindingId, { peerId: 'peer', peerName: null, text, image: null,
    externalMessageId: text, contextToken: null, at: new Date().toISOString() });

  await inbound('请发这条消息');
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].identity.principalId, teacher.principalId);
  assert.equal(submitted[0].identity.kind, 'school');
  assert.equal(created.length, 1);
  assert.equal(created[0].identity.principalId, teacher.principalId);
  assert.equal(created[0].input.scenario, 'teacher-home-assistant');
  assert.equal(created[0].input.courseId, undefined);

  teacherAllowed = false;
  await inbound('再发一条');
  assert.equal(submitted.length, 1);
});

test('a teacher whose permission cannot be checked keeps the adapter already running', async () => {
  const student = { environmentId: 'env', spaceId: 'space', principalId: 'student', kind: 'personal' };
  const teacher = { environmentId: 'school-env', spaceId: 'school', principalId: 'teacher', kind: 'school' };
  const binding = {
    bindingId: 'binding-teacher', identity: teacher, kind: 'wechat', state: 'connected', sessionId: 'session-1',
    accountKey: 'account', accountName: '微信', credentials: { kind: 'wechat' }, notice: null,
  };
  let phase = 'active';
  const stopped = [];
  const router = createChannelRouter({
    channels: {
      list: async identity => identity.principalId === teacher.principalId ? [binding] : [],
      readById: async (identity, bindingId) => identity.principalId === teacher.principalId && bindingId === binding.bindingId ? binding : null,
    },
    sessions: { read: async () => { throw new Error('unused'); }, create: async () => { throw new Error('unused'); } },
    agent: async () => { throw new Error('unused'); },
    images: { upload: async () => { throw new Error('unused'); } },
    subjects: async () => phase === 'active'
      ? { active: [{ identity: teacher, scenario: 'teacher-home-assistant' }], unchecked: [] }
      : phase === 'unchecked'
        ? { active: [{ identity: student, scenario: 'student-assistant' }], unchecked: [teacher] }
        : { active: [{ identity: student, scenario: 'student-assistant' }], unchecked: [] },
    authorize: async () => {},
    log: () => {},
    createAdapter: async () => ({ send: async () => {}, stop: async () => { stopped.push('stop'); } }),
  });
  await router.sync();
  phase = 'unchecked';
  await router.sync();
  assert.equal(stopped.length, 0);
  phase = 'gone';
  await router.sync();
  assert.equal(stopped.length, 1);
});
