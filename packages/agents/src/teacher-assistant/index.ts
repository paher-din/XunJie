import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { StorageError } from '@xunjie/storage';
import { inputMaterials } from '../capabilities/documents/input-materials.js';
import { modelMessageImagesSchema } from '@xunjie/contracts/model-connections';
import type { AgentScenario, AgentTool, ContextMaterial, Facts, ScenarioInput } from '@xunjie/agent-runtime';
import { type SessionSkillsPort, type TeachingSkillReference } from '@xunjie/contracts/agent-skills';
import type { LearningTarget } from '@xunjie/contracts/spaces';
import { teacherCourseChatInputContextSchema, type TeacherAttachment, type TeacherDesignPrefill, teacherDesignCommandSchema, teacherSkillSelections } from '@xunjie/contracts/teacher-agent';
import { createSkillTools, skillToolNames } from '../capabilities/skills/index.js';
import { commandToolName } from '../capabilities/command/index.js';
import { createTeacherCourseTools, type TeacherPublishedCourse } from './course-tools.js';
import { createTaskDesignSaveTool } from './task-design-tool.js';
import { createConversationCompaction, type CompactionOptions } from '../capabilities/context-compaction/conversation.js';
import { ruleVersions, TEACHER_RULES_VERSION, teacherSystem } from '../rules.js';
import { authorizedTeacherAttachments, authorizeTeacherHistory, scopeAttachmentTools } from './history.js';
import {
  COMPONENT_WORKSPACE_SYSTEM_RULE,
  createTeacherComponentPluginTools,
  type TeacherComponentLibraryPort,
} from './component-plugin-tools.js';
import type { TeachingImageModels } from '../capabilities/documents/tools-images.js';
import type { ReadComponentCall } from './component-revision.js';
import { validateTeachingAnswer } from '../capabilities/user-questions/index.js';

interface TeacherAssistantOptions {
  course: TeacherPublishedCourse;
  courseId?: string;
  readComponentCall?: ReadComponentCall;
  documents?(attachments: readonly TeacherAttachment[]): readonly AgentTool[];
  verifyAttachment?(attachment: TeacherAttachment): Promise<void>;
  canSaveAttachmentEvidence?: boolean;
  compaction?: CompactionOptions | false;
  design?(command: object): Promise<unknown>;
  library?(command: object): Promise<unknown>;
  readPrefill?(id: string): Promise<TeacherDesignPrefill | undefined>;
  componentLibrary?: TeacherComponentLibraryPort;
  models?: TeachingImageModels;
  skills?: {
    owner: LearningTarget;
    scope(selections: TeachingSkillReference[]):
      Pick<SessionSkillsPort, 'resolveSession' | 'loadSession'>;
  };
  /** The host attaches `run_command` for this scene, so skill checks can see that name. */
  commandTool?: boolean;
}

export function teacherRequestsDraftSave(text: string) {
  const request = text.replace(/“[^”]*”|「[^」]*」|『[^』]*』|`[^`]*`|"[^"]*"/gu, ' ');
  // Conditions and future approval keep this turn in prefill mode.
  if (/(?:如果|假如|要是|若|除非|等(?:我|教师|老师|确认)|待(?:我|教师|老师|确认)|我(?:点头|同意|确认)(?:之后|以后|后)|通过(?:后|以后)|(?:不|未)(?:要|能)?(?:现在|立即)?保存)/u.test(request)) return false;
  return !/[“”「」『』`"？?吗呢]|(?:不要|不需要|无需|不用|不必|别|暂不|不应该|不能|如何|怎么|能否|是否)[^，。；！？\n]{0,100}(?:保存|存为)/u.test(request)
    && /(?:^|[\s，。；、]|并|然后|请|帮我|直接|把它)\s*(?:保存(?:为草稿|成草稿|(?:这份|该|当前)?(?:任务设计|草稿|任务)?)|存为草稿)(?=$|[\s，。；！、]|并|后)/u.test(request);
}

export function createTeacherAssistant(options?: TeacherAssistantOptions): AgentScenario {
  const compaction = options?.compaction === false ? undefined : createConversationCompaction(options?.compaction);
  async function prepare(input: ScenarioInput) {
    const origin = input.originInput ?? input.resumedInput;
    const context = teacherCourseChatInputContextSchema.parse(origin?.context ?? {});
    const selections = teacherSkillSelections(context);
    const { teacherTarget } = context;
    const materials = await authorizedTeacherAttachments(input.sessionId, context.materials ?? [], options?.verifyAttachment);
    const design = options?.design;
    const scopedDesign = design && (async (value: object) => {
      const command = teacherDesignCommandSchema.parse(value);
      if (command.action === 'propose' && command.proposal.evidence.some(source => 'kind' in source
        && (options?.canSaveAttachmentEvidence === false
          || !materials.some(item => canonicalDigest(item) === canonicalDigest(source.attachment)))))
        throw new StorageError('forbidden');
      return design(command);
    });
    const attachmentTools = origin && materials.length
      ? scopeAttachmentTools(options?.documents?.(materials) ?? [], origin.inputId)
      : [];
    const courseTools = options
      ? [...createTeacherCourseTools(options.course, teacherTarget, scopedDesign, options.library), ...attachmentTools]
      : [];
    const names = [...courseTools.map(tool => tool.definition.name), ...skillToolNames, ...(options?.commandTool ? [commandToolName] : [])];
    const skill = options?.skills;
    if (!skill || !origin) return { context, materials, teacherTarget, tools: courseTools, availableSkills: [],
      skillFacts: selections.length ? { unavailable: selections } : undefined };
    const scoped = skill.scope(selections);
    const inputId = origin.inputId;
    // 每个读取结果按它自己加载的固定版本打源，多个 Skill 的历史来源不会互相顶替。
    const skillTools = createSkillTools({ owner: skill.owner, skills: scoped, toolNames: async () => names })
      .map(tool => ({ ...tool, async execute(...args: Parameters<typeof tool.execute>) {
        const result = await tool.execute(...args);
        if (result.kind !== 'completed' || result.outcome !== 'success') return result;
        const loaded = (result.data as Facts | undefined)?.loaded as Facts | undefined;
        const { skillId, version, packageDigest } = loaded ?? {};
        return { ...result, data: { ...(result.data as Facts), source: { kind: 'teacher-skill', inputId,
          ...(typeof skillId === 'string' ? { skillId } : {}), ...(typeof version === 'number' ? { version } : {}),
          ...(typeof packageDigest === 'string' ? { packageDigest } : {}) } } };
      } }));
    const catalog = await scoped.resolveSession(input.identity, input.sessionId, [...names, ...skillTools.map(tool => tool.definition.name)])
      .catch(error => {
        if (!(error instanceof StorageError) || !['missing', 'forbidden', 'unavailable', 'resource-gone'].includes(error.code)) throw error;
        return { catalog: [] };
      });
    // 设置页启用的个人 Skill 是本会话的可用集；本条消息明确选择的只是其中的强制读取项。
    const availableSkills = catalog.catalog.filter(item => item.selected && !item.disabled && !item.unavailable);
    const unavailable = selections.filter(ref => !catalog.catalog.some(item =>
      item.skillId === ref.skillId && item.version === ref.version && !item.disabled && !item.unavailable));
    return { context, materials, teacherTarget, tools: availableSkills.length ? [...courseTools, ...skillTools] : courseTools, availableSkills,
      skillFacts: availableSkills.length || unavailable.length
        ? { ...(availableSkills.length ? { available: availableSkills.map(({ skillId, version, name, description }) =>
          ({ skillId, version, name, description: description.slice(0, 160) })) } : {}),
          ...(unavailable.length ? { unavailable } : {}) }
        : undefined };
  }
  return {
    id: 'teacher-assistant', version: TEACHER_RULES_VERSION,
    async messageImages(input) {
      const images = modelMessageImagesSchema.parse((input.originInput ?? input.resumedInput)?.context.messageImages ?? []);
      return images.length ? { scope: { kind: 'session', sessionId: input.sessionId }, images } : undefined;
    },
    async context(input) {
      const { context, materials, skillFacts, teacherTarget, availableSkills } = await prepare(input);
      const origin = input.originInput ?? input.resumedInput;
      const { teacherFields, teacherTaskReferences, teacherReviewFeedback } = context;
      const attachments = origin
        ? inputMaterials({ ...input, inputs: [{ ...origin, text: origin.text ?? '', context: { ...origin.context, materials } }] }, 'teacher').map(item => ({
          ...item, source: { ...item.source, teacherAttachmentInputId: origin.inputId },
        }))
        : [];
      const images = origin ? (context.messageImages ?? []).map((image): ContextMaterial => {
        const sourceId = 'teacher-image:' + canonicalDigest({ inputId: origin.inputId, image });
        return { inputId: origin.inputId, materialId: 'M-' + canonicalDigest(sourceId).slice(0, 24), sourceId,
          kind: 'private-material', author: 'teacher', label: image.name, version: String(image.version),
          range: null, digest: image.sha256, content: null, readState: 'reference-only', citationAllowed: false,
          source: { kind: 'teacher-image', inputId: origin.inputId, ...image } };
      }) : [];
      const scopedInput = attachments.length || images.length || skillFacts ? origin?.inputId : undefined;
      const workspace = context.componentWorkspace;
      const workspaceRule = workspace ? COMPONENT_WORKSPACE_SYSTEM_RULE : '';
      return { system: teacherSystem + workspaceRule,
        facts: { ...(teacherFields?.length ? { teacherFields: teacherFields.map(({ field, text, excerpt }) =>
          ({ field, text, ...(excerpt ? { excerpt } : {}) })) } : {}),
          ...(teacherTaskReferences?.length ? { teacherTaskReferences: teacherTaskReferences.map(item => item.target) } : {}),
          ...(teacherReviewFeedback ? { teacherReviewFeedback } : {}),
          ...(workspace ? { componentWorkspace: workspace } : {}), ...(teacherTarget ? { teacherTarget } : {}), ...(skillFacts ? { teacherSkills: skillFacts } : {}),
          ...((context.materials?.length ?? 0) > materials.length ? { unavailableAttachments: true } : {}),
          ...(options?.canSaveAttachmentEvidence === false ? { canSaveAttachmentEvidence: false } : {}) },
        sources: [], materials: [...attachments, ...images], ruleVersions: ruleVersions(undefined, 'teacher-assistant'),
        ...(scopedInput || teacherTarget || workspace ? { historyScope: canonicalDigest({
          workspace: workspace ?? null, target: teacherTarget ?? null, inputId: scopedInput ?? null,
          attachments: materials, images: context.messageImages ?? [],
          selections: availableSkills.map(({ skillId, version }) => ({ skillId, version })),
          skills: availableSkills.map(({ skillId, version, digest }) => ({ skillId, version, digest: digest ?? null })),
        }) } : {}) };
    },
    async tools(input) { return (await prepare(input)).tools; },
    async validateAnswer(presentation, answer) { validateTeachingAnswer(presentation, answer); },
    async pluginTools(input, keys) {
      const origin = input.originInput ?? input.resumedInput;
      const refs = teacherCourseChatInputContextSchema.parse(origin?.context ?? {});
      const contributions: AgentTool[] = options
        ? [...(await createTeacherComponentPluginTools(input, keys, {
            readComponentCall: options.readComponentCall,
            componentLibrary: options.componentLibrary,
            models: options.models,
          }))]
        : [];
      const attachments = (refs.materials ?? []).flatMap(reference => {
        const name = refs.attachmentNames?.find(item => item.requestId === reference.requestId)?.name;
        return name ? [{ name, reference }] : [];
      });
      if (origin && options?.design && keys.has('prefill_task_design') && options.courseId)
        contributions.push(createTaskDesignSaveTool(options.design, undefined, refs.teacherTarget, options.courseId, undefined, attachments));
      if (origin && options?.design && !refs.teacherReviewFeedback && keys.has('save_task_design') && teacherRequestsDraftSave(origin.text ?? ''))
        contributions.push(createTaskDesignSaveTool(options.design, options.library, refs.teacherTarget, undefined,
          operationId('agent-task-save-input:' + canonicalDigest([origin.inputId, origin.text, refs.teacherTarget ?? null])), attachments,
          options.readPrefill, refs.teacherFields?.filter(field => !field.excerpt)));
      return contributions;
    },
    async authorizeHistory(input, history) {
      return authorizeTeacherHistory(input, history, async () => (await prepare(input)).availableSkills, options?.verifyAttachment);
    },
    ...(compaction ? { compaction } : {}),
  };
}
