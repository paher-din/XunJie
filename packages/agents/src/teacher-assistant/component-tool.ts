import { createHash } from 'node:crypto';
import type { AgentTool } from '@xunjie/agent-runtime';
import { stateMismatch, componentImportSchema, validateStateShape, type ComponentAgentInterface, type ComponentSemanticReference } from '@xunjie/contracts/components';
import { calculateFormula as calculate, courseComponentDesignSchema, type CourseBrowserReview, type courseComponentReviewSchema } from '@xunjie/contracts/course-component-design';
import { connectionDesignSchema, reviewConnectionDesign } from '@xunjie/contracts/course-connections';
import { renderAuthoredComponent, renderConnectionComponent, renderCourseComponent } from '@xunjie/ui/course-component';
import { simulateComponentAgentRun } from '../workspace-assistant/tools/component-agent-interface.js';
import { validateForPublication } from '@xunjie/learning-space/component-presentation';
import { operationId } from '@xunjie/storage/identity';
import { z } from 'zod';
import { completed, errored, json } from '../capabilities/tool-support.js';
import { reviewCourseComponent } from './component-review.js';
import { authoredComponentSchema, verifyAuthoredComponent, type AuthoredDesign, type ComponentPresentation } from './component-browser.js';
import type { ComponentReturnPath } from '@xunjie/contracts/course-component-design';
import { applyComponentEdits, componentExcerpt, componentRevisionSchema, readComponentDesign, type ReadComponentCall } from './component-revision.js';

const label = z.string().trim().min(1).max(100);
const id = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const base = { id, label, initial: z.number().finite() };
const controls = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('bits'), ...base, width: z.number().int().min(1).max(16),
    signedBy: id.optional().describe('可选，值为 1 时最高位显示负位权的选择控件 ID') }),
  z.strictObject({ kind: z.literal('choice'), ...base,
    options: z.array(z.strictObject({ label, value: z.number() })).min(2).max(12) }),
  z.strictObject({ kind: z.literal('number'), ...base, min: z.number(), max: z.number() }),
]);
const spec = z.strictObject({ title: label, instruction: z.string().trim().min(1).max(500),
  controls: z.array(controls).min(1).max(12),
  outputs: z.array(z.strictObject({ label, formula: z.string().min(1).max(400)
    .describe('空格分隔的后缀表达式：数字、输入 ID、二元 + - * / % & | ^ >> << < > = min max') })).min(1).max(12),
  checks: z.array(z.strictObject({ inputs: z.array(z.number()).min(1).max(12),
    expected: z.array(z.number()).min(1).max(12) })).min(1).max(24) });
type Spec = z.infer<typeof spec>;

function accepts(control: Spec['controls'][number], value: number) {
  if (control.kind === 'choice') return control.options.some(item => item.value === value);
  if (control.kind === 'bits') return Number.isInteger(value) && value >= 0 && value < 2 ** control.width;
  return value >= control.min && value <= control.max;
}

function checkSpec(input: Spec) {
  const ids = new Set(input.controls.map(control => control.id));
  if (ids.size !== input.controls.length) throw new Error('输入标识必须唯一。');
  for (const control of input.controls) {
    if (!accepts(control, control.initial)) throw new Error(control.label + ' 的初值超出范围。');
    if (control.kind === 'choice' && new Set(control.options.map(item => item.value)).size !== control.options.length)
      throw new Error(control.label + ' 含有重复的选项值。');
    if (control.kind === 'bits' && control.signedBy && !input.controls.some(item => item.id === control.signedBy &&
      item.kind === 'choice' && item.options.some(option => option.value === 1)))
      throw new Error(control.label + ' 的位权模式需要引用有效选项。');
  }
  const evaluate = (values: number[]) => {
    const inputs = new Map(input.controls.map((control, i) => [control.id, values[i]!]));
    return input.outputs.map(output => calculate(output.formula, inputs));
  };
  evaluate(input.controls.map(control => control.initial));
  for (const [index, check] of input.checks.entries()) {
    if (check.inputs.length !== ids.size || check.expected.length !== input.outputs.length ||
      check.inputs.some((value, i) => !accepts(input.controls[i]!, value))) throw new Error('样例的输入或输出与控件不匹配。');
    const actual = evaluate(check.inputs);
    if (actual.some((value, i) => Math.abs(value - check.expected[i]!) > 1e-9))
      throw new Error('样例 ' + (index + 1) + ' 预期 ' + check.expected.join(', ') + '，计算得到 ' + actual.join(', '));
  }
}

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

function componentHtml(input: Spec) {
  const fields = input.controls.map(control => {
    const name = escape(control.label);
    if (control.kind === 'number') return '<label>' + name + '<input data-input="' + control.id +
      '" type="number" step="any" min="' + control.min + '" max="' + control.max + '" value="' + control.initial + '"></label>';
    const options = control.kind === 'choice' ? control.options.map(option =>
      '<button data-value="' + option.value + '">' + escape(option.label) + '</button>') :
      Array.from({ length: control.width }, (_, i) => '<span><button data-bit="' + (control.width - i - 1) +
        '" aria-label="第 ' + (control.width - i) + ' 位"></button><small></small></span>');
    return '<fieldset data-input="' + control.id + '"><legend>' + name + '</legend><div>' + options.join('') + '</div></fieldset>';
  });
  const data = JSON.stringify({ controls: input.controls, outputs: input.outputs }).replaceAll('<', '\\u003c');
  const script = `
    const spec = ${data};
    const calculate = ${calculate.toString()};
    const values = new Map(spec.controls.map(control => [control.id, control.initial]));
    const fieldFor = control => document.querySelector('[data-input="' + control.id + '"]');

    function render() {
      for (const control of spec.controls) {
        for (const button of fieldFor(control).querySelectorAll('button')) {
          if (control.kind === 'bits') {
            const bit = Number(button.dataset.bit);
            const weight = 2 ** bit;
            const on = (values.get(control.id) & weight) !== 0;
            button.textContent = on ? '1' : '0';
            button.setAttribute('aria-pressed', String(on));
            const signed = bit === control.width - 1 && values.get(control.signedBy) === 1;
            button.nextElementSibling.textContent = (signed ? '−' : '+') + weight;
          } else {
            button.setAttribute('aria-pressed', String(values.get(control.id) === Number(button.dataset.value)));
          }
        }
      }
      document.querySelectorAll('output').forEach((output, index) => {
        try {
          output.value = [...values.values()].every(Number.isFinite)
            ? String(calculate(spec.outputs[index].formula, values)).replace(/^-/, '−') : '—';
        } catch { output.value = '—'; }
      });
    }

    for (const control of spec.controls) {
      const field = fieldFor(control);
      if (control.kind === 'number') {
        field.oninput = () => {
          values.set(control.id, field.validity.valid ? field.valueAsNumber : NaN);
          render();
        };
      } else {
        for (const button of field.querySelectorAll('button')) {
          button.onclick = () => {
            const value = control.kind === 'bits'
              ? values.get(control.id) ^ (1 << Number(button.dataset.bit)) : Number(button.dataset.value);
            values.set(control.id, value);
            render();
          };
        }
      }
    }
    render();
    window.addEventListener('message', event => {
      const message = event.data, port = event.ports[0];
      if (event.source !== parent || !port || message?.method !== 'host.initialize' || message.hostApiVersion !== 1) return;
      port.postMessage({ method: 'component.ready', hostApiVersion: 1, connectionId: message.connectionId,
        instanceId: message.instanceId, messageId: crypto.randomUUID(), payload: {} });
    });`;
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
    '<title>' + escape(input.title) + '</title><style>:root{color-scheme:light dark;font:15px/1.5 system-ui,sans-serif;color:CanvasText;background:Canvas}' +
    'main{max-width:48rem;margin:auto;padding:16px}h1{font:600 1.35rem/1.4 serif;margin:0}p{margin:6px 0 18px}fieldset,label{border:0;padding:0;margin:14px 0;display:block}' +
    'fieldset div{display:flex;gap:6px;flex-wrap:wrap}legend{padding:0;margin-bottom:5px}button,input{font:inherit;padding:5px 12px;border-radius:8px;border:1px solid GrayText;background:Canvas;color:CanvasText}' +
    'button{cursor:pointer;min-width:2.4em}button[aria-pressed=true]{color:HighlightText;background:Highlight;border-color:Highlight}small{display:block;text-align:center;font-variant-numeric:tabular-nums}' +
    'input{display:block;max-width:100%;box-sizing:border-box}dl{border-top:1px solid GrayText;padding-top:10px}dd{margin:0;font:600 1.5rem/1.5 ui-monospace,monospace}</style>' +
    '<main><h1>' + escape(input.title) + '</h1><p>' + escape(input.instruction) + '</p>' + fields.join('') +
    '<dl>' + input.outputs.map(output => '<dt>' + escape(output.label) + '</dt><dd><output></output></dd>').join('') +
    '</dl></main><script>' + script + '</script></html>';
}

// A turn pinned to the 2.x package keeps its original input format and offline view.
export const legacyCourseComponentTool: AgentTool = {
  definition: { name: 'build_course_component', description: '制作并校验一个可在教师对话内运行、导出的课程组件。控件、输出算式和验收样例由教学需求决定。修订时传入完整新设计。',
    inputSchema: { ...z.toJSONSchema(spec, { io: 'input' }), type: 'object' } },
  supportsBackground: false,
  async execute(call, context) {
    await context.assertActive();
    const parsed = spec.safeParse(call.input);
    if (!parsed.success) return errored('组件定义有误：' + parsed.error.issues[0]?.path.join('.'));
    try { checkSpec(parsed.data); }
    catch (error) { return errored(error instanceof Error ? error.message : '组件样例未通过。'); }
    return buildResult(call.toolCallId, parsed.data.title, componentHtml(parsed.data), parsed.data.checks.length);
  },
};

export interface ComponentBuildContracts {
  checkPresentation?: boolean;
  outputFormatVersion?: 1 | 4;
  summary?: string;
  tags?: string[];
  semanticReferences?: ComponentSemanticReference[];
  agentInterface?: ComponentAgentInterface;
}

function buildResult(callId: string, title: string, document: string, checksPassed: number,
  review?: z.infer<typeof courseComponentReviewSchema>, browserReview?: CourseBrowserReview, revisedFrom?: string,
  work?: AuthoredDesign['work'], contracts?: ComponentBuildContracts) {
  const html = Buffer.from(document, 'utf8');
  const digest = createHash('sha256').update(html).digest('hex');
  const useV4 = contracts?.outputFormatVersion === 4 || !!contracts?.semanticReferences?.length || !!contracts?.agentInterface;
  const manifest = useV4
    ? {
      formatVersion: 4 as const,
      hostApiVersion: 1 as const,
      preparationProtocolVersion: 2 as const,
      componentId: operationId('course-component:' + callId),
      version: 1,
      title,
      entry: { resourceId: operationId('component-html:' + digest), sha256: digest, mediaType: 'text/html' as const, byteLength: html.byteLength },
      requiredCapabilities: work ? ['workspace.read' as const, 'workspace.change' as const] : [],
      stateVersion: 1,
      stateShape: work?.shape ?? { type: 'object', properties: {} },
      initialState: work ? work.initial : {},
      ...(contracts?.summary || contracts?.tags?.length ? { meta: {
        ...(contracts.summary ? { summary: contracts.summary } : {}),
        ...(contracts.tags?.length ? { tags: contracts.tags } : {}),
      } } : {}),
      ...(contracts?.semanticReferences?.length ? { semanticReferences: contracts.semanticReferences } : {}),
      ...(contracts?.agentInterface ? { agentInterface: contracts.agentInterface } : {}),
    }
    : {
      formatVersion: 1 as const,
      hostApiVersion: 1 as const,
      componentId: operationId('course-component:' + callId),
      version: 1,
      title,
      entry: { resourceId: operationId('component-html:' + digest), sha256: digest, mediaType: 'text/html' as const, byteLength: html.byteLength },
      requiredCapabilities: work ? ['workspace.read' as const, 'workspace.change' as const] : [],
      stateVersion: 1,
      stateShape: work?.shape ?? { type: 'object', properties: {} },
      initialState: work ? work.initial : {},
    };
  const bundle = componentImportSchema.parse({ requestId: operationId('component-import:' + callId), manifest, contentBase64: html.toString('base64') });
  const verified = browserReview ? 'Chrome 已在 ' + browserReview.widths.join(' / ') + ' px 实操通过 ' + checksPassed + ' 个情景'
    : '通过 ' + checksPassed + ' 个样例';
  return completed('已制作「' + title + '」，' + verified + '。教师可在本条回复中打开预览。',
    json({ bundle, checksPassed, ...(review ? { review } : {}), ...(browserReview ? { browserReview } : {}), ...(revisedFrom ? { revisedFrom } : {}) }));
}

async function finishAuthored(callId: string, design: AuthoredDesign, context: Parameters<AgentTool['execute']>[1],
  options: { requireDragEvidence: boolean; revisedFrom?: string; presentation?: ComponentPresentation | undefined;
    returnPaths?: ComponentReturnPath[] | undefined; contracts?: ComponentBuildContracts | undefined }) {
  if (design.work) {
    try {
      const shape = validateStateShape(design.work.shape, 0, 'work.shape');
      const issue = stateMismatch(shape, design.work.initial, 'work.initial');
      if (issue) return errored('作品契约校验失败：' + issue);
    } catch (error) {
      return errored('作品契约校验失败：' + (error instanceof Error ? error.message : '请核对 work.shape'));
    }
  }
  try {
    const document = renderAuthoredComponent(design);
    const receipt = await verifyAuthoredComponent(document, design, context.signal, options.requireDragEvidence, options.presentation,options.returnPaths);
    await context.assertActive();
    const result = buildResult(callId, design.title, document, receipt.cases.length, undefined, receipt, options.revisedFrom, design.work, options.contracts);
    if (options.contracts?.checkPresentation) {
      const report = await validateForPublication(z.object({ bundle: componentImportSchema }).parse(result.data).bundle, { simulateAgent: simulateComponentAgentRun });
      if (!report.valid) throw new Error(report.errors.map(issue => issue.message).join(" "));
    }
    return result;
  } catch (error) {
    if (context.signal.aborted) throw error;
    return errored('成品未通过浏览器验收：' + (error instanceof Error ? error.message.slice(0,options.presentation ? 1900 : 650) : '未完成。'));
  }
}

const declaredActionsSchema = authoredComponentSchema.required({ requiredActions: true });
export function createAuthoredComponentTool(requireActions: boolean, presentation?: ComponentPresentation, returnPaths?: ComponentReturnPath[], contracts?: ComponentBuildContracts): AgentTool {
  const schema = requireActions ? declaredActionsSchema : authoredComponentSchema;
  return {
    definition: { name: 'build_course_component', description: '本轮先读 course-component-design 和 component-design-review 两份插件 Skill，再编写页面与学生验收步骤。宿主在桌面及窄屏 Chrome 实测，成功返回同一文件的预览。',
      inputSchema: { ...z.toJSONSchema(schema, { io:'input' }), type:'object' } },
    supportsBackground: false, timeoutPolicy: 'business',
    async execute(call, context) {
      await context.assertActive();
      const parsed = schema.safeParse(call.input);
      if (!parsed.success) return errored('制作参数有误：' + parsed.error.issues.slice(0,5).map(i => i.path.join('.') + ' ' + i.message).join('；'));
      return finishAuthored(call.toolCallId, parsed.data, context, { requireDragEvidence: requireActions, presentation, returnPaths, contracts });
    },
  };
}
export const buildAuthoredComponentTool = createAuthoredComponentTool(false);

export function reviseAuthoredComponentTool(selectedId: string, read: ReadComponentCall,
  approved?: Pick<AuthoredDesign, 'title' | 'goal'>, presentation?: ComponentPresentation, returnPaths?: ComponentReturnPath[], contracts?: ComponentBuildContracts): AgentTool {
  return {
    definition: { name: 'build_course_component', description: '本轮先读 course-component-design 和 component-design-review 两份插件 Skill。教师已指定一版作品。read 读取字段，find 定位原文，offset 续读。edit 用唯一的 before、after 定点替换，默认沿用原验收，通过后交付新版。',
      inputSchema: { ...z.toJSONSchema(componentRevisionSchema, { io: 'input' }), type: 'object' } },
    supportsBackground: false, timeoutPolicy: 'business',
    async execute(call, context) {
      await context.assertActive();
      const parsed = componentRevisionSchema.safeParse(call.input);
      if (!parsed.success) return errored('修订参数有误：' + parsed.error.issues.map(issue => issue.path.join('.') + ' ' + issue.message).join('；').slice(0,500));
      try {
        const base = await readComponentDesign(selectedId, read, context.signal);
        const request = parsed.data;
        if (request.mode === 'edit') {
          const next = applyComponentEdits(base, request);
          if (approved && (next.title !== approved.title || next.goal !== approved.goal))
            return errored('请使修订后的 title 和 goal 与详细设计一致。' + JSON.stringify({ title: approved.title, goal: approved.goal }));
          return await finishAuthored(call.toolCallId, next, context, { requireDragEvidence: true, revisedFrom: selectedId, presentation, returnPaths, contracts });
        }
        const field = base[request.field], text = typeof field === 'string' ? field : JSON.stringify(field ?? []);
        const match = request.find ? text.indexOf(request.find, request.offset ?? 0) : (request.offset ?? 0);
        if (match < 0 || match > text.length) return errored('该字段未找到原文或已读到结尾。');
        const offset = request.find ? Math.max(0, match - 100) : match;
        return completed(componentExcerpt(text,offset,{field:request.field}));
      } catch (error) {
        if (context.signal.aborted) throw error;
        return errored(error instanceof Error ? error.message.slice(0,600) : '无法读取所选作品。');
      }
    },
  };
}

export const buildCourseComponentTool: AgentTool = {
  definition: { name: 'build_course_component', description: '按教学目标、对照样例和具名端口制作可预览、可导出的组件。先读插件的设计和审查 Skill，按需读取相应制作参数示例。',
    inputSchema: { ...z.toJSONSchema(courseComponentDesignSchema, { io: 'input', reused: 'ref' }), type: 'object' } },
  supportsBackground: false,
  async execute(call, context) {
    await context.assertActive();
    const parsed = courseComponentDesignSchema.safeParse(call.input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return errored('组件定义有误 ' + issue?.path.join('.') + '：' + issue?.message);
    }
    try {
      const { frames, review } = reviewCourseComponent(parsed.data);
      return buildResult(call.toolCallId, parsed.data.title, renderCourseComponent(parsed.data, frames), parsed.data.checks.length, review);
    } catch (error) { return errored(error instanceof Error ? error.message : '组件设计校验失败。'); }
  },
};

export const buildConnectionComponentTool: AgentTool = {
  definition: { name: 'build_connection_component', description: '制作可真实拖拽、拆线、改接和手动检查的教学画布。自行设计分列、对象、端口行、信号类型、目标接线和对照。端口 ID 全局唯一。',
    inputSchema: { ...z.toJSONSchema(connectionDesignSchema, { io: 'input', reused: 'ref' }), type: 'object' } },
  supportsBackground: false,
  async execute(call, context) {
    await context.assertActive();
    const parsed = connectionDesignSchema.safeParse(call.input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return errored('接线定义有误 ' + issue?.path.join('.') + '：' + issue?.message);
    }
    try {
      const review = reviewConnectionDesign(parsed.data);
      return buildResult(call.toolCallId, parsed.data.title, renderConnectionComponent(parsed.data), parsed.data.checks.length, review);
    } catch (error) { return errored(error instanceof Error ? error.message : '接线设计校验失败。'); }
  },
};
