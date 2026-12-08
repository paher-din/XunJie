import { canonicalDigest } from '@xunjie/storage/identity';
import { StorageError } from '@xunjie/storage';
import { inputMaterials } from '../capabilities/documents/input-materials.js';
import { modelMessageImagesSchema } from '@xunjie/contracts/model-connections';
import type { AgentScenario, AgentTool, ContextMaterial, Facts, ScenarioInput } from '@xunjie/agent-runtime';
import type { SessionSkillsPort, TeachingSkillReference } from '@xunjie/contracts/agent-skills';
import type { LearningTarget } from '@xunjie/contracts/spaces';
import { teacherCourseChatInputContextSchema, type TeacherAttachment, teacherDesignCommandSchema, teacherSkillSelections } from '@xunjie/contracts/teacher-agent';
import { createSkillTools } from '../capabilities/skills/index.js';
import { commandToolName } from '../capabilities/command/index.js';
import { createTeacherCourseTools, type TeacherPublishedCourse } from './course-tools.js';
import { createTaskDesignSaveTool } from './task-design-tool.js';
import { createConversationCompaction, type CompactionOptions } from '../capabilities/context-compaction/conversation.js';
import { ruleVersions, TEACHER_RULES_VERSION, teacherSystem } from '../rules.js';
import { authorizedTeacherAttachments, authorizeTeacherHistory, scopeAttachmentTools } from './history.js';
import { buildAuthoredComponentTool, createAuthoredComponentTool, reviseAuthoredComponentTool, buildConnectionComponentTool, buildCourseComponentTool, legacyCourseComponentTool } from './component-tool.js';
import type { ReadComponentCall } from './component-revision.js';
import { requiresComponentReturnReview, supportsComponentContracts, supportsComponentDesignAudit, supportsCourseComponentPlanning, supportsCourseComponentRevisions } from '@xunjie/contracts/course-component-design';
import type { ComponentImport } from '@xunjie/contracts/components';
import type { TeacherComponentAuthoredSource, TeacherComponentDraftMetadata, TeacherComponentLibraryList } from '@xunjie/contracts/teacher-component-library';
import { createComponentWorkflow } from './component-workflow.js';
import { validateTeachingAnswer } from '../capabilities/user-questions/index.js';

interface TeacherAssistantOptions {
  course: TeacherPublishedCourse;
  readComponentCall?: ReadComponentCall;
  documents?(attachments: readonly TeacherAttachment[]): readonly AgentTool[];
  verifyAttachment?(attachment: TeacherAttachment): Promise<void>;
  canSaveAttachmentEvidence?: boolean;
  compaction?: CompactionOptions | false;
  design?(command: object): Promise<unknown>;
  library?(command: object): Promise<unknown>;
  componentLibrary?: {
    read?(componentId: string): Promise<import('@xunjie/contracts/teacher-component-library').TeacherComponentDetail>;
    list(query?: string): Promise<TeacherComponentLibraryList>;
    saveDraft?(payload: {
      toolCallId: string;
      bundle: ComponentImport;
      summary?: string;
      tags?: string[];
      authoredSource?: TeacherComponentAuthoredSource;
      metadata?: TeacherComponentDraftMetadata;
    }): Promise<{ componentId: string; draftId: string } | undefined>;
  };
  skills?: {
    owner: LearningTarget;
    scope(selections: TeachingSkillReference[]):
      Pick<SessionSkillsPort, 'resolveSession' | 'loadSession'>;
  };
  /** The host attaches `run_command` for this scene, so skill checks can see that name. */
  commandTool?: boolean;
}

export function createTeacherAssistant(options?: TeacherAssistantOptions): AgentScenario {
  const compaction = options?.compaction === false ? undefined : createConversationCompaction(options?.compaction);
  async function prepare(input: ScenarioInput) {
    const context = teacherCourseChatInputContextSchema.parse(input.originInput?.context ?? {});
    const { teacherTarget } = context;
    const materials = await authorizedTeacherAttachments(input.sessionId, context.materials ?? [], options?.verifyAttachment);
    const selections = teacherSkillSelections(context);
    const design = options?.design;
    const scopedDesign = design && (async (value: object) => {
      const command = teacherDesignCommandSchema.parse(value);
      if (command.action === 'propose' && command.proposal.evidence.some(source => 'kind' in source
        && (options?.canSaveAttachmentEvidence === false
          || !materials.some(item => canonicalDigest(item) === canonicalDigest(source.attachment)))))
        throw new StorageError('forbidden');
      return design(command);
    });
    const attachmentTools = input.originInput && materials.length
      ? scopeAttachmentTools(options?.documents?.(materials) ?? [], input.originInput.inputId)
      : [];
    const courseTools = options
      ? [...createTeacherCourseTools(options.course, teacherTarget, scopedDesign, options.library), ...attachmentTools]
      : [];
    const names = [...courseTools.map(tool => tool.definition.name), ...(options?.commandTool ? [commandToolName] : [])];
    const skill = options?.skills;
    if (!selections.length || !skill || !input.originInput) return { context, materials, teacherTarget, tools: courseTools, availableSkills: [],
      skillFacts: selections.length ? { unavailable: selections } : undefined };
    const scoped = skill.scope(selections);
    const inputId = input.originInput.inputId;
    // 每个读取结果按它自己加载的固定版本打源，多个 Skill 的历史来源不会互相顶替。
    const skillTools = createSkillTools({ owner: skill.owner, skills: scoped, discover: false, toolNames: async () => names })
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
    const availableSkills = catalog.catalog.filter(item => item.selected && !item.disabled && !item.unavailable
      && selections.some(ref => ref.skillId === item.skillId && ref.version === item.version));
    const unavailable = selections.filter(ref => !availableSkills.some(item =>
      item.skillId === ref.skillId && item.version === ref.version));
    return { context, materials, teacherTarget, tools: availableSkills.length ? [...courseTools, ...skillTools] : courseTools, availableSkills,
      skillFacts: availableSkills.length
        ? { available: availableSkills.map(({ skillId, version, name }) => ({ skillId, version, name })),
          ...(unavailable.length ? { unavailable } : {}) }
        : { unavailable } };
  }
  return {
    id: 'teacher-assistant', version: TEACHER_RULES_VERSION,
    async messageImages(input) {
      const images = modelMessageImagesSchema.parse(input.originInput?.context.messageImages ?? []);
      return images.length ? { scope: { kind: 'session', sessionId: input.sessionId }, images } : undefined;
    },
    async context(input) {
      const { context, materials, skillFacts, teacherTarget, availableSkills } = await prepare(input);
      const origin = input.originInput;
      const attachments = origin
        ? inputMaterials({ ...input, inputs: [{ ...origin, context: { ...origin.context, materials } }] }, 'teacher').map(item => ({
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
      const workspaceRule = workspace ? '\n教师正在课程组件设计器中。新建先询问教学需求并确认方案；微调先读取 workspaceSource 的 design 与当前源码，保留未要求变更的操作，制作可试玩的候选版本供教师采用。' : '';
      return { system: teacherSystem + workspaceRule,
        facts: { ...(workspace ? { componentWorkspace: workspace } : {}), ...(teacherTarget ? { teacherTarget } : {}), ...(skillFacts ? { teacherSkills: skillFacts } : {}),
          ...((context.materials?.length ?? 0) > materials.length ? { unavailableAttachments: true } : {}),
          ...(options?.canSaveAttachmentEvidence === false ? { canSaveAttachmentEvidence: false } : {}) },
        sources: [], materials: [...attachments, ...images], ruleVersions: ruleVersions(undefined, 'teacher-assistant'),
        ...(scopedInput || teacherTarget || workspace ? { historyScope: canonicalDigest({
          workspace: workspace ?? null, target: teacherTarget ?? null, inputId: scopedInput ?? null,
          attachments: materials, images: context.messageImages ?? [],
          selections: teacherSkillSelections(context),
          skills: availableSkills.map(({ skillId, version, digest }) => ({ skillId, version, digest: digest ?? null })),
        }) } : {}) };
    },
    async tools(input) { return (await prepare(input)).tools; },
    async validateAnswer(presentation, answer) { validateTeachingAnswer(presentation, answer); },
    async pluginTools(input, keys) {
      const origin = input.originInput ?? input.resumedInput;
      const refs = teacherCourseChatInputContextSchema.parse(origin?.context ?? {});
      const tools: AgentTool[] = [];
      const component = refs.pluginRefs?.find(ref => ref.pluginId === 'teacher-component-design');
      if (options && component) {
        const major = Number(component.version.split('.')[0]);
        if (supportsCourseComponentPlanning(component.version)) {
          if (options.readComponentCall) tools.push(...(await createComponentWorkflow(options.readComponentCall, refs.componentRevisionId, refs.componentStageId,
            origin?.inputId, supportsComponentDesignAudit(component.version), requiresComponentReturnReview(component.version), {
              contractAudit: supportsComponentContracts(component.version),
              ...(refs.componentWorkspace?.mode === 'edit' && options.componentLibrary?.read ? {
                workspaceSource: async (section: 'design' | 'markup' | 'css' | 'script' | 'html') => {
                  const workspace = refs.componentWorkspace;
                  if (workspace?.mode !== 'edit') throw new Error('未选中组件。');
                  const detail = await options.componentLibrary!.read!(workspace.componentId);
                  const bundle = detail.draft?.bundle ?? detail.latestBundle;
                  if (!bundle || bundle.manifest.entry.sha256 !== workspace.entrySha256 || bundle.manifest.version !== workspace.version)
                    throw new Error('组件版本已更新，请教师从设计器重新发起修改。');
                  const source = detail.draft?.authoredSource;
                  if (section === 'design') return JSON.stringify({ title: detail.item.title, summary: detail.item.summary, design: detail.draft?.metadata, manifest: bundle.manifest, sourceAvailable: !!source });
                  if (section === 'html') return Buffer.from(bundle.contentBase64, 'base64').toString('utf8');
                  return source?.[section] ?? '此组件仅提供成品，请读取 html。';
                },
              } : {}),
              listLibraryComponents: query => options.componentLibrary?.list(query) ?? Promise.resolve({ items: [] }),
              ...(options.componentLibrary?.saveDraft ? { onSavedComponent: options.componentLibrary.saveDraft } : {}),
            }))
            .filter(tool => keys.has(tool.definition.name)));
        } else if (keys.has('build_course_component')) {
          if (supportsCourseComponentRevisions(component.version)) {
            if (!refs.componentRevisionId) tools.push(createAuthoredComponentTool(true));
            else if (options.readComponentCall) tools.push(reviseAuthoredComponentTool(refs.componentRevisionId, options.readComponentCall));
          } else tools.push(major === 4 ? buildAuthoredComponentTool : major === 3 ? buildCourseComponentTool : legacyCourseComponentTool);
        }
        if (major === 3 && keys.has('build_connection_component')) tools.push(buildConnectionComponentTool);
      }
      if (options?.design && keys.has('save_task_design') && refs.pluginRefs?.some(ref => ref.pluginId === 'teacher-task-design'))
        tools.push(createTaskDesignSaveTool(options.design, options.library, refs.teacherTarget));
      return tools;
    },
    async authorizeHistory(input, history) {
      return authorizeTeacherHistory(input, history, async () => (await prepare(input)).availableSkills, options?.verifyAttachment);
    },
    ...(compaction ? { compaction } : {}),
  };
}
