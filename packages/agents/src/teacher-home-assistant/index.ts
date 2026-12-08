import { modelMessageImagesSchema } from '@xunjie/contracts/model-connections';
import { chinaDateString, chinaTimeString } from '@xunjie/contracts/scheduled-tasks';
import type { AgentScenario, AgentTool, ContextMaterial, Facts, ScenarioInput } from '@xunjie/agent-runtime';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { CompactionOptions } from '../capabilities/context-compaction/conversation.js';
import { createConversationCompaction } from '../capabilities/context-compaction/conversation.js';
import { createInboxTool, type InboxPort } from '../student-assistant/tools/inbox-tool.js';
import { ruleVersions, TEACHER_HOME_RULES_VERSION, teacherHomeSystem } from '../rules.js';
import { createTeacherCoursesTool } from './courses-tool.js';
import { authorizeTeacherHomeHistory } from './history.js';
import type { TeacherHomePort } from './ports.js';
import { createTeacherInboxBroadcast } from './send-tool.js';

export interface TeacherHomeAssistantOptions {
  /** The host owns every read and write; the scene only decides when to ask for them. */
  port: TeacherHomePort;
  compaction?: CompactionOptions | false;
}

/** The teacher side of the one school inbox, bound to this Step's authenticated identity. */
function inboxPort(port: TeacherHomePort, identity: SpaceIdentity): InboxPort {
  return {
    read: () => port.inbox(identity),
    markNoticesRead: noticeIds => port.markNoticesRead(identity, noticeIds),
    openThread: threadId => port.openThread(identity, threadId),
    contacts: async () => [...await port.contacts(identity)],
    send: input => port.send(identity, input),
  };
}

/**
 * The teacher home scene: one conversation bound to the signed-in teacher, not to a course.
 * It shares the kernel Turn/Step loop, compaction and question store with the other scenes.
 */
export function createTeacherHomeAssistant(options: TeacherHomeAssistantOptions): AgentScenario {
  const { port } = options;
  const compaction = options.compaction === false ? undefined : createConversationCompaction(options.compaction ?? {});
  return {
    id: 'teacher-home-assistant', version: TEACHER_HOME_RULES_VERSION,
    async messageImages(input) {
      const images = modelMessageImagesSchema.parse(input.originInput?.context.messageImages ?? []);
      return images.length ? { scope: { kind: 'session', sessionId: input.sessionId }, images } : undefined;
    },
    async context(): Promise<{ system: string; facts: Facts; sources: Facts[]; materials: ContextMaterial[];
      ruleVersions: ReturnType<typeof ruleVersions> }> {
      const now = new Date();
      return {
        system: teacherHomeSystem,
        facts: { currentChinaTime: { date: chinaDateString(now), time: chinaTimeString(now), timeZone: 'Asia/Shanghai' } },
        sources: [], materials: [], ruleVersions: ruleVersions(undefined, 'teacher-home-assistant'),
      };
    },
    async tools(input: ScenarioInput): Promise<readonly AgentTool[]> {
      const inbox = createInboxTool(async () => inboxPort(port, input.identity), 'teacher',
        createTeacherInboxBroadcast(() => port, input.originInput?.text ?? ''));
      return [createTeacherCoursesTool(() => port), inbox];
    },
    async authorizeHistory(input, history) { return authorizeTeacherHomeHistory(input, history, port); },
    ...(compaction ? { compaction } : {}),
  };
}
