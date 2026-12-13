import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { agentEventSchema, agentInputSchema, agentQuestionResponseSchema, modelFailureCodes, type AgentEvent, type AgentInput,
  type AgentToolResult, type AgentTurn } from '@xunjie/contracts/agent-runtime';
import { modelToolProgressSchema } from '@xunjie/contracts/model-connections';
import { agentSessionSchema, createAgentSessionSchema, startAgentSessionSchema, updateAgentSessionSchema,
  type AgentSession, type CreateAgentSession, type UpdateAgentSession } from '@xunjie/contracts/agent-sessions';
import { agentInputControlSchema, agentSessionSnapshotSchema, type AgentSessionPort,
  type AgentConversation, type AgentSessionSnapshot, type BrowserAgentSessionCall } from '@xunjie/contracts/agent-service';
import type { createPersonalHistoryPages } from './personal-history.js';
import { createAgentSessionService, createBrowserAgentSessionCall } from '@xunjie/agents/transport/session-service';
import { learningTargetSchema, type LearningTarget, type SpaceIdentity } from '@xunjie/contracts/spaces';
import type { SessionMaterials } from '@xunjie/agents/capabilities/documents/index';
import { personalMaterialSaveSchema, personalMaterialUpdateSchema, personalMaterialRemoveSchema, personalMaterialReadSchema } from '@xunjie/contracts/personal-materials';
import { pdfUploadSchema, pdfReadInputSchema, pdfFindInputSchema } from '@xunjie/contracts/pdf-materials';
import { sessionSkillSelectSchema, teachingSkillReferenceSchema, type SessionSkillsPort } from '@xunjie/contracts/agent-skills';
import type { createDesktopFiles } from '../desktop-files.js';

export interface SessionHttpPort {
  desktopFiles?: Pick<ReturnType<typeof createDesktopFiles>, 'original'> & {
    exposePersonal(identity: SpaceIdentity, scope: { kind: 'session'; sessionId: string }, id: string, version: number): Promise<string>;
    exposePdf(identity: SpaceIdentity, scope: { kind: 'session'; sessionId: string }, id: string): Promise<string>;
  };
  workspaceHistoryExit?(session: AgentSession): Promise<void>;
  recordProfileConversation?(session: AgentSession, conversation: AgentConversation): Promise<void>;
  recordDesktopConversation?(session: AgentSession, readFull: () => Promise<AgentConversation>): Promise<void>;
  sessions: {
    list(identity: SpaceIdentity): Promise<AgentSession[]>;
    create(identity: SpaceIdentity, input: CreateAgentSession): Promise<AgentSession>;
    read(identity: SpaceIdentity, sessionId: string): Promise<AgentSession>;
    update(identity: SpaceIdentity, input: UpdateAgentSession): Promise<AgentSession>;
    workspace(identity: SpaceIdentity, activityId: string, target: LearningTarget): Promise<AgentSession>;
  };
  authorizeTeacherCourse?(identity: SpaceIdentity, courseId: string): Promise<void>;
  /** The host authorizes and selects the saved service, not a browser-selected owner. */
  agent(identity: SpaceIdentity, sessionId: string): Promise<AgentSessionPort>;
  materials?(identity: SpaceIdentity, sessionId: string): Promise<SessionMaterials>;
  skillDescription?(identity: SpaceIdentity, sessionId: string, reference: { skillId: string; version: number }): Promise<string>;
  skills?(identity: SpaceIdentity, sessionId: string): Promise<SessionSkillsPort>;
}
/** Separate host-only read port; it is never part of the student agent-sessions route. */
export interface SessionInspectionPort {
  inspect(identity: SpaceIdentity, sessionId: string, target: { attemptId?: string; turnId?: string; stepId?: string }): Promise<unknown>;
}
const control = z.object({ requestId: z.uuid() }).strict();
const teacherScenarios: readonly string[] = ['teacher-assistant', 'teacher-home-assistant'];
const workspace = z.object({ activityId: z.uuid(), target: learningTargetSchema }).strict();
const record = z.record(z.string(), z.unknown());

function browserToolResult(result: AgentToolResult | null): AgentToolResult | null {
  if (!result) return null;
  if (result.kind === 'completed') return { kind: 'completed', outcome: result.outcome,
    summary: result.outcome === 'success' ? '已完成' : '未能完成' };
  if (result.kind === 'accepted') return { kind: 'accepted', taskId: result.taskId, summary: '已受理' };
  return { kind: result.kind, reason: '' };
}

/** Browser recovery sees progress and identity, never kernel assembly, source tracing or metering. */
function browserSessionSnapshot(value: unknown): AgentSessionSnapshot {
  const snapshot = agentSessionSnapshotSchema.parse(value);
  return agentSessionSnapshotSchema.parse({ ...snapshot, automaticWakeBlocked: null,
    turns: snapshot.turns.map(browserTurn),
    steps: snapshot.steps.map(step => ({ ...step, snapshot: {} })),
    attempts: snapshot.attempts.map(attempt => ({ ...attempt, requestRef: null, responseRef: null,
      usage: { state: 'unknown' as const }, reserved: { inputTokens: 0, outputTokens: 0 }, error: null })),
    toolCalls: snapshot.toolCalls.map(call => ({ ...call, nativeCallId: 'browser-hidden',
      input: {}, result: browserToolResult(call.result) })),
    notifications: snapshot.notifications.map(notification => ({ ...notification, summary: '', resultRef: null })) });
}
function browserTurn(turn: AgentTurn): AgentTurn {
  return { ...turn, ownerInstanceId: 'browser-hidden', reason: browserTurnReason(turn.reason) };
}
/** Keep only the status categories the student UI already renders. */
function browserTurnReason(reason: string) {
  if (modelFailureCodes.has(reason) || reason === 'tool-arguments-invalid' || reason === 'image-continuation-capacity' || reason === 'invalid') return reason;
  return ['budget-exhausted', 'budget_exhausted', 'step-budget-exhausted', 'tool-budget-exhausted',
    'input-budget-exhausted', 'output-budget-exhausted',
    'learning-fee-budget', 'learning-request-exceeds-budget',
    'context-capacity-exceeded', 'context-capacity-preflight', 'deadline-exceeded', 'cancelled',
    'model-unavailable', 'teacher-model-unavailable', 'model-segment-prepare-failed', 'image-source-unavailable', 'empty-visible-output'].includes(reason)
    ? reason : '';
}

/** Only events consumed by the formal UI projection survive. A cursor keeps pagination moving. */
function browserEvents(value: unknown): AgentEvent[] {
  const events = z.array(agentEventSchema).parse(value), projected: AgentEvent[] = [];
  for (const event of events) {
    if (event.kind === 'tool-prepared') {
      const body = z.object({ turnId: z.uuid(), stepId: z.uuid(), toolCallId: z.uuid(), callId: z.string() })
        .safeParse(event.body);
      if (body.success) projected.push({ ...event, body: body.data });
    } else if (event.kind === 'model-progress') {
      const body = z.object({ turnId: z.uuid(), stepId: z.uuid(), attemptId: z.uuid(),
        revision: z.number().int().positive(), tools: z.array(modelToolProgressSchema).max(8).optional() })
        .safeParse(event.body);
      if (body.success) projected.push({ ...event, body: body.data });
    }
  }
  const last = events.at(-1);
  if (last && projected.at(-1)?.seq !== last.seq) projected.push({ ...last, kind: 'browser-cursor', body: {} });
  return projected;
}

/** Authentication and deployment routing remain with the HTTP host. */
export async function routeAgentSessions(host: SessionHttpPort, identity: SpaceIdentity, route: string,
  method: string, body?: unknown, search = '', contractVersion: unknown = undefined, teacher = false,
  authorizeInput?: (input: AgentInput) => Promise<void>, personalHistory?: ReturnType<typeof createPersonalHistoryPages>): Promise<unknown> {
  if (contractVersion !== '3') throw new StorageError('incompatible');
  const parts = route.split('/');
  if (parts[0] !== 'agent-sessions') throw new StorageError('missing');
  if (parts.length === 1) {
    if (method === 'GET') {
      const params = new URLSearchParams(search);
      const requested = params.get('courseId');
      const courseId = requested === null ? null : z.uuid().parse(requested);
      // `home=1` asks for the teacher's own cross-course sessions; a course id asks for that course's sessions.
      const home = teacher && courseId === null && params.get('home') === '1';
      if (teacher && courseId === null && !home) throw new StorageError('invalid');
      if (courseId) await host.authorizeTeacherCourse?.(identity, courseId);
      const sessions = await host.sessions.list(identity);
      return { items: z.array(agentSessionSchema).parse(sessions.filter(session => courseId !== null
        ? session.scenario === 'teacher-assistant' && session.courseId === courseId
        : home ? session.scenario === 'teacher-home-assistant'
          : session.scenario !== 'teacher-assistant' && session.scenario !== 'teacher-home-assistant')) };
    }
    if (method === 'POST') {
      const input = createAgentSessionSchema.parse(body);
      if (teacher && !teacherScenarios.includes(input.scenario)) throw new StorageError('forbidden');
      if (!teacher && input.scenario === 'teacher-home-assistant') throw new StorageError('forbidden');
      return agentSessionSchema.parse(await host.sessions.create(identity, input));
    }
    throw new StorageError('missing');
  }
  if (parts.length === 2 && parts[1] === 'start' && method === 'POST') {
    const { create, input } = startAgentSessionSchema.parse(body);
    if (teacher && !teacherScenarios.includes(create.scenario)) throw new StorageError('forbidden');
    if (!teacher && create.scenario === 'teacher-home-assistant') throw new StorageError('forbidden');
    const selection = create.scenario === 'student-assistant' && Array.isArray(input.context.skills) && input.context.skills.length
      ? sessionSkillSelectSchema.parse({ requestId: input.requestId, skills: input.context.skills }) : null;
    const session = agentSessionSchema.parse(await host.sessions.create(identity, create));
    if (session.deleted || session.archived) throw new StorageError('conflict');
    await authorizeInput?.(input);
    if (selection) {
      if (!host.skills) throw new StorageError('unavailable');
      await (await host.skills(identity, session.sessionId)).selectSession(identity, session.sessionId, selection);
    }
    const call = createBrowserAgentSessionCall(identity, session.sessionId, 'submit', { input });
    return { session, receipt: await callBrowserAgentSession(host, identity, session.sessionId, call) };
  }
  if (parts.length === 2 && parts[1] === 'update' && method === 'POST')
    return agentSessionSchema.parse(await host.sessions.update(identity, updateAgentSessionSchema.parse(body)));
  if (parts.length === 2 && parts[1] === 'workspace' && method === 'POST') {
    const input = workspace.parse(body);
    return agentSessionSchema.parse(await host.sessions.workspace(identity, input.activityId, input.target));
  }
  const sessionId = z.uuid().parse(parts[1]);
  if (teacher && !teacherScenarios.includes((await host.sessions.read(identity, sessionId)).scenario))
    throw new StorageError('forbidden');
  if (parts.length === 2 && method === 'GET') return agentSessionSchema.parse(await host.sessions.read(identity, sessionId));
  if (parts.length === 3 && parts[2] === 'leave' && method === 'POST') {
    z.object({}).strict().parse(body);
    const session = await host.sessions.read(identity, sessionId);
    if (teacher || session.scenario !== 'workspace-assistant' || session.deleted) throw new StorageError('forbidden');
    await host.workspaceHistoryExit?.(session);
    return {};
  }
  if (parts[2] === 'skills') {
    if (!host.skills) throw new StorageError('unavailable');
    const session = await host.sessions.read(identity, sessionId);
    if (session.deleted || session.scenario === 'teacher-assistant' && (method !== 'GET' || parts.length !== 3))
      throw new StorageError('missing');
    if (session.archived && method !== 'GET') throw new StorageError('conflict');
    const skills = await host.skills(identity, sessionId);
    if (parts.length === 4 && parts[3] === 'description' && method === 'POST' && host.skillDescription)
      return { text: await host.skillDescription(identity, sessionId, teachingSkillReferenceSchema.parse(body)) };
    if (parts.length === 3 && method === 'GET') return skills.resolveSession(identity, sessionId);
    if (parts.length === 4 && parts[3] === 'select' && method === 'POST')
      return skills.selectSession(identity, sessionId, sessionSkillSelectSchema.parse(body));
    throw new StorageError('missing');
  }
  if (parts[2] === 'materials' || parts[2] === 'pdf') {
    if (!host.materials) throw new StorageError('unavailable');
    const session = await host.sessions.read(identity, sessionId);
    if (session.deleted || (teacher ? !teacherScenarios.includes(session.scenario) : session.scenario !== 'student-assistant'))
      throw new StorageError('missing');
    if (method !== 'GET' && session.archived) throw new StorageError('conflict');
    const owner = await host.materials(identity, sessionId);
    const route = parts.slice(2), scope = { kind: 'session' as const, sessionId };
    const result = await routeSessionMaterials(owner, identity, sessionId, route, method, body);
    if (host.desktopFiles && (route.length === 1 || route[0] === 'materials' && route.length === 2 && method === 'POST')
      && (identity.kind === 'personal' || method === 'POST')) {
      if (route[0] === 'materials') {
        const materials = result as Awaited<ReturnType<typeof owner.personal.list>> | Awaited<ReturnType<typeof owner.personal.receive>>;
        for (const material of Array.isArray(materials) ? materials : [materials]) {
          await host.desktopFiles.exposePersonal(identity, scope, material.materialId, material.currentVersion).then(path =>
            host.desktopFiles!.original(identity, '资料库', material.materialId + '/' + material.currentVersion, material.name, path, sessionId)).catch(() => {});
        }
      } else {
        const documents = result as Awaited<ReturnType<typeof owner.pdf.list>> | Awaited<ReturnType<typeof owner.pdf.upload>>;
        for (const document of Array.isArray(documents) ? documents : [documents]) {
          if (document.courseSource) continue;
          await host.desktopFiles.exposePdf(identity, scope, document.documentId).then(path =>
            host.desktopFiles!.original(identity, '资料库', document.documentId, document.name, path, sessionId)).catch(() => {});
        }
      }
    }
    return result;
  }
  let call: BrowserAgentSessionCall | undefined;
  const make = createBrowserAgentSessionCall;
  if (parts.length === 3 && method === 'GET') {
    const after = z.coerce.number().int().nonnegative().parse(new URLSearchParams(search).get('after') ?? 0);
    if (parts[2] === 'conversation') call = make(identity, sessionId, 'conversation', { after });
    else if (parts[2] === 'events') call = make(identity, sessionId, 'events', { after });
  } else if (parts.length === 3 && parts[2] === 'inputs' && method === 'POST') {
    const input = agentInputSchema.parse(body);
    call = make(identity, sessionId, 'submit', { input });
    if (input.sessionId === sessionId) await authorizeInput?.(input);
  } else if (parts.length === 4 && method === 'GET') {
    const id = z.uuid().parse(parts[3]);
    if (parts[2] === 'runs') call = make(identity, sessionId, 'turn', { turnId: id });
    else if (parts[2] === 'snapshots') call = make(identity, sessionId, 'sessionSnapshot', {});
    else if (parts[2] === 'requests') call = make(identity, sessionId, 'request', { requestId: id });
  } else if (parts.length === 5 && method === 'POST') {
    const id = z.uuid().parse(parts[3]);
    if (parts[2] === 'runs' && ['stop', 'continue'].includes(parts[4]!)) {
      const input = control.parse(body);
      call = parts[4] === 'stop' ? make(identity, sessionId, 'stop', { turnId: id, requestId: input.requestId })
        : make(identity, sessionId, 'continueSession', {
          requestId: input.requestId, ...(id !== sessionId ? { expectedTurnId: id } : {}),
        });
    } else if (parts[2] === 'waits' && parts[4] === 'responses') {
      const input = record.parse(body);
      const questionId = z.uuid().parse(input.questionId ?? input.waitId ?? id);
      if (questionId !== id) throw new StorageError('invalid');
      call = make(identity, sessionId, 'answerQuestion', { response: agentQuestionResponseSchema.parse({ ...input, questionId }) });
    } else if (parts[2] === 'inputs' && parts[4] === 'control') {
      call = make(identity, sessionId, 'inputControl', { inputId: id, control: agentInputControlSchema.parse(body) });
    }
  }
  if (!call) throw new StorageError('missing');
  const read = async (operation: BrowserAgentSessionCall) => {
    const result = await callBrowserAgentSession(host, identity, sessionId, operation);
    if (!teacher && operation.operation === 'conversation' && host.recordProfileConversation) {
      await host.recordProfileConversation(await host.sessions.read(identity, sessionId), result as AgentConversation).catch(() => {});
    }
    if (operation.operation === 'conversation' && host.recordDesktopConversation && identity.kind === 'school') {
      const conversation = result as AgentConversation;
      if (!operation.args.after || conversation.reset || conversation.retractedMessageIds?.length
        || conversation.messages.some(message => message.state === 'settled')) {
        await host.recordDesktopConversation(await host.sessions.read(identity, sessionId), async () => {
          if (!operation.args.after) return conversation;
          return await callBrowserAgentSession(host, identity, sessionId, make(identity, sessionId, 'conversation', { after: 0 })) as AgentConversation;
        }).catch(() => {});
      }
    }
    return result;
  };
  if (call.operation === 'conversation' && personalHistory && (await host.sessions.read(identity, sessionId)).scenario === 'student-assistant') {
    return personalHistory(identity, sessionId, new URLSearchParams(search),
      async after => await read(make(identity, sessionId, 'conversation', { after })) as AgentConversation,
      async after => (await read(make(identity, sessionId, 'events', { after })) as AgentEvent[]).length > 0);
  }
  const result = await read(call);
  if (parts[2] === 'snapshots') return browserSessionSnapshot(result);
  if (parts[2] === 'events') return browserEvents(result);
  if (call.operation === 'turn' || call.operation === 'stop' || call.operation === 'continueSession')
    return browserTurn(result as AgentTurn);
  return result;
}

async function callBrowserAgentSession(host: SessionHttpPort, identity: SpaceIdentity, sessionId: string, call: BrowserAgentSessionCall) {
  const agent = await host.agent(identity, sessionId);
  const service = createAgentSessionService(agent, { audience: 'browser', async authorize(_identity, _sessionId, operation) {
    const current = await host.sessions.read(identity, sessionId);
    if (current.deleted) throw new StorageError('missing');
    if (current.archived && ['submit', 'answerQuestion', 'continueSession', 'inputControl'].includes(operation)) throw new StorageError('conflict');
  } });
  return service(call);
}

/** Authenticated host-only technical inspection. The student agent-sessions routes never call this. */
export async function routeAgentInspection(host: SessionInspectionPort, identity: SpaceIdentity, route: string,
  method: string, search = '', contractVersion: unknown = undefined): Promise<unknown> {
  if (contractVersion !== '3') throw new StorageError('incompatible');
  if (method !== 'GET') throw new StorageError('missing');
  const match = /^agent-inspections\/([0-9a-f-]{36})$/.exec(route);
  if (!match) throw new StorageError('missing');
  const query = new URLSearchParams(search), target: { attemptId?: string; turnId?: string; stepId?: string } = {};
  for (const key of ['attemptId', 'turnId', 'stepId'] as const) {
    const value = query.get(key);
    if (value !== null) target[key] = z.uuid().parse(value);
  }
  return host.inspect(identity, match[1]!, target);
}

/** Scope is fixed by the authenticated directory; request bodies cannot choose another owner. */
async function routeSessionMaterials(owner: SessionMaterials, identity: SpaceIdentity, sessionId: string,
  parts: string[], method: string, body: unknown) {
  const scope = { kind: 'session' as const, sessionId };
  if (parts[0] === 'materials') {
    if (parts.length === 1 && method === 'GET') return owner.personal.list(identity, scope);
    if (parts.length === 1 && method === 'POST') return owner.personal.receive(identity, scope, personalMaterialSaveSchema.parse(body));
    if (parts.length === 3 && parts[1] === 'requests' && method === 'GET') return owner.personal.receipt(identity, scope, z.uuid().parse(parts[2]));
    const id = z.uuid().parse(parts[1]);
    if (parts.length === 2 && method === 'POST') return owner.personal.update(identity, scope, id, personalMaterialUpdateSchema.parse(body));
    if (parts.length === 3 && parts[2] === 'remove' && method === 'POST') return owner.personal.remove(identity, scope, id, personalMaterialRemoveSchema.parse(body));
    if (parts.length === 4 && parts[2] === 'versions' && method === 'GET')
      return owner.personal.versionContent(identity, scope, id, z.coerce.number().int().positive().parse(parts[3]));
    if (parts.length === 5 && parts[2] === 'versions' && parts[4] === 'original' && method === 'GET' && owner.personal.originalBytes) {
      const original = await owner.personal.originalBytes(identity, scope, id, z.coerce.number().int().positive().parse(parts[3]));
      if (original.material.removedAt) throw new StorageError('missing');
      return { version: original.version, dataBase64: Buffer.from(original.bytes).toString('base64') };
    }
    if (parts.length === 5 && parts[2] === 'versions' && parts[4] === 'read' && method === 'POST')
      return owner.personal.readRange(identity, scope, id, z.coerce.number().int().positive().parse(parts[3]), personalMaterialReadSchema.parse(body));
  } else {
    if (parts.length === 1 && method === 'GET') return owner.pdf.list(identity, scope);
    if (parts.length === 1 && method === 'POST') return owner.pdf.upload(identity, scope, pdfUploadSchema.parse(body));
    if (parts.length === 2 && method === 'POST') {
      if (parts[1] === 'read') return owner.pdf.read(identity, scope, pdfReadInputSchema.parse(body));
      if (parts[1] === 'find') return owner.pdf.find(identity, scope, pdfFindInputSchema.parse(body));
    }
    if (parts.length === 3 && method === 'GET') {
      const id = z.uuid().parse(parts[2]);
      if (parts[1] === 'reads') return owner.pdf.reading(identity, scope, id);
      if (parts[1] === 'documents') return owner.pdf.document(identity, scope, id);
      if (parts[1] === 'originals') {
        const original = await owner.pdf.original(identity, scope, id);
        return { document: original.document, dataBase64: Buffer.from(original.bytes).toString('base64') };
      }
    }
  }
  throw new StorageError('missing');
}
