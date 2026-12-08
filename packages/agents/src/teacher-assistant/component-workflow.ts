import { z } from 'zod';
import type { AgentTool, ToolContext } from '@xunjie/agent-runtime';
import {
  componentAgentInterfaceSchema,
  componentImportSchema,
  componentSemanticReferenceSchema,
  validateStateShape,
  type ComponentAgentInterface,
  type ComponentImport,
  type ComponentSemanticReference,
  type StateShape,
} from '@xunjie/contracts/components';
import { componentCoverageSchema, componentElementId, componentLayoutSchema, componentPlanSchema, componentPresentationSchema, componentReturnPaths } from '@xunjie/contracts/course-component-design';
import type { TeacherComponentAuthoredSource, TeacherComponentDraftMetadata, TeacherComponentLibraryList } from '@xunjie/contracts/teacher-component-library';
import { teachingStudentAnswerSchema } from '@xunjie/contracts/student-questions';
import { completed, errored, json } from '../capabilities/tool-support.js';
import { authoredComponentSchema } from './component-browser.js';
import { componentExcerpt, componentRevisionSchema, readComponentDesign, repairedSubmission, repairEdits, type ReadComponentCall } from './component-revision.js';
import { mergeScenarios, preflight, preflightContracts, targetIds } from './component-preflight.js';
import { acceptanceSchema, readComponentStage, specificationOf, type ComponentStage } from './component-specification.js';
import { createAuthoredComponentTool, reviseAuthoredComponentTool, type ComponentBuildContracts } from './component-tool.js';

// The model gateway accepts JSON Schema patterns without optional format validators.
const reference = z.string().regex(/^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/);
const brief = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('read'), field: z.enum(['view', 'checks', 'requiredActions']),
    id: reference.optional(), offset: z.number().int().nonnegative().optional() }),
  z.strictObject({ mode: z.literal('ask'), question: z.string().trim().min(1).max(500),
    options: z.array(z.string().trim().min(1).max(160)).max(3) }),
  z.strictObject({ mode: z.literal('confirm'), plan: componentPlanSchema }),
  z.strictObject({ mode: z.literal('detail'), planId: reference.optional(), design: componentLayoutSchema,
    requiredActions: acceptanceSchema.shape.requiredActions.optional(), checks: acceptanceSchema.shape.checks.optional() }),
]);
const auditedDetail = brief.options[3].extend({
  coverage: componentCoverageSchema.optional(), presentation: componentPresentationSchema.optional(),
  returnPaths:componentReturnPaths.optional(),
  retireScenarios: z.array(z.strictObject({name:z.string().min(1).max(100),reason:z.string().trim().min(1).max(200)})).max(6).optional(),
  newTargetIds: z.array(componentElementId).max(80).optional(),
});
const auditedBrief = z.discriminatedUnion('mode', [
  brief.options[0].extend({field:z.enum(['view','checks','requiredActions','targets'])}), brief.options[1], brief.options[2], auditedDetail,
]);
const contractDetail = auditedDetail.extend({
  summary: z.string().trim().max(500).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
  outputFormatVersion: z.union([z.literal(1), z.literal(4)]).optional(),
  stateShape: z.record(z.string(), z.unknown()).optional(),
  semanticReferences: z.array(z.record(z.string(), z.unknown())).max(16).optional(),
  agentInterface: z.record(z.string(), z.unknown()).optional(),
});
const contractBrief = z.discriminatedUnion('mode', [
  brief.options[0].extend({ field: z.enum(['view', 'checks', 'requiredActions', 'targets']) }),
  brief.options[1],
  brief.options[2],
  contractDetail,
  z.strictObject({ mode: z.literal('workspaceSource'), section: z.enum(['design', 'markup', 'css', 'script', 'html']), offset: z.number().int().nonnegative().optional() }),
  z.strictObject({ mode: z.literal('inventory'), query: z.string().trim().max(200).optional() }),
]);
export interface ComponentWorkflowExtra {
  contractAudit?: boolean;
  workspaceSource?(section: 'design' | 'markup' | 'css' | 'script' | 'html'): Promise<string>;
  listLibraryComponents?(query?: string): Promise<TeacherComponentLibraryList>;
  onSavedComponent?(payload: {
    toolCallId: string;
    bundle: ComponentImport;
    summary?: string;
    tags?: string[];
    authoredSource?: TeacherComponentAuthoredSource;
    metadata?: TeacherComponentDraftMetadata;
  }): Promise<{ componentId: string; draftId: string } | undefined>;
}
const newCode = authoredComponentSchema.pick({ markup: true, css: true, script: true, work: true }).extend({ designId: reference });
const repairCode = z.strictObject({mode:z.literal('repair'), designId:reference, draftId:reference, edits:repairEdits, work:authoredComponentSchema.shape.work});
const [readSource, editSource] = componentRevisionSchema.options;
const changeCode = z.discriminatedUnion('mode', [readSource, editSource.pick({ mode: true, edits: true, work: true }).extend({ designId: reference })]);
const clarification = 'design_course_component';
type Target = { baseId: string | null; originId: string | null; stageId: string | undefined; selected: ComponentStage | undefined };
function readField(id: string, field: string, value: unknown, offset = 0) {
  if (!value) return errored('这份方案尚无该项详细设计。');
  const source = JSON.stringify(value);
  if (offset >= source.length) return errored('已读到结尾。');
  return completed(componentExcerpt(source,offset,{id,field}));
}

async function askTeacher(ctx: ToolContext, question: string, options: { id: string; label: string }[]) {
  const outcome = await ctx.ask({ presentation: json({ question, options, source: '课程组件设计',
    allowText: true, skippable: true }), deadline: ctx.deadline ?? null });
  if (outcome.kind !== 'answered') return { state: outcome.kind, questionId: outcome.questionId };
  const answer = teachingStudentAnswerSchema.parse(outcome.answer);
  const choice = answer.kind === 'choice' ? options.find(option => option.id === answer.optionId) : undefined;
  return { state: outcome.kind, questionId: outcome.questionId, choice: choice?.id,
    text: answer.kind === 'text' ? answer.text : choice?.label };
}

function stageResult(id: string, stage: ComponentStage) {
  const summary = stage.view.stage === 'plan'
    ? stage.pauseAfterPlan ? '教师已确认方案并选择在此结束。可以从卡片点「继续此方案」。' : '教师已确认方案。下一步使用 detail，内部 planId=' + id
    : '已保存详细设计和固定的浏览器验收。教师可点「继续此设计」。制作工具所用 designId=' + id;
  const anchors = stage.presentation ? ' 起步控件 #' + stage.presentation.entryId + '，主要材料 #' + stage.presentation.materialId +
    '。验收元素：' + targetIds(stage.acceptance!.checks).join('、') : '';
  return completed(summary + anchors, json(stage));
}

function allowedReference(id: string, record: ComponentStage, target: Target, turnId: string) {
  const sameRequest = target.originId ? record.originId === target.originId : record.turnId === turnId;
  return record.baseId === target.baseId && (id === target.stageId || sameRequest);
}

function planningTool(read: ReadComponentCall, target: Target, audit: boolean, reviewReturns: boolean, extra?: ComponentWorkflowExtra): AgentTool {
  const contractAudit = Boolean(extra?.contractAudit);
  const schema = contractAudit ? contractBrief : audit ? auditedBrief : brief;
  async function baseDetail() {
    if (!audit || !target.baseId) return null;
    const call = await read(target.baseId), result = call?.result;
    if (call?.name !== 'build_course_component' || result?.kind !== 'completed' || result.outcome !== 'success') return null;
    const id = z.object({designId:reference}).safeParse(result.data);
    return id.success ? readComponentStage(id.data.designId, read) : null;
  }
  return { definition: { name: clarification,
    description: (extra?.workspaceSource ? '修改当前组件前使用 workspaceSource 分段读取当前版本的 design 与源码，用 offset 续读。' : '') + (contractAudit ? '新建前先用 mode=inventory 盘点本机教师组件库中可复用或派生的已有组件。' : '') +
      'ask 向教师询问影响学习活动的一项选择。confirm 展示功能方案等待教师确认。detail 保存材料、桌面/窄屏布局、反馈及浏览器情景。read 核对选中记录的 view 或验收，offset 续读。' +
      (audit ? 'detail 填 coverage 和 presentation，在制作前审查。修改作品可 read targets 查原名，checks 按同名更新，移除原情景用 retireScenarios。' : '') +
      (reviewReturns ? 'returnPaths 核对可逆承诺是否来回都可用，未约定可逆行为填 []。' : '') +
      (contractAudit ? '跨课程复用的组件建议设 outputFormatVersion=4，并按需声明 summary、tags、stateShape、semanticReferences 与 agentInterface。' : '') +
      (target.selected ? '教师已选中' + (target.selected.view.stage === 'plan' ? '确认方案' : '详细设计') + '，先用 read 读取，省略 id。' :
        target.baseId ? '教师选中了已验收的作品，可直接 detail。' : '新活动先与教师确认方案。'),
    inputSchema: { ...z.toJSONSchema(schema, { io: 'input' }), type: 'object' } }, supportsBackground: false, timeoutPolicy: 'business',
    async execute(call, ctx) {
      await ctx.assertActive();
      const parsed = schema.safeParse(call.input);
      if (!parsed.success) return errored('设计参数有误。' + parsed.error.issues.map(issue => issue.path.join('.') + ' ' + issue.message).join('，').slice(0,500));
      const request = parsed.data as z.infer<typeof contractBrief>;
      if (request.mode === 'workspaceSource') {
        if (!extra?.workspaceSource) return errored('当前对话没有关联正在编辑的组件。');
        const source = await extra.workspaceSource(request.section);
        const offset = request.offset ?? 0;
        const excerpt = source.slice(offset, offset + 6000);
        return completed(excerpt || '这一段没有内容。', json({ section: request.section, excerpt, nextOffset: offset + excerpt.length < source.length ? offset + excerpt.length : null }));
      }
      if (request.mode === 'inventory') {
        const list = extra?.listLibraryComponents
          ? await extra.listLibraryComponents(request.query)
          : { items: [] };
        const items = list.items.map(item => ({
          componentId: item.componentId,
          title: item.title,
          summary: item.summary,
          tags: item.tags,
          capabilityLevel: item.capabilityLevel,
          status: item.status,
          latestVersion: item.latestVersion,
          usageCount: item.usageCount,
        }));
        const summary = items.length
          ? `本机教师组件库共找到 ${items.length} 个组件：${items.slice(0, 6).map(item => `${item.title}（${item.capabilityLevel}${item.latestVersion ? ` v${item.latestVersion}` : ' 草稿'}）`).join('、')}。如有贴近项请优先建议教师直接复用或派生。`
          : '本机教师组件库暂无匹配组件，可按流程继续设计新建组件。';
        return completed(summary, json({ items }));
      }
      if (request.mode === 'read') {
        const id = request.id ?? target.stageId;
        if (!id && target.baseId && request.field === 'view') return readField(target.baseId,'view',(await baseDetail())?.view,request.offset);
        if (!id && target.baseId && request.field === 'targets') {
          const base = await readComponentDesign(target.baseId, read, ctx.signal);
          return readField(target.baseId, request.field, targetIds(base.checks), request.offset);
        }
        const record = id && await readComponentStage(id, read).catch(() => null);
        if (!id || !record || !allowedReference(id, record, target, ctx.turnId)) return errored('请从当前对话选择一份方案或设计。');
        const field = request.field === 'view' ? record.view : request.field === 'targets' ?
          (record.acceptance && { ids:targetIds(record.acceptance.checks), presentation:record.presentation }) : record.acceptance?.[request.field];
        return readField(id, request.field, field, request.offset);
      }
      if (request.mode === 'ask') {
        const answer = await askTeacher(ctx, request.question, request.options.map((label, i) => ({ id: 'option-' + (i + 1), label })));
        return completed(JSON.stringify(answer), json(answer));
      }
      if (request.mode === 'confirm') {
        const p = request.plan;
        const question = ['「' + p.title + '」的功能方案符合您的课堂安排吗？', '学习目标　' + p.goal, '学生操作　' + p.activity,
          '反馈时机　' + p.feedback, '怎样验收　' + p.evidence].join('\n');
        const answer = await askTeacher(ctx, question, [{ id: 'save', label: '确认方案，先停在这里' },
          { id: 'confirm', label: '按此方案细化' }, { id: 'change', label: '我想调整方案' }]);
        const decision = answer.text?.trim();
        const pauseAfterPlan = answer.choice === 'save' || (answer.state === 'answered' && ['确认', '同意', '确认方案'].includes(decision ?? ''));
        if (!pauseAfterPlan && answer.choice !== 'confirm' && !(answer.state === 'answered' && decision === '按此方案细化'))
          return completed('方案仍待确认。' + JSON.stringify(answer), json(answer));
        await ctx.assertActive();
        return stageResult(call.toolCallId, { view: { stage: 'plan', plan: p }, pauseAfterPlan,
          turnId: ctx.turnId, originId: target.originId, baseId: target.baseId, planId: null });
      }
      try {
        const planId = request.planId ?? (target.selected?.view.stage === 'plan' ? target.stageId : target.selected?.planId) ?? null;
        const plan = planId ? await readComponentStage(planId, read) : null;
        if (plan?.pauseAfterPlan && planId !== target.stageId && (target.originId ? plan.originId === target.originId : plan.turnId === ctx.turnId))
          throw new Error('教师选择了先停在方案。这次交付已确认方案，后续可以点「继续此方案」。');
        if (plan && (plan.view.stage !== 'plan' || !(allowedReference(planId!, plan, target, ctx.turnId) ||
          (planId === target.selected?.planId && plan.baseId === target.baseId)))) throw new Error('请在该方案旁点「继续此方案」。');
        const base = target.baseId ? await readComponentDesign(target.baseId, read, ctx.signal) : null;
        const previous = target.selected?.view.stage === 'detail' ? target.selected : null;
        const identity = plan?.view.stage === 'plan' ? plan.view.plan : base ?? (previous && specificationOf(previous));
        if (!identity) throw new Error('新活动需要先与教师确认方案。请使用 ask 或 confirm。');
        const inheritedChecks = previous?.acceptance?.checks ?? base?.checks;
        let proposedChecks = request.checks ?? inheritedChecks;
        if (request.checks && new Set(request.checks.map(c => c.name)).size !== request.checks.length)
          throw new Error('请为每个验收情景使用单独的名称。');
        if (audit && inheritedChecks) proposedChecks = mergeScenarios(inheritedChecks, request.checks ?? [], request.retireScenarios ?? []);
        // Early authored versions only recorded checks. Recover their actual input actions.
        const legacyActions = base && !base.requiredActions ? [...new Set(base.checks.flatMap(c => c.steps.map(s => s.action)
          .filter(a => a === 'drag' || a === 'click' || a === 'press' || a === 'fill')))] : undefined;
        const acceptance = acceptanceSchema.safeParse({ requiredActions: request.requiredActions ?? previous?.acceptance?.requiredActions ??
          base?.requiredActions ?? legacyActions, checks: proposedChecks });
        if (!acceptance.success) throw new Error('详细设计需要 requiredActions 和 checks。请把预期的学生行为写成可执行的情景。');
        const { checks, requiredActions } = acceptance.data;
        if (new Set(checks.map(item => item.name)).size !== checks.length) throw new Error('请为每个验收情景使用单独的名称。');
        if (requiredActions.some(action => !checks.some(c => c.steps.some(step => step.action === action))))
          throw new Error('设计中每种必做操作都需要对应的浏览器步骤。');
        const inherited = previous ?? await baseDetail();
        const previousView = inherited?.view.stage === 'detail' ? inherited.view : undefined;
        const coverage = request.coverage ?? previousView?.coverage, presentation = request.presentation ?? inherited?.presentation;
        const returnPaths = request.returnPaths ?? inherited?.returnPaths;
        if (audit) {
          if (!coverage || !presentation) throw new Error('请补齐 coverage（学生操作、反馈和达成依据分别对应哪条情景）及 presentation（视觉取舍、主要材料和第一步控件）。');
          if (reviewReturns && !returnPaths) throw new Error('请回看确认方案，把能展开收起、撤回、重置或改回的承诺逐项列入 returnPaths，确无可逆要求可填 []。');
          preflight(checks, requiredActions, coverage, presentation, targetIds(inheritedChecks ?? []), request.newTargetIds, returnPaths);
        }
        let validatedRefs: ComponentSemanticReference[] | undefined = inherited?.semanticReferences;
        let validatedIface: ComponentAgentInterface | undefined = inherited?.agentInterface;
        let resolvedSummary = inherited?.summary;
        let resolvedTags = inherited?.tags;
        let outputFormatVersion = inherited?.outputFormatVersion;
        if (contractAudit) {
          if (request.summary !== undefined) resolvedSummary = request.summary;
          if (request.tags !== undefined) resolvedTags = request.tags;
          if (request.outputFormatVersion !== undefined) outputFormatVersion = request.outputFormatVersion;
          if (request.semanticReferences !== undefined) {
            validatedRefs = z.array(componentSemanticReferenceSchema).max(16).parse(request.semanticReferences);
          }
          if (request.agentInterface !== undefined) {
            validatedIface = componentAgentInterfaceSchema.parse(request.agentInterface);
          }
          let parsedStateShape: StateShape | undefined;
          if (request.stateShape !== undefined) {
            parsedStateShape = validateStateShape(request.stateShape);
          } else if (base?.work?.shape) {
            parsedStateShape = validateStateShape(base.work.shape);
          }
          if (validatedRefs?.length || validatedIface) {
            preflightContracts({
              ...(parsedStateShape ? { stateShape: parsedStateShape } : {}),
              operations: [],
              ...(validatedRefs ? { semanticReferences: validatedRefs } : {}),
              ...(validatedIface ? { agentInterface: validatedIface } : {}),
            });
          }
        }
        await ctx.assertActive();
        return stageResult(call.toolCallId, { turnId: ctx.turnId, originId: target.originId, baseId: target.baseId, planId, acceptance: acceptance.data,
          presentation, returnPaths,
          ...(resolvedSummary ? { summary: resolvedSummary } : {}),
          ...(resolvedTags ? { tags: resolvedTags } : {}),
          ...(outputFormatVersion ? { outputFormatVersion } : {}),
          ...(validatedRefs ? { semanticReferences: validatedRefs } : {}),
          ...(validatedIface ? { agentInterface: validatedIface } : {}),
          view: { stage: 'detail', title: identity.title, goal: identity.goal, design: request.design,
            scenarios: checks.map(c => c.name), coverage, direction:presentation?.direction,
            ...(validatedRefs?.length ? { semanticReferencesCount: validatedRefs.length } : {}),
            ...(validatedIface?.agentGuidance?.summary ? { agentInterfaceSummary: validatedIface.agentGuidance.summary } : {}) } });
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return errored(error instanceof Error ? error.message : '无法保存详细设计。');
      }
    } };
}

export async function createComponentWorkflow(read: ReadComponentCall, revisionId?: string, stageId?: string, inputId?: string, audit = false, reviewReturns = false, extra?: ComponentWorkflowExtra): Promise<AgentTool[]> {
  const selected = stageId ? await readComponentStage(stageId, read).catch(() => undefined) : undefined;
  const target = { baseId: selected?.baseId ?? revisionId ?? null, originId: inputId ?? null, stageId, selected };
  const core = target.baseId ? reviseAuthoredComponentTool(target.baseId, read) : createAuthoredComponentTool(true);
  const schema = target.baseId ? (audit ? z.discriminatedUnion('mode', [...changeCode.options, repairCode]) : changeCode) :
    (audit ? z.union([newCode, repairCode]) : newCode);
  const build: AgentTool = { ...core, definition: { name: core.definition.name,
    description: (target.baseId ? 'read 可先查阅教师选中的作品。edit 提交局部替换。' : '提交独立页面的 HTML、CSS 和 JS。') +
      '制作必须引用 detail 返回的 designId，宿主自动执行该版设计的验收情景。' +
      (audit ? '浏览器失败可 mode=repair 引用回执的 draftId，edits 针对该原稿作小修改，单独修正验收时可传空数组。' : '') +
      (selected?.view.stage === 'detail' ? '教师已选用的 designId=' + stageId : ''), inputSchema: { ...z.toJSONSchema(schema, { io: 'input' }), type: 'object' } },
    async execute(call, ctx) {
      await ctx.assertActive();
      const value = schema.safeParse(call.input);
      if (!value.success) return errored('请先细化设计，再用有效的 designId 和制作参数提交。' + value.error.issues[0]?.message);
      if ('mode' in value.data && value.data.mode === 'read') return core.execute(call, ctx);
      const { designId, ...request } = value.data;
      try {
        const stage = await readComponentStage(designId, read);
        if (!allowedReference(designId, stage, target, ctx.turnId)) throw new Error('请引用本轮为当前作品保存的详细设计，或点「继续此设计」。');
        const spec = specificationOf(stage);
        if (audit && !stage.presentation) throw new Error('请基于选中的旧设计用 detail 补充功能覆盖和开场视觉审查，原情景会保留。');
        if (reviewReturns && !stage.returnPaths) throw new Error('请基于选中的旧设计用 detail 核对 returnPaths，可沿用已有布局与情景。');
        const repair = 'mode' in request && request.mode === 'repair' ? request : null;
        let code = json(request);
        if (repair) {
          const draft = await repairedSubmission(repair.draftId, repair.edits, read, repair.work);
          const old = await readComponentStage(draft.designId, read);
          if (old.baseId !== stage.baseId || !(draft.designId === designId || draft.designId === target.stageId || (old.planId && old.planId === stage.planId) ||
            (old.originId ? old.originId === stage.originId : old.turnId === stage.turnId)))
            throw new Error('失败稿属于另一份制作需求。请选用当前设计的失败稿。');
          code = json(draft.code);
        }
        const contracts: ComponentBuildContracts | undefined = extra?.contractAudit || stage.outputFormatVersion || stage.semanticReferences?.length || stage.agentInterface || stage.summary || stage.tags?.length
          ? {
            checkPresentation: Boolean(extra?.contractAudit),
            ...(stage.outputFormatVersion ? { outputFormatVersion: stage.outputFormatVersion } : {}),
            ...(stage.summary ? { summary: stage.summary } : {}),
            ...(stage.tags ? { tags: stage.tags } : {}),
            ...(stage.semanticReferences ? { semanticReferences: stage.semanticReferences } : {}),
            ...(stage.agentInterface ? { agentInterface: stage.agentInterface } : {}),
          }
          : undefined;
        const input = target.baseId ? { ...code, checks: spec.checks, requiredActions: spec.requiredActions } : { ...code, ...spec };
        const writer = target.baseId ? reviseAuthoredComponentTool(target.baseId, read, spec, stage.presentation, stage.returnPaths, contracts) :
          stage.presentation ? createAuthoredComponentTool(true, stage.presentation, stage.returnPaths, contracts) : core;
        const result = await writer.execute({ ...call, input: json(input) }, ctx);
        if (audit && result.kind === 'completed' && result.outcome === 'error' &&
          (result.summary.startsWith('成品未通过浏览器验收') || result.summary.startsWith('作品契约校验失败'))) {
          const id = call.toolCallId;
          return errored(result.summary + '\n请直接调用 build_course_component 自行修正，mode=repair，designId=' + designId + '，draftId=' + id +
            '。这份失败稿已保留此前修改，只提交本次 edits；作品契约有误时提交完整 work（shape 和 initial），只改契约时 edits=[]。沿用教师已确认的方案。',
            json({componentDraft:true,designId,...(repair ? {sourceDraftId:repair.draftId} : {})}));
        }
        if (result.kind !== 'completed' || result.outcome !== 'success') return result;
        let libraryDraft: { componentId: string; draftId: string } | undefined;
        if (extra?.onSavedComponent) {
          const parsedBundle = componentImportSchema.safeParse((result.data as { bundle?: unknown } | undefined)?.bundle);
          if (parsedBundle.success) {
            const rawCode = code as Record<string, unknown>;
            const authoredSource = typeof rawCode.markup === 'string' && typeof rawCode.css === 'string' && typeof rawCode.script === 'string'
              ? {
                markup: rawCode.markup,
                css: rawCode.css,
                script: rawCode.script,
                ...(rawCode.work && typeof rawCode.work === 'object' ? { work: { shape: validateStateShape((rawCode.work as { shape: unknown }).shape), initial: (rawCode.work as { initial: unknown }).initial } } : {}),
              }
              : undefined;
            libraryDraft = await extra.onSavedComponent({
              toolCallId: call.toolCallId,
              bundle: parsedBundle.data,
              ...(stage.summary ? { summary: stage.summary } : {}),
              ...(stage.tags ? { tags: stage.tags } : {}),
              ...(authoredSource ? { authoredSource } : {}),
              metadata: {
                goal: spec.goal,
                ...(stage.view.stage === 'detail' ? { design: stage.view.design } : {}),
                ...(spec.requiredActions ? { requiredActions: spec.requiredActions } : {}),
                ...(spec.checks ? { checks: spec.checks } : {}),
                ...(stage.view.stage === 'detail' && stage.view.coverage ? { coverage: stage.view.coverage } : {}),
                ...(stage.presentation ? { presentation: stage.presentation } : {}),
                ...(stage.returnPaths ? { returnPaths: stage.returnPaths } : {}),
                sourceToolCallId: call.toolCallId,
              },
            }).catch(() => undefined);
          }
        }
        return { ...result, data: { ...json(result.data), designId, ...(repair ? {sourceDraftId:repair.draftId} : {}), ...(libraryDraft ? { libraryDraft } : {}) } };
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return errored(error instanceof Error ? error.message : '无法读取这次制作所用的详细设计。');
      }
    } };
  const tools = [planningTool(read, target, audit, reviewReturns, extra), build];
  if ((stageId && !selected) || (stageId && revisionId)) return tools.map(tool => ({ ...tool,
    async execute() { return errored('请从当前教师对话重新选择一份方案、设计或作品。'); } }));
  return tools;
}
