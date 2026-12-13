import { canonicalDigest } from '@xunjie/storage/identity';
import { modelMessageImagesSchema } from '@xunjie/contracts/model-connections';
import { chinaDateString, chinaTimeString } from '@xunjie/contracts/scheduled-tasks';
import { teacherHomeChatInputContextSchema, type TeacherAttachment } from '@xunjie/contracts/teacher-agent';
import type { AgentScenario, AgentTool, ContextMaterial, Facts, ScenarioInput } from '@xunjie/agent-runtime';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { CompactionOptions } from '../capabilities/context-compaction/conversation.js';
import { createConversationCompaction } from '../capabilities/context-compaction/conversation.js';
import { inputMaterials } from '../capabilities/documents/input-materials.js';
import { validateTeachingAnswer } from '../capabilities/user-questions/index.js';
import { createInboxTool, type InboxPort } from '../student-assistant/tools/inbox-tool.js';
import {
  COMPONENT_WORKSPACE_SYSTEM_RULE,
  createTeacherComponentPluginTools,
  type TeacherComponentLibraryPort,
} from '../teacher-assistant/component-plugin-tools.js';
import type { TeachingImageModels } from '../capabilities/documents/tools-images.js';
import type { ReadComponentCall } from '../teacher-assistant/component-revision.js';
import { authorizedTeacherAttachments, authorizeTeacherHistory, scopeAttachmentTools } from '../teacher-assistant/history.js';
import { ruleVersions, TEACHER_HOME_RULES_VERSION, teacherHomeSystem } from '../rules.js';
import { createTeacherCoursesTool } from './courses-tool.js';
import { authorizeTeacherHomeHistory } from './history.js';
import type { TeacherHomePort } from './ports.js';
import { createTeacherInboxBroadcast } from './send-tool.js';

export interface TeacherHomeAssistantOptions {
  /** The host owns every read and write; the scene only decides when to ask for them. */
  port: TeacherHomePort;
  /** Enabled personal Skills and the same capability wiring the course scene uses. */
  skills?: readonly AgentTool[];
  contextExtension?(input: ScenarioInput): Promise<string | undefined>;
  compaction?: CompactionOptions | false;
  readComponentCall?: ReadComponentCall;
  documents?(attachments: readonly TeacherAttachment[]): readonly AgentTool[];
  verifyAttachment?(attachment: TeacherAttachment): Promise<void>;
  componentLibrary?: TeacherComponentLibraryPort;
  models?: TeachingImageModels;
}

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
      const origin = input.originInput ?? input.resumedInput;
      const images = modelMessageImagesSchema.parse(origin?.context.messageImages ?? []);
      return images.length ? { scope: { kind: 'session', sessionId: input.sessionId }, images } : undefined;
    },
    async context(input): Promise<{ system: string; facts: Facts; sources: Facts[]; materials: ContextMaterial[];
      ruleVersions: ReturnType<typeof ruleVersions>; historyScope?: string }> {
      const now = new Date();
      const skills = options.contextExtension ? await options.contextExtension(input) : undefined;
      const origin = input.originInput ?? input.resumedInput;
      const context = teacherHomeChatInputContextSchema.parse(origin?.context ?? {});
      const materials = await authorizedTeacherAttachments(input.sessionId, context.materials ?? [], options.verifyAttachment);
      const requestId = origin && 'requestId' in origin && typeof origin.requestId === 'string'
        ? origin.requestId
        : origin?.inputId ?? '';
      const attachments = origin && materials.length
        ? inputMaterials({
            ...input,
            inputs: [{
              inputId: origin.inputId,
              requestId,
              text: origin.text ?? '',
              context: { ...origin.context, materials },
              ...(origin.hostContext ? { hostContext: origin.hostContext } : {}),
            }],
          }, 'teacher').map(item => ({
            ...item, source: { ...item.source, teacherAttachmentInputId: origin.inputId },
          }))
        : [];
      const images = origin
        ? (context.messageImages ?? []).map((image): ContextMaterial => {
            const sourceId = 'teacher-image:' + canonicalDigest({ inputId: origin.inputId, image });
            return {
              inputId: origin.inputId,
              materialId: 'M-' + canonicalDigest(sourceId).slice(0, 24),
              sourceId,
              kind: 'private-material',
              author: 'teacher',
              label: image.name,
              version: String(image.version),
              range: null,
              digest: image.sha256,
              content: null,
              readState: 'reference-only',
              citationAllowed: false,
              source: { kind: 'teacher-image', inputId: origin.inputId, ...image },
            };
          })
        : [];
      const workspace = context.componentWorkspace;
      const workspaceRule = workspace ? COMPONENT_WORKSPACE_SYSTEM_RULE : '';
      const hasScopedMaterials = attachments.length > 0 || images.length > 0;
      return {
        system: teacherHomeSystem + workspaceRule,
        facts: {
          currentChinaTime: { date: chinaDateString(now), time: chinaTimeString(now), timeZone: 'Asia/Shanghai' },
          ...(workspace ? { componentWorkspace: workspace } : {}),
          ...((context.materials?.length ?? 0) > materials.length ? { unavailableAttachments: true } : {}),
          ...(skills ? { selectedSkills: skills } : {}),
        },
        sources: [],
        materials: [...attachments, ...images],
        ruleVersions: ruleVersions(undefined, 'teacher-home-assistant'),
        ...(workspace || hasScopedMaterials ? {
          historyScope: canonicalDigest({
            workspace: workspace ?? null,
            inputId: hasScopedMaterials ? origin?.inputId ?? null : null,
            attachments: materials,
            images: context.messageImages ?? [],
          }),
        } : {}),
      };
    },
    async tools(input: ScenarioInput): Promise<readonly AgentTool[]> {
      const origin = input.originInput ?? input.resumedInput;
      const inbox = createInboxTool(async () => inboxPort(port, input.identity), 'teacher',
        createTeacherInboxBroadcast(() => port, origin?.text ?? ''));
      const context = teacherHomeChatInputContextSchema.parse(origin?.context ?? {});
      const materials = await authorizedTeacherAttachments(input.sessionId, context.materials ?? [], options.verifyAttachment);
      const attachmentTools = origin && materials.length
        ? scopeAttachmentTools(options.documents?.(materials) ?? [], origin.inputId)
        : [];
      return [createTeacherCoursesTool(() => port), inbox, ...attachmentTools, ...(options.skills ?? [])];
    },
    async validateAnswer(presentation, answer) {
      validateTeachingAnswer(presentation, answer);
    },
    async pluginTools(input, keys) {
      return createTeacherComponentPluginTools(input, keys, {
        readComponentCall: options.readComponentCall,
        componentLibrary: options.componentLibrary,
        models: options.models,
      });
    },
    async authorizeHistory(input, history) {
      const courseAllowed = await authorizeTeacherHomeHistory(input, history, port);
      return authorizeTeacherHistory(input, courseAllowed, async () => [], options.verifyAttachment);
    },
    ...(compaction ? { compaction } : {}),
  };
}
