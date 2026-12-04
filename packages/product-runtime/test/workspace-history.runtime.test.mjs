import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createFileBackend, openStorage, provisionStorage } from '@xunjie/storage';
import { learningMigrations, createWorkspaceHistoryIndex } from '@xunjie/learning-space/learning-data';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';
import { createWorkspaceHistory } from '../dist/workspace-history.js';
import { workspaceHistoryModel } from '../dist/workspace-history-model.js';
import { routeAgentSessions } from '../dist/learning-http/sessions-http.js';

async function until(check) {
  const end = Date.now() + 15000;
  do { if (await check()) return; await delay(25); } while (Date.now() < end);
  assert.fail('Index did not settle');
}
const signal = new AbortController().signal;
const query = { query: 'query', limit: 3 };

test('an existing workspace index and its pending exit survive the school inbox migration', async t => {
  const pg = await nativeFixture();
  t.after(() => pg.close());
  const owner = { environmentId: randomUUID(), serviceId: randomUUID() };
  const options = { admin: pg.admin, owner, password: randomUUID() };
  const backend = createFileBackend({ id: 'history', root: join(pg.root, 'objects') });
  const history = learningMigrations.find(migration => migration.name === 'workspace-conversation-embeddings');
  const previous = [...learningMigrations.slice(0, 40), { version: 41, name: history.name, sql: history.sql }];
  const binding = await provisionStorage({ ...options, migrations: previous });
  const old = await openStorage({ binding, migrations: previous, backend });
  const scope = randomUUID(), model = 'local-4b';
  try {
    const index = createWorkspaceHistoryIndex(old);
    await index.replace(scope, model, 12, [], new Map());
    await index.leave(scope);
    await old.participant().closeWrites();
    await old.participant().closeDispatch();
  } finally { await old.close(); }
  const upgraded = await provisionStorage({ ...options, migrations: learningMigrations });
  const current = await openStorage({ binding: upgraded, migrations: learningMigrations, backend });
  try {
    const index = createWorkspaceHistoryIndex(current);
    assert.equal((await index.heads([scope], model)).get(scope), 12);
    assert.ok((await index.pending(model)).has(scope));
  } finally { await current.close(); }
});

test('workspace exits are durable, incremental and isolated across edits, retries and access changes', async t => {
  const pg = await nativeFixture();
  t.after(() => pg.close());
  const owner = { environmentId: randomUUID(), serviceId: randomUUID() };
  const binding = await provisionStorage({ admin: pg.admin, owner, password: randomUUID(), migrations: learningMigrations });
  const storage = await openStorage({ binding, migrations: learningMigrations, backend: createFileBackend({ id: 'history', root: join(pg.root, 'objects') }) });
  const index = createWorkspaceHistoryIndex(storage);
  const personal = { kind: 'personal', name: '学生', environmentId: owner.environmentId, spaceId: randomUUID(), principalId: randomUUID() };
  function workspace(name, identity) {
    const sessionId = randomUUID(), activityId = randomUUID();
    const workspace = { scope: randomUUID(), sessionId, sourceId: name, identity };
    const { name: _display, ...subject } = identity;
    const snapshot = { title: name, activityId,
      reference: { kind: 'conversation', objectId: sessionId, identity: subject, sourceId: name, owner: { ...owner, version: 1 }, version: 'v1' },
      conversation: { lastSeq: 1, sessionId, messages: [], turns: [], thinking: [{ text: 'private-thinking' }] } };
    return { workspace, snapshot };
  }
  const first = workspace('personal', personal), second = workspace('school', { ...personal, kind: 'school', principalId: randomUUID() });
  const records = [first, second], included = new Set(records);
  const posted = [], timestamp = new Date().toISOString();
  function message(text, role = 'user', state = 'settled') {
    return { messageId: randomUUID(), createdAt: timestamp, text, role, state };
  }
  first.snapshot.conversation.messages.push(message('original'), message('shared'), message('partial text', 'assistant', 'streaming'));
  second.snapshot.conversation.messages.push(message('other topic'));
  let configured = false, unavailable = false;
  const model = { key: 'model-one', async embed(text) {
    if (unavailable) throw new Error('offline');
    posted.push(text);
    const vector = Array(1024).fill(0);
    vector[text === 'other topic' ? 1 : 0] = 1;
    return vector;
  } };
  const host = { async model() { return configured ? model : null; },
    async catalog() { return { sessions: [...included].map(record => record.workspace), partial: false }; },
    async read(workspace) { return structuredClone([...included].find(record => record.workspace.scope === workspace.scope)?.snapshot ?? null); } };
  let history = createWorkspaceHistory(index, host);
  t.after(async () => { await history.pause(); await storage.close(); });
  const complete = async () => until(async () => (await index.pending(model.key)).size === 0);
  await history.leave(first.workspace.scope);
  assert.equal((await history.search(query, signal)).status, 'model-not-configured');
  assert.deepEqual(posted, []);
  await history.pause();

  // Reopen the service after the exit and enable a model. Backfill the other workspace too.
  configured = true;
  history = createWorkspaceHistory(index, host);
  history.poll();
  await complete();
  assert.deepEqual(posted, ['original', 'shared', 'other topic']);
  await Promise.all([history.leave(first.workspace.scope), history.leave(first.workspace.scope)]);
  await complete();
  assert.deepEqual(posted, ['original', 'shared', 'other topic']);
  let result = await history.search(query, signal);
  assert.deepEqual(result.items.map(item => item.excerpt).sort(), ['original', 'shared']);
  assert.equal(result.items[0].activityId, first.snapshot.activityId);

  // A changed or deleted bubble cannot leak while replacement embeddings are still missing.
  first.snapshot.conversation.messages.splice(0, 1, message('corrected'));
  first.snapshot.conversation.lastSeq++;
  result = await history.search(query, signal);
  assert.deepEqual(result.items.map(item => item.excerpt), ['shared']);
  await complete();
  assert.deepEqual(posted.filter(text => text !== 'query'), ['original', 'shared', 'other topic', 'corrected']);
  included.delete(first);
  assert.deepEqual((await history.search(query, signal)).items, []);
  included.add(first);
  first.snapshot.conversation.messages.push(message('new answer', 'assistant'));
  first.snapshot.conversation.lastSeq++;
  unavailable = true;
  await history.leave(first.workspace.scope);
  await until(async () => (await index.pending()).size === 1);
  assert.equal((await history.search(query, signal)).status, 'model-unavailable');
  await history.pause();
  unavailable = false;
  history = createWorkspaceHistory(index, host);
  history.poll();
  await complete();
  result = await history.search(query, signal);
  assert.deepEqual(result.items.map(item => item.excerpt).sort(), ['corrected', 'new answer', 'shared']);
  assert.equal(posted.filter(text => text === 'shared').length, 1);
  assert.equal(posted.includes('partial text') || posted.includes('private-thinking'), false);

  // Changing embedding models invalidates every vector, including historical backfill.
  model.key = 'model-two';
  assert.equal((await history.search(query, signal)).status, 'indexing');
  await complete();
  assert.equal((await index.heads(records.map(item => item.workspace.scope), model.key)).size, 2);
  assert.equal(posted.filter(text => text === 'shared').length, 2);

  // A reply finishing after its panel closes belongs to the same durable exit.
  const chat = second.snapshot.conversation;
  chat.turns = [{ state: 'active' }];
  chat.messages.push(message('unfinished', 'assistant', 'streaming'));
  chat.lastSeq++;
  await history.leave(second.workspace.scope);
  await until(async () => (await index.heads([second.workspace.scope], model.key)).get(second.workspace.scope) === chat.lastSeq);
  chat.turns[0].state = 'completed';
  chat.messages[1] = message('finished reply', 'assistant');
  chat.lastSeq++;
  await until(async () => { history.poll(); return !(await index.pending(model.key)).size; });
  assert.equal(posted.filter(text => text === 'finished reply').length, 1);
  assert.ok(!posted.includes('unfinished'));

  first.snapshot.conversation.messages = [message('same words'), message('same words', 'assistant')];
  first.snapshot.conversation.lastSeq++;
  await history.leave(first.workspace.scope);
  await complete();
  const copies = (await history.search({ ...query, limit: 6 }, signal)).items.filter(hit => hit.excerpt === 'same words');
  assert.deepEqual(copies.map(hit => hit.messageId), first.snapshot.conversation.messages.map(message => message.messageId));
  assert.deepEqual(copies.map(hit => hit.role), ['user', 'assistant']);
  assert.equal(posted.filter(text => text === 'same words').length, 1);
});

test('only an enabled local embedding connection can receive historical text', async () => {
  const valid = { baseUrl: 'http://127.0.0.1:31415/v1/xunjie', modelId: 'wepocketmodel-4b', enabled: true,
    connectionId: randomUUID(), version: 1, protocol: 'chat-completions' };
  for (const change of [{ enabled: false }, { modelEnabled: false }, { providerEnabled: false }, { modelId: 'chat-service' },
    { baseUrl: 'https://example.org/v1/xunjie' }, { baseUrl: 'http://127.0.0.1:31415/other' }]) {
    assert.equal(await workspaceHistoryModel({ list: async () => [{ ...valid, ...change }] }, {}), null);
  }
});

test('home, teacher and deleted sessions cannot enqueue workspace indexing', async () => {
  const id = randomUUID(), actor = { kind: 'personal' };
  for (const session of [{ scenario: 'student-assistant' }, { scenario: 'teacher-assistant' },
    { scenario: 'workspace-assistant', deleted: true }]) {
    const host = { sessions: { read: async () => session }, workspaceHistoryExit: () => assert.fail('should not enqueue') };
    await assert.rejects(routeAgentSessions(host, actor, 'agent-sessions/' + id + '/leave', 'POST', {}, '', '3'), { code: 'forbidden' });
  }
});
