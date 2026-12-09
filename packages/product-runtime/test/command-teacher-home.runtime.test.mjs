import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFileBackend, openStorage, provisionStorage } from '@xunjie/storage';
import { agentRuntimeMigrations } from '@xunjie/agent-runtime';
import { createAgentSessions, agentSessionMigration } from '@xunjie/learning-space/learning-data/agent-sessions';
import { learningMigrations } from '@xunjie/learning-space';
import { createTeacherHomeAssistant } from '@xunjie/agents/teacher-home-assistant/index';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';
import { commandHostSupportsTool } from '../dist/command-host.js';
import { createProductAgent } from '../dist/product-agent.js';

const connection = { routeId: randomUUID(), version: 1, maxOutputTokens: 4096, contextWindow: 1_000_000,
  protocol: 'openai-chat', parameterMode: 'plain', capabilities: {}, enabled: true, hasCredential: true, adapterState: 'ready' };

test('教师主页会话向模型提供同一套命令沙箱', { timeout: 60_000 }, async t => {
  const pg = await nativeFixture(), storages = [];
  const commandRoot = await mkdtemp(join(tmpdir(), 'xj-teacher-home-command-'));
  let host;
  t.after(async () => {
    await host?.close();
    for (const storage of storages.reverse()) await storage.close();
    await pg.close();
    await rm(commandRoot, { recursive: true, force: true });
  });
  const environmentId = randomUUID();
  async function open(id, migrations) {
    const binding = await provisionStorage({ admin: pg.admin, owner: { environmentId, serviceId: randomUUID() },
      password: randomUUID(), migrations });
    const storage = await openStorage({ binding, migrations, backend: createFileBackend({ id, root: join(pg.root, id) }) });
    storages.push(storage);
    return storage;
  }
  const data = await open('teacher-home-data', [...learningMigrations.filter(migration => migration.version < 31), agentSessionMigration]);
  const agent = await open('teacher-home-agent', agentRuntimeMigrations);
  const teacher = { environmentId, spaceId: randomUUID(), principalId: randomUUID(), kind: 'school', name: '教师' };
  const owner = { version: 1, connectionId: agent.owner.serviceId, installationId: randomUUID(), target: {
    ...agent.owner, unit: 'teaching-agent', protocolVersion: 1, endpoint: 'http://127.0.0.1:3444', capabilities: ['agent.sessions.v3'] } };
  const directory = createAgentSessions(data, { authorize: async () => {},
    openActivity: async () => { throw new Error('teacher home must not open a workspace'); },
    resolveOwner: async () => owner });
  const offered = [];
  const segment = (segmentId, sequence) => ({ sessionId: undefined, segmentId, formatVersion: 1, sequence,
    connection, prefixDigest: '0'.repeat(64), resultRef: null, pending: false, closed: false, pendingTools: [] });
  const segments = new Map(), attempts = new Map();
  const gateway = {
    selection: {
      read: async () => ({ selected: true, version: 1 }),
      snapshot: async () => ({ choice: { connection }, source: { kind: 'personal', ownerScope: 's', feeSource: 'f' } }),
      pin: async () => ({ choice: { connection }, source: { kind: 'personal', ownerScope: 's', feeSource: 'f' } }),
      pinSource: async () => ({}), pinned: async () => ({}), resolveChoice: async () => ({}),
    },
    segments: {
      create: async (_identity, input) => {
        offered.push(...(input.prefix?.tools ?? []).map(tool => tool.name));
        const value = segment(input.segmentId, 0);
        segments.set(input.segmentId, value);
        return value;
      },
      read: async (_identity, segmentId) => segments.get(segmentId),
      settle: async (_identity, segmentId, input) => {
        const value = segments.get(segmentId);
        value.sequence = input.expectedSequence + 1;
        value.pendingTools = [];
        return value;
      },
      close: async (_identity, segmentId) => {
        const value = segments.get(segmentId);
        value.closed = true;
        return { ...value, boundary: { owner: { environmentId: 'e', serviceId: 's' }, segmentId, sequence: value.sequence,
          routeId: connection.routeId, resultRef: null } };
      },
    },
    checks: {
      receive: async (_identity, input) => {
        const attempt = { attemptId: input.attemptId, state: 'accepted', physicalRequestEnded: false, dispatched: false,
          cancelRequested: false, text: '', usage: { state: 'unknown' }, requestRef: randomUUID(), resultRef: null, reason: '',
          upstreamStopped: 'unknown', createdAt: new Date().toISOString(), purpose: 'learning', connection, limits: input.limits };
        attempts.set(input.attemptId, attempt);
        return attempt;
      },
      dispatch: async (_identity, attemptId) => {
        const attempt = attempts.get(attemptId);
        Object.assign(attempt, { state: 'completed', physicalRequestEnded: true, dispatched: true, text: '回答', toolIntents: [],
          usage: { state: 'final', inputTokens: 10, outputTokens: 5 }, resultRef: randomUUID(),
          segment: { segmentId: [...segments.keys()][0], sequence: 0 } });
        return attempt;
      },
      read: async (_identity, attemptId) => attempts.get(attemptId),
      readRecorded: async (_identity, attemptId) => attempts.get(attemptId),
      progress: async () => null, summary: async () => null, requestPayload: async () => ({}),
      cancel: async (_identity, attemptId) => attempts.get(attemptId),
    },
    results: { retain: async () => null },
    images: { upload: async () => ({}), read: async () => ({}) },
  };
  const port = { courses: async () => [] };
  host = createProductAgent({ storage: agent, directory, models: gateway, authorize: async () => {}, commandRoot,
    scene: async () => { throw new Error('teacher home must not assemble student tools'); },
    teacherScene: () => createTeacherHomeAssistant({ port }) });
  const session = await host.sessions.create(teacher, { requestId: randomUUID(), sessionId: randomUUID(), scenario: 'teacher-home-assistant' });
  await host.sessions.submit(teacher, { requestId: randomUUID(), sessionId: session.sessionId, text: '帮我算一下这门课还剩几次作业。' });
  await host.drain();
  const { rows: turnRows } = await agent.read('SELECT state, reason FROM agent_turns');
  assert.deepEqual(turnRows, [{ state: 'completed', reason: '' }]);
  assert.ok(offered.includes('teacher_courses'));
  assert.ok(offered.includes('inbox'));
  assert.equal(offered.includes('run_command'), commandHostSupportsTool());
});
