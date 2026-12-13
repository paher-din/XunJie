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
import { authoredComponentSchema, renderOpeningProof } from './component-browser.js';
import { renderAuthoredComponent } from '@xunjie/ui/course-component';
import { componentFrameFeedback } from './component-frames.js';
import type { TeachingImageModels } from '../capabilities/documents/tools-images.js';
import { componentExcerpt, componentRevisionSchema, readComponentDesign, repairedSubmission, repairEdits, type ReadComponentCall } from './component-revision.js';
import { mergeScenarios, preflight, preflightContracts, targetIds } from './component-preflight.js';
import { acceptanceSchema, readComponentStage, specificationOf, type ComponentStage } from './component-specification.js';
import { createAuthoredComponentTool, reviseAuthoredComponentTool, stagedPartSchema, stagedAssembleSchema, stagedBuildWireSchema,
  collectStagedParts, readStagedDraft, stagedPartReceipt, nextStagedWrite, type ComponentBuildContracts } from './component-tool.js';

// The model gateway accepts JSON Schema patterns without optional format validators.
const reference = z.string().regex(/^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/);
const brief = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('read'), field: z.enum(['view', 'checks', 'requiredActions']),
    id: reference.optional(), offset: z.number().int().nonnegative().optional() }),
  z.strictObject({ mode: z.literal('ask'), question: z.string().trim().min(1).max(500),
    options: z.array(z.string().trim().min(1).max(160)).max(3) }),
  z.strictObject({ mode: z.literal('confirm'), plan: componentPlanSchema }),
  z.strictObject({ mode: z.literal('detail'), planId: reference.optional().describe('confirm 回执中的 planId。detail 不接收 designId。'), design: componentLayoutSchema,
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
  proof: z.strictObject({ markup: z.string().trim().min(1).max(16000), css: z.string().max(10000) }).optional()
    .describe('开场视觉打样，只做主要学科材料和起步控件的 HTML/CSS，使用 materialId、entryId；Chrome 先渲染再开始制作。'),
  summary: z.string().trim().max(500).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
  outputFormatVersion: z.union([z.literal(1), z.literal(4)]).optional(),
  stateShape: z.record(z.string(), z.unknown()).optional(),
  semanticReferences: z.array(z.record(z.string(), z.unknown())).max(16).optional(),
  agentInterface: z.record(z.string(), z.unknown()).optional(),
});
const contractBrief = z.discriminatedUnion('mode', [
  brief.options[0].extend({ field: z.enum(['view', 'checks', 'requiredActions', 'targets', 'calculation']) }),
  brief.options[1],
  brief.options[2],
  contractDetail.extend({
    retryId: reference.optional().describe('细化未通过时填回执 retryId，只重传需替换的完整字段，沿用原 planId。'),
    design: componentLayoutSchema.optional().describe('初次 detail 必填。仅含 materials、layout、narrowLayout、interaction。需要计算时在 materials 中写明采用的公式、参数与样例值。修订时未改可省略。'),
  }),
  z.strictObject({ mode: z.literal('workspaceSource'), section: z.enum(['design', 'markup', 'css', 'script', 'html']), offset: z.number().int().nonnegative().optional() }),
  z.strictObject({ mode: z.literal('inventory'), query: z.string().trim().max(200).optional() }),
]);
const newActivityBrief = z.discriminatedUnion('mode', [
  contractBrief.options[0], contractBrief.options[1], contractBrief.options[2], contractBrief.options[3], contractBrief.options[5],
]);
type SavedDraft = { componentId: string; draftId: string; updatedAt: string };
export interface ComponentWorkflowExtra {
  latestDetail?(turnId: string, planId: string, originId: string | null, baseId: string | null): Promise<string | undefined>;
  latestPart?(turnId: string, designId: string): Promise<string | undefined>;
  latestBuild?(turnId: string, designId: string, resumeOriginId?: string): Promise<{
    id: string; saved?: SavedDraft & { sourceToolCallId: string };
  } | undefined>;
  visualProof?: boolean;
  models?: TeachingImageModels;
  contractAudit?: boolean;
  resumeDraft?: { id: string; issue: string; saved?: boolean };
  workspaceSource?(section: 'design' | 'markup' | 'css' | 'script' | 'html'): Promise<string>;
  listLibraryComponents?(query?: string): Promise<TeacherComponentLibraryList>;
  onSavedComponent?(payload: {
    toolCallId: string;
    previous?: SavedDraft & { sourceToolCallId: string };
    bundle: ComponentImport;
    summary?: string;
    tags?: string[];
    authoredSource?: TeacherComponentAuthoredSource;
    metadata?: TeacherComponentDraftMetadata;
  }): Promise<SavedDraft | undefined>;
}
// A complete page is unambiguous even if the model labels it "assemble" or
// repeats checks. The approved stage is the sole authority for acceptance.
const newCode = authoredComponentSchema.pick({ markup: true, css: true, script: true, work: true }).extend({
  designId: reference, mode: z.literal('assemble').optional(),
  checks: authoredComponentSchema.shape.checks.optional(),
  requiredActions: authoredComponentSchema.shape.requiredActions.optional(),
}).transform(({ mode: _mode, checks: _checks, requiredActions: _actions, ...source }) => source);
const repairCode = z.strictObject({mode:z.literal('repair'), designId:reference, draftId:reference, edits:repairEdits, work:authoredComponentSchema.shape.work});
const [readSource, editSource] = componentRevisionSchema.options;
const readDraft = readSource.extend({ field:z.enum(['markup','css','script']), designId:reference,
  draftId:reference.optional(), length:z.number().int().min(2).max(5000).optional() });
const changeCode = z.discriminatedUnion('mode', [readSource, editSource.pick({ mode: true, edits: true, work: true }).extend({ designId: reference })]);
const clarification = 'design_course_component';
type Target = { baseId: string | null; originId: string | null; stageId: string | undefined; selected: ComponentStage | undefined };
function readField(id: string, field: string, value: unknown, offset = 0) {
  if (!value) return errored('方案尚无 ' + field + '。先用 mode=read、field=view 核对已确认方案，再用 mode=detail 细化。');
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

// Use the same boundary as the inline target list. Long designs otherwise invite
// the model to solve layout, styling and behavior in a single generation.
const inlineTargetsLimit = 130;
function needsParts(stage: ComponentStage) {
  return !stage.baseId && stage.view.stage === 'detail' &&
    targetIds(stage.acceptance?.checks ?? []).join('、').length > inlineTargetsLimit;
}
const partGuide = '这份新设计已超过整页起写范围。首次制作只调用一次 build_course_component，mode=part、section=markup、designId，text 只写结构和验收 ID。收到回执再分别写样式和交互，不在这一步推演整页代码。';

function stageResult(id: string, stage: ComponentStage) {
  const summary = stage.view.stage === 'plan'
    ? stage.pauseAfterPlan ? '教师已确认方案并选择在此结束。可以从卡片点「继续此方案」。' : '教师已确认方案。下一步使用 detail，内部 planId=' + id
    : '已保存详细设计和固定的浏览器验收。制作工具所用 designId=' + id +
      (needsParts(stage) ? '。' + partGuide : '');
  const anchors = stage.presentation ? ' 起步控件 #' + stage.presentation.entryId + '，主要材料 #' + stage.presentation.materialId +
    '。验收元素：' + targetIds(stage.acceptance!.checks).join('、') : '';
  // Native tool arguments disappear at a segment boundary. Keep the adopted
  // material parameters in the portable receipt beside the stable design ID.
  const materials = stage.view.stage === 'detail' ? ' 设计材料：' + stage.view.design.materials : '';
  return completed(summary + anchors + materials, json(stage));
}

const calculationReceipt = z.object({
  exitCode: z.literal(0), sandboxDenied: z.literal(false).optional(),
  calculation: z.object({ turnId: reference, inputId: reference }),
});

async function readCalculation(id: string | undefined, target: Target, turnId: string, read: ReadComponentCall, offset?: number) {
  const call = id && await read(id);
  if (id && call && call.name === 'run_command' && call.state === 'closed' && !call.input.skill &&
    typeof call.input.command === 'string' && call.result?.kind === 'completed' && call.result.outcome === 'success') {
    const receipt = calculationReceipt.safeParse(call.result.data);
    if (receipt.success && receipt.data.calculation.turnId === turnId && receipt.data.calculation.inputId === target.originId) {
      // Return only the original model input and the bounded output it already saw.
      return readField(id, 'calculation', { command: call.input.command, result: call.result.summary }, offset);
    }
  }
  return errored('请使用本轮当前组件成功计算返回的 calculationId。');
}

function allowedReference(id: string, record: ComponentStage, target: Target, turnId: string) {
  const sameRequest = target.originId ? record.originId === target.originId : record.turnId === turnId;
  return record.baseId === target.baseId && (id === target.stageId || sameRequest);
}

// Keep only the host marker on the receipt. The immutable tool inputs carry
// the original design and later field replacements, including the opening proof.
const detailDraft = z.object({ detailDraft: z.literal(true), turnId: reference,
  originId: reference.nullable(), baseId: reference.nullable(), stageId: reference.nullable(), priorDetailId: reference.nullable().optional() });
async function restoreDetail(input: Record<string, unknown>, target: Target, turnId: string, read: ReadComponentCall) {
  const seen = new Set<string>();
  let next = input;
  let claimedPlan = input.planId;
  let priorDetailId: string | null | undefined;
  while (next.retryId !== undefined) {
    const id = reference.parse(next.retryId);
    if (seen.has(id)) throw new Error('细化草稿引用重复。');
    seen.add(id);
    const call = await read(id);
    const result = call?.result;
    const marker = detailDraft.safeParse(result?.kind === 'completed' && result.outcome === 'error' ? result.data : null);
    if (call?.name !== clarification || call.state !== 'closed' || call.input.mode !== 'detail'
      || !marker.success || marker.data.turnId !== turnId || marker.data.originId !== target.originId
      || marker.data.baseId !== target.baseId || marker.data.stageId !== (target.stageId ?? null))
      throw new Error('retryId 必须来自本轮同一方案未通过的细化回执。');
    const { retryId: _retry, planId, ...changes } = next;
    if (priorDetailId === undefined) priorDetailId = marker.data.priorDetailId;
    if (planId !== undefined && claimedPlan !== undefined && planId !== claimedPlan)
      throw new Error('修订细化时请省略 planId，沿用原方案。');
    claimedPlan ??= planId;
    next = { ...call.input, ...changes };
  }
  const originalPlan = next.planId ?? (target.selected?.view.stage === 'plan' ? target.stageId : target.selected?.planId);
  if (claimedPlan !== undefined && claimedPlan !== originalPlan) throw new Error('修订细化时请省略 planId，沿用原方案。');
  return { submission: next, priorDetailId };
}

function planningTool(read: ReadComponentCall, target: Target, audit: boolean, reviewReturns: boolean, extra?: ComponentWorkflowExtra): AgentTool {
  const contractAudit = Boolean(extra?.contractAudit);
  const schema = contractAudit ? (extra?.workspaceSource ? contractBrief : newActivityBrief) : audit ? auditedBrief : brief;
  async function baseDetail() {
    if (!audit || !target.baseId) return null;
    const call = await read(target.baseId), result = call?.result;
    if (call?.name !== 'build_course_component' || result?.kind !== 'completed' || result.outcome !== 'success') return null;
    const id = z.object({designId:reference}).safeParse(result.data);
    return id.success ? readComponentStage(id.data.designId, read) : null;
  }
  return { definition: { name: clarification,
    progress: { kind: 'argument-length' },
    description: (extra?.workspaceSource ? '修改当前组件前使用 workspaceSource 分段读取当前版本的 design 与源码，用 offset 续读。' : '') + (!target.selected && contractAudit ? '新建前先用 mode=inventory 盘点本机教师组件库中可复用或派生的已有组件。' : '') +
      'ask 向教师询问影响学习活动的一项选择。confirm 展示方案等待教师确认。detail 用 planId 保存布局及验收，成功后才取得制作所用 designId。read 核对选中记录的 view 或验收，offset 续读。' +
      'plan 可带 constraints（最多 8 条、每条不超过 400 字），把教师明确要求必须保留的条件（导出格式、性能、键盘、预设数据等）逐条写进去；卡片与细化都会带上，不能只压进四行摘要。' +
      (audit ? 'detail 填 coverage 和 presentation。inside 的 target 是子元素，to 是容器。修改作品可 read targets 查原名，checks 按同名更新，移除原情景用 retireScenarios。' : '') +
      (contractAudit && extra?.latestDetail ? '同轮按原 planId 修订成功的 detail 只交变化字段，保留原数据和情景。仅改页面请用制作工具 repair。' : '') +
      (extra?.visualProof ? 'detail 还需 proof（开场 markup/css 打样）及 presentation.walkthrough（审稿情景，复杂活动填 middleStep）。宿主渲染后看图再制作。' : '') +
      (reviewReturns ? 'returnPaths 核对可逆承诺是否来回都可用，未约定可逆行为填 []。' : '') +
      (contractAudit ? '跨课程复用的组件建议设 outputFormatVersion=4，并按需声明 summary、tags、stateShape、semanticReferences 与 agentInterface。' : '') +
      (target.selected ? '教师已选中' + (target.selected.view.stage === 'plan' ? '确认方案' : '详细设计') + '（' + target.stageId + '）。' + (target.selected.view.stage === 'plan'
        ? '续接原方案：用 read、field=view 读取原方案后直接提交 mode=detail。design 仅含 materials、layout、narrowLayout、interaction 四个简短字符串；requiredActions、checks、coverage、presentation、returnPaths 与 design 并列。按共用操作合并验收情景，使用精简步骤。无需再盘点、提问或确认。'
        : '续接原详细设计，直接用此 designId 制作，按需读取 checks、targets。') :
        target.baseId ? '教师选中了已验收的作品，可直接 detail。' : '新活动先与教师确认方案。'),
    inputSchema: { ...z.toJSONSchema(schema, { io: 'input' }), type: 'object' } }, supportsBackground: false, timeoutPolicy: 'business',
    async execute(call, ctx) {
      await ctx.assertActive();
      let submission: unknown = call.input;
      let retryBase: string | null | undefined;
      if (call.input.mode === 'detail' && 'designId' in call.input)
        return errored('detail 不接受 designId，请移除该字段。首次细化使用 confirm 返回的 planId，重试使用 retryId。');
      if (contractAudit && call.input.mode === 'detail' && call.input.retryId !== undefined) {
        try { ({ submission, priorDetailId: retryBase } = await restoreDetail(call.input, target, ctx.turnId, read)); }
        catch (error) { return errored(error instanceof Error ? error.message : '无法读取细化草稿。'); }
      }
      const parsed = schema.safeParse(submission);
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
        if (request.field === 'calculation') return readCalculation(request.id, target, ctx.turnId, read, request.offset);
        const id = request.id ?? target.stageId;
        if (!id && target.baseId && request.field === 'view') return readField(target.baseId,'view',(await baseDetail())?.view,request.offset);
        if (!id && target.baseId && request.field === 'targets') {
          const base = await readComponentDesign(target.baseId, read, ctx.signal);
          return readField(target.baseId, request.field, targetIds(base.checks), request.offset);
        }
        const record = id && await readComponentStage(id, read).catch(() => null);
        if (!id || !record || !allowedReference(id, record, target, ctx.turnId)) return errored('请从当前对话选择一份方案或设计。');
        if (request.field === 'targets') {
          const ids = record.acceptance && targetIds(record.acceptance.checks);
          // A completed build belongs on the repair path. Only suggest a new
          // section when this turn actually owns an unfinished build.
          let nextBuild;
          if (needsParts(record) && !extra?.resumeDraft && !await extra?.latestBuild?.(ctx.turnId, id)) {
            const draftId = await extra?.latestPart?.(ctx.turnId, id);
            const previous = draftId ? await readStagedDraft(read, draftId, id) : undefined;
            nextBuild = nextStagedWrite(id, previous);
          }
          return readField(id, request.field, ids && { ids, presentation:record.presentation, nextBuild }, request.offset);
        }
        return readField(id, request.field, request.field === 'view' ? record.view : record.acceptance?.[request.field], request.offset);
      }
      if (request.mode === 'ask') {
        const answer = await askTeacher(ctx, request.question, request.options.map((label, i) => ({ id: 'option-' + (i + 1), label })));
        return completed(JSON.stringify(answer), json(answer));
      }
      if (request.mode === 'confirm') {
        const p = request.plan;
        const question = ['「' + p.title + '」的功能方案符合您的课堂安排吗？', '学习目标　' + p.goal, '学生操作　' + p.activity,
          '反馈时机　' + p.feedback, '怎样验收　' + p.evidence,
          ...(p.constraints?.length ? ['必须保留（' + p.constraints.length + ' 条，细化与制作都要满足）',
            ...p.constraints.map((item, index) => (index + 1) + '. ' + item)] : [])].join('\n');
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
      let canAmend = false;
      let priorDetailId: string | null = null;
      try {
        const planId = request.planId ?? (target.selected?.view.stage === 'plan' ? target.stageId : target.selected?.planId) ?? null;
        const plan = planId ? await readComponentStage(planId, read) : null;
        if (plan?.pauseAfterPlan && planId !== target.stageId && (target.originId ? plan.originId === target.originId : plan.turnId === ctx.turnId))
          throw new Error('教师选择了先停在方案。这次交付已确认方案，后续可以点「继续此方案」。');
        if (plan && (plan.view.stage !== 'plan' || !(allowedReference(planId!, plan, target, ctx.turnId) ||
          (planId === target.selected?.planId && plan.baseId === target.baseId)))) throw new Error('请在该方案旁点「继续此方案」。');
        const base = target.baseId ? await readComponentDesign(target.baseId, read, ctx.signal) : null;
        if (contractAudit && planId) priorDetailId = await extra?.latestDetail?.(ctx.turnId, planId, target.originId, target.baseId) ?? null;
        if (retryBase !== undefined && priorDetailId !== retryBase)
          throw new Error('该 retryId 之后已保存新设计。请按原 planId 只提交本次改动，勿覆盖已通过的情景。');
        const recent = priorDetailId ? await readComponentStage(priorDetailId, read) : null;
        if (recent && (recent.turnId !== ctx.turnId || recent.planId !== planId || recent.originId !== target.originId
          || recent.baseId !== target.baseId || recent.view.stage !== 'detail')) throw new Error('仅可沿用本轮同一方案的详细设计。');
        const previous = recent ?? (target.selected?.view.stage === 'detail' ? target.selected : null);
        const identity = plan?.view.stage === 'plan' ? plan.view.plan : base ?? (previous && specificationOf(previous));
        const constraints = plan?.view.stage === 'plan' ? plan.view.plan.constraints : undefined;
        if (!identity) throw new Error('新活动需要先与教师确认方案。请使用 ask 或 confirm。');
        canAmend = contractAudit;
        const design = request.design ?? (previous?.view.stage === 'detail' ? previous.view.design : undefined);
        const inheritedChecks = previous?.acceptance?.checks ?? base?.checks;
        if (contractAudit && !base && !previous) {
          const missing = ['design', 'requiredActions', 'checks', 'coverage', 'presentation',
            ...(reviewReturns ? ['returnPaths'] : []), ...(extra?.visualProof ? ['proof'] : [])]
            .filter(key => !(key in request));
          if (missing.length) throw new Error('初次 detail 需要补齐 ' + missing.join('、') + '。设计、验收与打样是并列字段。');
        }
        if (!design) throw new Error('初次 detail 需要 design，包含 materials、layout、narrowLayout、interaction。');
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
        const stateShape = request.stateShape ?? inherited?.stateShape;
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
          if (stateShape !== undefined) {
            parsedStateShape = validateStateShape(stateShape);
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
        let proofFeedback;
        // A checks-only correction cannot change a static proof. Layout edits and
        // replacements still have to render in both viewports before acceptance.
        const reuseProof = recent?.proofVerified && recent.view.stage === 'detail' && !request.proof
          && JSON.stringify(design) === JSON.stringify(recent.view.design)
          && presentation?.entryId === recent.presentation?.entryId && presentation?.materialId === recent.presentation?.materialId;
        if (extra?.visualProof && (!reuseProof || !presentation?.walkthrough)) {
          if (!request.proof || !presentation?.walkthrough) throw new Error('请在 detail 提交开场打样 proof.markup、proof.css，并用 presentation.walkthrough.scenario 指定实屏审稿情景。');
          const proof = await renderOpeningProof(renderAuthoredComponent({title: identity.title, ...request.proof, script: ''}), presentation, ctx.signal);
          proofFeedback = { ...await componentFrameFeedback([proof.frame], ctx, extra.models), bounds: proof.bounds };
        }
        await ctx.assertActive();
        const detail = stageResult(call.toolCallId, { turnId: ctx.turnId, originId: target.originId, baseId: target.baseId, planId, acceptance: acceptance.data,
          presentation, returnPaths,
          ...(extra?.visualProof ? { proofVerified: true as const } : {}),
          ...(stateShape ? { stateShape } : {}),
          ...(constraints?.length ? { constraints } : {}),
          ...(resolvedSummary ? { summary: resolvedSummary } : {}),
          ...(resolvedTags ? { tags: resolvedTags } : {}),
          ...(outputFormatVersion ? { outputFormatVersion } : {}),
          ...(validatedRefs ? { semanticReferences: validatedRefs } : {}),
          ...(validatedIface ? { agentInterface: validatedIface } : {}),
          view: { stage: 'detail', title: identity.title, goal: identity.goal, design,
            scenarios: checks.map(c => c.name), coverage, direction:presentation?.direction,
            ...(validatedRefs?.length ? { semanticReferencesCount: validatedRefs.length } : {}),
            ...(validatedIface?.agentGuidance?.summary ? { agentInterfaceSummary: validatedIface.agentGuidance.summary } : {}) } });
        return proofFeedback ? { ...detail, images: proofFeedback.images, summary: detail.summary + ' ' + proofFeedback.note +
          ' 1120×760 首屏位置 ' + JSON.stringify(proofFeedback.bounds) } : detail;
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        const reason = error instanceof z.ZodError
          ? error.issues.slice(0, 3).map(issue => [issue.path.join('.'), issue.message].join(' ')).join('，')
          : error instanceof Error ? error.message : '无法保存详细设计。';
        if (!canAmend) return errored(reason);
        return errored('用 mode=detail、retryId=' + call.toolCallId + ' 只替换有误的顶层字段，其余沿用。' + reason,
          json({ detailDraft:true, turnId:ctx.turnId, originId:target.originId, baseId:target.baseId, stageId:target.stageId ?? null, priorDetailId }));
      }
    } };
}

export async function createComponentWorkflow(read: ReadComponentCall, revisionId?: string, stageId?: string, inputId?: string, audit = false, reviewReturns = false, extra?: ComponentWorkflowExtra): Promise<AgentTool[]> {
  const selected = stageId ? await readComponentStage(stageId, read).catch(() => undefined) : undefined;
  const target = { baseId: selected?.baseId ?? revisionId ?? null, originId: inputId ?? null, stageId, selected };
  const core = target.baseId ? reviseAuthoredComponentTool(target.baseId, read) : createAuthoredComponentTool(true);
  // A staged build writes markup, css and script in separate small calls, then assembles once.
  // It exists because one response cannot carry a whole page: the model hits its output ceiling.
  // A new tool instance is created for every Step. Only same-batch calls can rely on this cache.
  let stagedDraft: { turnId: string; designId: string; draftId: string } | undefined;
  const newBuildSchema = z.union([newCode, stagedPartSchema, stagedAssembleSchema]);
  const targets = targetIds(selected?.acceptance?.checks ?? []).join('、');
  const schema = target.baseId ? (audit ? z.discriminatedUnion('mode', [...changeCode.options, repairCode]) : changeCode) :
    (audit ? z.union([newCode, stagedPartSchema, stagedAssembleSchema, repairCode, readDraft]) : newBuildSchema);
  const build: AgentTool = { ...core, deferUntilSkillsRead: Boolean(extra?.contractAudit && !target.baseId), definition: { name: core.definition.name,
    progress: { kind: 'argument-length' },
    description: (target.baseId ? 'read 可先查阅教师选中的作品。edit 提交局部替换。' : '简短页面可直接提交 markup、css、script。复杂页面按 targets.nextBuild 每步只写一段，mode=part 仅补 text，等回执再写下一段，最后 mode=assemble 组装。') +
      '制作引用 detail 返回的 designId，已固定 checks 和 requiredActions，无需重传。' +
      (audit ? '浏览器报错或审图发现缺陷，均用 mode=repair 引用最新回执的 draftId，edits 只提交局部修改。修正验收后可传空数组。等待回执再修订。' : '') +
      (audit && !target.baseId ? '不确定原文时用 mode=read，传 designId、draftId、field，可用 find 定位、offset 续读。' : '') +
      (selected?.view.stage === 'detail' ? '教师已选用的 designId=' + stageId +
        (selected.presentation ? '，主要材料 #' + selected.presentation.materialId + '，起步控件 #' + selected.presentation.entryId +
          (targets.length <= inlineTargetsLimit ? '。沿用验收 ID：' + targets : '。用设计工具 read targets 核对全部验收 ID。') : '') : '') +
      (selected && needsParts(selected) && !extra?.resumeDraft ? '。' + partGuide : '') +
      (selected?.view.stage === 'detail' && extra?.resumeDraft?.saved
        ? '。这份草稿已保存并提供预览，draftId=' + extra.resumeDraft.id + '。接着审稿，无明确缺陷直接交付，不要重新制作。'
        : selected?.view.stage === 'detail' && extra?.resumeDraft ? '。已恢复上次制作稿，draftId=' + extra.resumeDraft.id +
        (!target.baseId ? '。先用 mode=read 和 find 定位报错附近的原文，再用 mode=repair 局部修改，无需重算样例或重写整页' : '。直接 mode=repair') +
        '。上次检查：' + extra.resumeDraft.issue.slice(0,180) + '。若仅因浏览器关闭、检查超时或验收步骤已修订，传 edits=[] 原样重测；页面问题只改涉及片段。' : ''),
    inputSchema: { ...z.toJSONSchema(target.baseId ? schema : stagedBuildWireSchema, { io: 'input' }), type: 'object' } },
    async execute(call, ctx) {
      await ctx.assertActive();
      // Only a strict, read-only request can omit its mode. Never infer a write.
      const reading = audit && !target.baseId && (call.input.mode === 'read' ||
        (call.input.mode === undefined && 'field' in call.input));
      const value = reading ? readDraft.safeParse({ ...call.input, mode: 'read' }) : schema.safeParse(call.input);
      if (!value.success) {
        const shape = call.input.mode === 'repair' ? repairCode : call.input.mode === 'part' ? stagedPartSchema
          : call.input.mode === 'assemble' ? stagedAssembleSchema : newCode;
        const specific = target.baseId || reading ? value : shape.safeParse(call.input);
        const hint = reading ? '读取源码用 mode=read、designId、field（markup/css/script），可带 draftId、find、offset、length，不可混入修改。'
          : '整页传 designId、markup、css、script；分段用 mode=part，修订用 mode=repair、designId、draftId、edits。';
        return errored(hint + (specific.success ? value.error : specific.error).issues.slice(0, 4)
          .map(issue => (issue.path.join('.') || '参数') + ' ' + issue.message).join('；'));
      }
      if (target.baseId && 'mode' in value.data && value.data.mode === 'read') return core.execute(call, ctx);
      let parsedData: unknown = value.data;
      let assembledSource: { markup: string; css: string; script: string } | undefined;
      if (!target.baseId && 'mode' in value.data && (value.data.mode === 'part' || value.data.mode === 'assemble')) {
        const staged = value.data;
        try {
          const stagedStage = await readComponentStage(staged.designId, read);
          if (!allowedReference(staged.designId, stagedStage, target, ctx.turnId))
            throw new Error('请引用本轮为当前作品保存的详细设计，或点「继续此设计」。');
          const chained = staged.draftId ?? (stagedDraft?.turnId === ctx.turnId && stagedDraft.designId === staged.designId
            ? stagedDraft.draftId : await extra?.latestPart?.(ctx.turnId, staged.designId));
          if (staged.mode === 'part') {
            const previous = chained ? await readStagedDraft(read, chained, staged.designId) : undefined;
            const title = stagedStage.view.stage === 'detail' ? stagedStage.view.title : '组件';
            const receipt = stagedPartReceipt(call.toolCallId, previous, staged.section, staged.designId, title);
            stagedDraft = { turnId: ctx.turnId, designId: staged.designId, draftId: call.toolCallId };
            return receipt;
          }
          if (!chained) throw new Error('还没有提交任何分段。请先用 mode=part 提交 markup。');
          const collected = await collectStagedParts(read, chained, staged.designId);
          if (collected.missing.length)
            return errored('还缺 ' + collected.missing.join('、') + '。请先用 mode=part 补齐，再用 mode=assemble 组装。');
          assembledSource = collected.sections;
          parsedData = json({ markup: collected.sections.markup, css: collected.sections.css,
            script: collected.sections.script, designId: staged.designId, ...(staged.work ? { work: staged.work } : {}) });
        } catch (error) {
          return errored(error instanceof Error ? error.message : '分段制作失败。');
        }
      }
      const { designId, ...request } = json(parsedData) as { designId: string } & Record<string, unknown>;
      try {
        const stage = await readComponentStage(designId, read);
        if (!allowedReference(designId, stage, target, ctx.turnId)) throw new Error('请引用本轮为当前作品保存的详细设计，或点「继续此设计」。');
        const spec = specificationOf(stage);
        if (audit && !stage.presentation) throw new Error('请基于选中的旧设计用 detail 补充功能覆盖和开场视觉审查，原情景会保留。');
        if (reviewReturns && !stage.returnPaths) throw new Error('请基于选中的旧设计用 detail 核对 returnPaths，可沿用已有布局与情景。');
        const repair = 'mode' in request && request.mode === 'repair'
          ? request as typeof request & { mode: 'repair'; draftId: string; edits: z.infer<typeof repairEdits>;
            work: NonNullable<z.infer<typeof authoredComponentSchema>['work']> } : null;
        const latest = await extra?.latestBuild?.(ctx.turnId, designId);
        let code = json(request);
        let sourceDraftId: string | undefined;
        const lookup = request.mode === 'read' ? readDraft.parse(parsedData) : undefined;
        const requestedId = repair?.draftId ?? (lookup && (lookup.draftId ?? latest?.id ??
          (designId === target.stageId ? extra?.resumeDraft?.id : undefined)));
        if (lookup && !requestedId) throw new Error('此设计在本轮还没有制作稿。请提供制作回执的 draftId；首次制作直接提交页面源码。');
        if (requestedId) {
          sourceDraftId = latest?.id ?? requestedId;
          const draft = await repairedSubmission(sourceDraftId, repair?.edits ?? [], read, repair?.work, requestedId)
            .catch(error => { throw new Error('请在最新稿 draftId=' + sourceDraftId + ' 上修订。' +
              (error instanceof Error ? error.message : '无法还原制作稿。')); });
          const old = await readComponentStage(draft.designId, read);
          if (old.baseId !== stage.baseId || !(draft.designId === designId || draft.designId === target.stageId || (old.planId && old.planId === stage.planId) ||
            (!old.planId && !stage.planId && (old.originId ? old.originId === stage.originId : old.turnId === stage.turnId))))
            throw new Error('所引稿件属于另一份制作需求。请选用当前设计的制作稿。');
          if (lookup) {
            if (!('markup' in draft.code)) throw new Error('请从教师选中的作品读取源码。');
            const source = draft.code[lookup.field];
            const match = lookup.find ? source.indexOf(lookup.find, lookup.offset ?? 0) : lookup.offset ?? 0;
            if (match < 0 || match > source.length) {
              const code = draft.code;
              const other = (['markup','css','script'] as const).filter(field => field !== lookup.field && lookup.find && code[field].includes(lookup.find));
              throw new Error('最新稿 draftId=' + sourceDraftId + '，' + lookup.field + ' 共 ' + source.length +
                ' 字符，从 offset=' + (lookup.offset ?? 0) + ' 未找到该片段。' +
                (other.length ? '该片段出现在 ' + other.join('、') + '，请更换 field。' : '请缩短 find 或从 offset=0 分段读。'));
            }
            return completed(componentExcerpt(source, lookup.find ? Math.max(0, match - 120) : match,
              { draftId:sourceDraftId, designId, field:lookup.field }, lookup.length));
          }
          code = json(draft.code);
        }
        const lineage = repair && sourceDraftId ? { sourceDraftId,
          ...(sourceDraftId !== repair.draftId ? { rebasedFrom: repair.draftId } : {}) } : {};
        const contracts: ComponentBuildContracts | undefined = extra?.contractAudit || stage.outputFormatVersion || stage.semanticReferences?.length || stage.agentInterface || stage.summary || stage.tags?.length
          ? {
            checkDraftPackage: Boolean(extra?.contractAudit),
            ...(extra?.models ? { models: extra.models } : {}),
            ...(stage.outputFormatVersion ? { outputFormatVersion: stage.outputFormatVersion } : {}),
            ...(stage.summary ? { summary: stage.summary } : {}),
            ...(stage.tags ? { tags: stage.tags } : {}),
            ...(stage.semanticReferences ? { semanticReferences: stage.semanticReferences } : {}),
            ...(stage.agentInterface ? { agentInterface: stage.agentInterface } : {}),
          }
          : undefined;
        const input = target.baseId ? { ...code, checks: spec.checks, requiredActions: spec.requiredActions } : { ...code, ...spec };
        // Revision input contains patches. Persist the exact source Chrome verified,
        // without copying it into the conversation or applying the edits twice.
        let rawCode: Record<string, unknown> = code;
        const writer = target.baseId ? reviseAuthoredComponentTool(target.baseId, read, spec, stage.presentation, stage.returnPaths, contracts,
          verified => { rawCode = verified; }) :
          stage.presentation ? createAuthoredComponentTool(true, stage.presentation, stage.returnPaths, contracts) : core;
        const result = await writer.execute({ ...call, input: json(input) }, ctx);
        if (audit && result.kind === 'completed' && result.outcome === 'error' &&
          (result.summary.startsWith('成品未通过浏览器验收') || result.summary.startsWith('作品契约校验失败'))) {
          const id = call.toolCallId;
          return errored(result.summary + '\n请直接调用 build_course_component 自行修正，mode=repair，designId=' + designId + '，draftId=' + id +
            '。这份失败稿已保留此前修改，只提交本次 edits；作品契约有误时提交完整 work（shape 和 initial），只改契约时 edits=[]。沿用教师已确认的方案。',
            json({componentDraft:true,designId,...lineage,...(assembledSource ? {source:assembledSource} : {})}));
        }
        if (result.kind !== 'completed' || result.outcome !== 'success') return result;
        let libraryDraft: SavedDraft | undefined;
        if (extra?.onSavedComponent) {
          const parsedBundle = componentImportSchema.safeParse((result.data as { bundle?: unknown } | undefined)?.bundle);
          if (parsedBundle.success) {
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
              ...(latest?.saved ? { previous: latest.saved } : {}),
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
        const storageNote = extra?.onSavedComponent && !libraryDraft
          ? ' 未能自动保存到组件库。保留当前预览并告知教师，勿重复制作。' : '';
        const next = audit ? ' 预览已就绪。核对实屏和验收结果，若无具体缺陷，本步直接简述交付，不再读源码或重复制作。若确需修正页面，保留数据与验收，仅用 mode=repair，designId=' + designId + '，draftId=' + call.toolCallId + '。' : '';
        return { ...result, summary: result.summary + storageNote + next,
          data: { ...json(result.data), designId, ...lineage, ...(libraryDraft ? { libraryDraft } : {}), ...(assembledSource ? { source: assembledSource } : {}) } };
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
