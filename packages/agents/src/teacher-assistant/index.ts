import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { inputMaterials } from '../capabilities/documents/input-materials.js';
import { modelMessageImagesSchema } from '@xunjie/contracts/model-connections';
import type { AgentScenario, AgentTool, ContextMaterial, Facts, ScenarioInput } from '@xunjie/agent-runtime';
import { teachingSkillReferenceSchema, type TeachingSkillCatalogEntry, type SessionSkillsPort, type TeachingSkillReference } from '@xunjie/contracts/agent-skills';
import type { LearningTarget } from '@xunjie/contracts/spaces';
import { teacherCourseChatInputContextSchema, type TeacherAttachment, type TeacherDesignPrefill, teacherDesignCommandSchema, teacherSkillSelections } from '@xunjie/contracts/teacher-agent';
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
  courseId?: string;
  readComponentCall?: ReadComponentCall;
  documents?(attachments: readonly TeacherAttachment[]): readonly AgentTool[];
  verifyAttachment?(attachment: TeacherAttachment): Promise<void>;
  canSaveAttachmentEvidence?: boolean;
  compaction?: CompactionOptions | false;
  design?(command: object): Promise<unknown>;
  library?(command: object): Promise<unknown>;
  readPrefill?(id: string): Promise<TeacherDesignPrefill | undefined>;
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
    automatic?(identity: ScenarioInput['identity']): Promise<TeachingSkillCatalogEntry[]>;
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
  return !/[“”「」『』`"？?]|(?:不要|不需要|无需|不用|不必|别|暂不|不应该|不能|如何|怎么|能否|是否)[^，。；！？\n]{0,100}(?:保存|存为)/u.test(request)
    && /(?:^|[\s，。；、]|并|然后|请|帮我|直接|把它)\s*(?:保存(?:为草稿|成草稿|(?:这份|该|当前)?(?:任务设计|草稿|任务)?)|存为草稿)(?=$|[\s，。；！、]|并|后)/u.test(request);
}

export function createTeacherAssistant(options?: TeacherAssistantOptions): AgentScenario {
  const compaction = options?.compaction === false ? undefined : createConversationCompaction(options?.compaction);
  const skillNames = new Set(['skill_load', 'skill_read']);
  const selectionTool = 'select_teacher_skill';
  const skillActivation = teachingSkillReferenceSchema.extend({ inputId: z.uuid() });
  async function selectSkills(input: ScenarioInput) {
    const origin = input.originInput ?? input.resumedInput;
    const context = teacherCourseChatInputContextSchema.parse(origin?.context ?? {});
    const explicit = teacherSkillSelections(context);
    const eligible = origin ? await options?.skills?.automatic?.(input.identity) ?? [] : [];
    const eligibleRefs = new Map(eligible.map(skill => [skill.skillId, skill.version]));
    const selected = new Map(explicit.map(skill => [skill.skillId, skill]));
    const automatic = new Set<string>();
    const history = Array.isArray(input.sessionState?.history) ? input.sessionState.history : [];
    for (const entry of history) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || entry.toolName !== selectionTool ||
        entry.turnId !== input.turnId || entry.toolOutcome !== 'success' || typeof entry.text !== 'string') continue;
      try {
        const ref = skillActivation.safeParse(JSON.parse(entry.text)).data;
        if (ref && ref.inputId === origin?.inputId && eligibleRefs.get(ref.skillId) === ref.version && !selected.has(ref.skillId)) {
          selected.set(ref.skillId, { skillId: ref.skillId, version: ref.version }); automatic.add(ref.skillId);
        }
      } catch { /* Only a structured host activation can enable a Skill. */ }
    }
    const candidates = eligible.filter(skill => !selected.has(skill.skillId)).slice(0, 8).map(skill =>
      ({ skillId: skill.skillId, version: skill.version, name: skill.name, description: Array.from(skill.description).slice(0, 140).join('') }));
    return { origin, context, selections: [...selected.values()], candidates, automatic };
  }
  async function prepare(input: ScenarioInput) {
    const { origin, context, selections, candidates, automatic } = await selectSkills(input);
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
    if (origin && candidates.length) {
      courseTools.push({
        definition: { name: selectionTool, description: '按教师本条请求选用已授权的 Skill。下一步可按固定版本读取主说明。',
          inputSchema: z.toJSONSchema(teachingSkillReferenceSchema, { io: 'input', override({ jsonSchema }) { delete jsonSchema.format; } }) },
        supportsBackground: false,
        async execute(call, ctx) {
          await ctx.assertActive();
          const ref = teachingSkillReferenceSchema.parse(call.input);
          const live = await options?.skills?.automatic?.(input.identity);
          if (!candidates.some(item => item.skillId === ref.skillId && item.version === ref.version) ||
            !live?.some(item => item.skillId === ref.skillId && item.version === ref.version)) throw new StorageError('forbidden');
          const data = { ...ref, inputId: origin.inputId };
          return { kind: 'completed', outcome: 'success', summary: JSON.stringify(data), data };
        },
      });
    }
    const names = [...courseTools.map(tool => tool.definition.name), ...(options?.commandTool ? [commandToolName] : [])];
    const skill = options?.skills;
    if (!selections.length || !skill || !origin) return { context, materials, teacherTarget, candidates, tools: courseTools, availableSkills: [],
      skillFacts: selections.length ? { status: 'unavailable', skills: selections } : undefined };
    const scoped = skill.scope(selections);
    const inputId = origin.inputId;
    // 每个读取结果按它自己加载的固定版本打源，多个 Skill 的历史来源不会互相顶替。
    const skillTools = createSkillTools({ owner: skill.owner, skills: scoped, discover: false, toolNames: async () => names })
      .map(tool => ({ ...tool, async execute(...args: Parameters<typeof tool.execute>) {
        const ref = args[0].input as { skillId?: string };
        if (ref.skillId && automatic.has(ref.skillId)) {
          const enabled = await skill.automatic?.(input.identity);
          if (!enabled?.some(item => item.skillId === ref.skillId && selections.some(fixed =>
            fixed.skillId === item.skillId && fixed.version === item.version))) throw new StorageError('forbidden');
        }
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
    return { context, materials, teacherTarget, candidates, tools: availableSkills.length ? [...courseTools, ...skillTools] : courseTools, availableSkills,
      skillFacts: availableSkills.length
        ? { available: availableSkills.map(({ skillId, version, name }) => ({ skillId, version, name })),
          ...(unavailable.length ? { unavailable } : {}) }
        : { unavailable } };
  }
  return {
    id: 'teacher-assistant', version: TEACHER_RULES_VERSION,
    async messageImages(input) {
      const images = modelMessageImagesSchema.parse((input.originInput ?? input.resumedInput)?.context.messageImages ?? []);
      return images.length ? { scope: { kind: 'session', sessionId: input.sessionId }, images } : undefined;
    },
    async context(input) {
      const { context, materials, skillFacts, teacherTarget, availableSkills, candidates } = await prepare(input);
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
      const workspaceRule = workspace ? '\n教师正在课程组件设计器中。新建先询问教学需求并确认方案；微调先读取 workspaceSource 的 design 与当前源码，保留未要求变更的操作，制作可试玩的候选版本供教师采用。' : '';
      return { system: teacherSystem + workspaceRule + '\n任务设计先预填，只有教师明确要求立即保存时才保存草稿。发布由教师确认。教师附上的未保存字段和批注作为预填写依据。' + (candidates.length ? '\n按需用 select_teacher_skill 选用已授权 Skill，再读取主说明。' : ''),
        facts: { ...(teacherFields?.length ? { teacherFields } : {}),
          ...(teacherTaskReferences?.length ? { teacherTaskReferences: teacherTaskReferences.map(item => item.target) } : {}),
          ...(teacherReviewFeedback ? { teacherReviewFeedback } : {}),
          ...(candidates.length ? { skillCandidates: candidates } : {}), ...(workspace ? { componentWorkspace: workspace } : {}), ...(teacherTarget ? { teacherTarget } : {}), ...(skillFacts ? { teacherSkills: skillFacts } : {}),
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
      const contributions: AgentTool[] = [];
      const component = refs.pluginRefs?.find(ref => ref.pluginId === 'teacher-component-design');
      if (options && component) {
        const major = Number(component.version.split('.')[0]);
        if (supportsCourseComponentPlanning(component.version)) {
          if (options.readComponentCall) contributions.push(...(await createComponentWorkflow(options.readComponentCall, refs.componentRevisionId, refs.componentStageId,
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
            if (!refs.componentRevisionId) contributions.push(createAuthoredComponentTool(true));
            else if (options.readComponentCall) contributions.push(reviseAuthoredComponentTool(refs.componentRevisionId, options.readComponentCall));
          } else contributions.push(major === 4 ? buildAuthoredComponentTool : major === 3 ? buildCourseComponentTool : legacyCourseComponentTool);
        }
        if (major === 3 && keys.has('build_connection_component')) contributions.push(buildConnectionComponentTool);
      }
      const attachments = (refs.materials ?? []).flatMap(reference => {
        const name = refs.attachmentNames?.find(item => item.requestId === reference.requestId)?.name;
        return name ? [{ name, reference }] : [];
      });
      if (origin && options?.design && keys.has('prefill_task_design') && options.courseId)
        contributions.push(createTaskDesignSaveTool(options.design, undefined, refs.teacherTarget, options.courseId, undefined, attachments));
      if (origin && options?.design && !refs.teacherReviewFeedback && keys.has('save_task_design') && teacherRequestsDraftSave(origin.text ?? ''))
        contributions.push(createTaskDesignSaveTool(options.design, options.library, refs.teacherTarget, undefined,
          operationId('agent-task-save-input:' + canonicalDigest([origin.inputId, origin.text, refs.teacherTarget ?? null])), attachments,
          options.readPrefill, refs.teacherFields));
      return contributions;
    },
    async authorizeHistory(input, history) {
      const authorized = await authorizeTeacherHistory(input, history, async () => (await prepare(input)).availableSkills, options?.verifyAttachment);
      return authorized.filter(entry => entry.toolName !== selectionTool || entry.turnId === input.turnId);
    },
    ...(compaction ? { compaction } : {}),
  };
}
