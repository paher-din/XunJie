import { z } from 'zod';

const id = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const label = z.string().trim().min(1).max(100);
const sentence = z.string().trim().min(1).max(400);
const value = z.union([z.number(), z.string().max(400)]);
const values = z.record(id, value);
const order = z.enum(['msb-first', 'lsb-first']);
const width = z.number().int().min(1).max(16);
const bits = { kind: z.literal('bits'), width, order };
const quantity = { kind: z.literal('number'), unit: label.optional() };
const input = z.discriminatedUnion('kind', [
  z.strictObject({ id, label, ...bits, initial: z.number().int().nonnegative() }),
  z.strictObject({ id, label, ...quantity, initial: z.number(), min: z.number(), max: z.number() }),
  z.strictObject({ id, label, kind: z.literal('choice'), initial: id.nullable(),
    options: z.array(z.strictObject({ id, label })).min(2).max(8) }),
]);
const output = z.discriminatedUnion('kind', [
  z.strictObject({ id, label, kind: z.literal('reading'), word: id, mode: id }),
  z.strictObject({ id, label, kind: z.literal('quantity'), formula: sentence, unit: label.optional() }),
  z.strictObject({ id, label, kind: z.literal('feedback'), choice: id, responses: z.record(id, sentence) }),
]);
// A snapshot contains source output ports. Each one binds to exactly one declared component input.
const port = z.discriminatedUnion('kind', [
  z.strictObject({ id, to: id, ...bits }),
  z.strictObject({ id, to: id, ...quantity }),
  z.strictObject({ id, to: id, kind: z.literal('choice'), options: z.array(id).min(2).max(8) }),
]);
export const courseComponentDesignSchema = z.strictObject({
  title: label, goal: sentence, instruction: sentence,
  material: z.strictObject({ label, text: z.string().trim().min(1).max(2500), source: label.optional() }).optional(),
  inputs: z.array(input).min(1).max(8), outputs: z.array(output).min(1).max(6),
  contrast: z.strictObject({ input: id, output: id, before: id, after: id, effect: z.enum(['changes', 'holds']) }),
  checks: z.array(z.strictObject({ id, inputs: values, expected: values })).min(2).max(48),
  snapshot: z.strictObject({ source: label, timing: label, ports: z.array(port).min(1).max(8),
    frames: z.array(z.strictObject({ label, values })).min(1).max(16) }).optional(),
});
export type CourseComponentDesign = z.infer<typeof courseComponentDesignSchema>;
export type CourseInput = CourseComponentDesign['inputs'][number];
export type CourseOutput = CourseComponentDesign['outputs'][number];
export type CourseValues = Record<string, number | string | null>;
export const courseBrowserReviewSchema = z.object({
  goal: z.string(), widths: z.array(z.number()), cases: z.array(z.object({
    name: z.string(), actions: z.number().int(), drags: z.number().int(), assertions: z.number().int(),
    verifiedDrags: z.number().int().nonnegative().optional(),
  })), returnPaths:z.array(label).optional(), presentation: z.array(z.object({ width: z.number(), entryWidth: z.number(), entryHeight: z.number(),
    contrastSamples:z.number().int().nonnegative(), minContrast:z.number().nullable() })).optional(),
});
export type CourseBrowserReview = z.infer<typeof courseBrowserReviewSchema>;
export function supportsCourseComponentPlanning(version: string) {
  return Number(version.split('.')[0]) >= 5;
}
export function supportsComponentDesignAudit(version: string) {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > 5 || (major === 5 && minor >= 1);
}
export function requiresComponentReturnReview(version: string) {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
  return major > 5 || (major === 5 && (minor > 1 || (minor === 1 && patch >= 1)));
}
export function supportsComponentContracts(version: string) {
  return Number(version.split('.')[0]) >= 6;
}
const planLine = z.string().trim().min(1).max(175);
export const componentPlanSchema = z.strictObject({
  title: label, goal: planLine, activity: planLine, feedback: planLine, evidence: planLine,
  // The teacher's non-negotiables (keyboard use, data export, performance, presets) do not fit
  // in one plan line each. They travel beside the four-line summary and must survive into detail.
  constraints: z.array(sentence).max(8).optional(),
});
export const componentLayoutSchema = z.strictObject({
  materials: sentence, layout: sentence, narrowLayout: sentence, interaction: sentence,
});
const scenarioNames = z.union([label, z.array(label).min(1).max(6)]);
export const componentCoverageSchema = z.strictObject({
  activity: scenarioNames, feedback: scenarioNames, evidence: scenarioNames,
}).describe('对应学生操作、反馈时机、达成依据的情景全名。复合要求用情景名数组列全，可复用同一情景。');
export const componentElementId = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
export const componentReturnPaths = z.array(z.strictObject({promise:label, scenario:label, target:componentElementId})).max(6)
  .describe('逐项列出教师约定的可逆功能、验证它的情景名及状态元素。无可逆承诺可填 []。同一元素先断言原态，再操作、验改变态、操作并重新断言原态。');
export type ComponentReturnPath = z.infer<typeof componentReturnPaths>[number];
export const componentPresentationSchema = z.strictObject({
  direction: sentence.describe('以哪份学科材料为视觉重点，用什么排版和对照关系引导第一次操作'),
  materialId: componentElementId.describe('首次打开即可见的主要学习材料的 id'),
  entryId: componentElementId.describe('学生起步就能使用、键盘可达且在情景中实际操作的控件 id'),
  walkthrough: z.strictObject({
    scenario: label.describe('用于实屏审稿的一个核心操作情景全名'),
    middleStep: z.number().int().min(1).max(47).optional().describe('多阶段活动指定中间状态对应的断言步号，从 1 数起，随后还需有新的学生操作'),
  }).optional(),
});
// The teacher-facing projection omits browser selectors and generated source.
export const componentStageViewSchema = z.discriminatedUnion('stage', [
  z.object({ stage: z.literal('plan'), plan: componentPlanSchema }),
  z.object({ stage: z.literal('detail'), title: label, goal: z.string().min(1).max(500),
    design: componentLayoutSchema, scenarios: z.array(label).min(1).max(6),
    direction: sentence.optional(), coverage: componentCoverageSchema.optional(),
    semanticReferencesCount: z.number().int().nonnegative().optional(),
    agentInterfaceSummary: z.string().max(400).optional() }),
]);
export function supportsCourseComponentRevisions(version: string) {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > 4 || (major === 4 && minor >= 1);
}
export type CourseFrame = { label: string; inputs: CourseValues };
export const courseComponentReviewSchema = z.object({ goal: sentence, action: label, observation: label,
  before: value, after: value, connections: z.array(z.string().max(80)).max(16), layout: z.array(z.string().max(512)).max(6).optional() });

// These pure functions are embedded with the same declarations in the portable browser document.
export function wordPlaces(width: number, order: 'msb-first' | 'lsb-first', signed: boolean) {
  return Array.from({ length: width }, (_, index) => {
    const bit = order === 'msb-first' ? width - index - 1 : index;
    return { bit, weight: (signed && bit === width - 1 ? -1 : 1) * 2 ** bit };
  });
}

export function calculateFormula(formula: string, numbers: ReadonlyMap<string, number>) {
  const stack: number[] = [];
  for (const token of formula.trim().split(/\s+/)) {
    if (numbers.has(token)) {
      const value = numbers.get(token)!;
      if (!Number.isFinite(value)) throw new Error('等待有效的数值输入：' + token);
      stack.push(value);
      continue;
    }
    if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(token)) { stack.push(Number(token)); continue; }
    if (stack.length < 2) throw new Error('算式缺少操作数或数值输入端口无效：' + token);
    const b = stack.pop()!, a = stack.pop()!;
    switch (token) {
      case '+': stack.push(a + b); break;
      case '-': stack.push(a - b); break;
      case '*': stack.push(a * b); break;
      case '/': stack.push(a / b); break;
      case '%': stack.push(a % b); break;
      case '&': stack.push(a & b); break;
      case '|': stack.push(a | b); break;
      case '^': stack.push(a ^ b); break;
      case '>>': stack.push(a >> b); break;
      case '<<': stack.push(a << b); break;
      case '<': stack.push(Number(a < b)); break;
      case '>': stack.push(Number(a > b)); break;
      case '=': stack.push(Number(a === b)); break;
      case 'min': stack.push(Math.min(a, b)); break;
      case 'max': stack.push(Math.max(a, b)); break;
      default: throw new Error('未知运算符或数值输入端口：' + token);
    }
  }
  if (stack.length !== 1 || !Number.isFinite(stack[0])) throw new Error('算式需要得到一个有限数值。');
  return stack[0]!;
}

export function evaluateCourseOutput(output: CourseOutput, inputs: CourseInput[], state: CourseValues,
  places: typeof wordPlaces, formula: typeof calculateFormula): string | number | null {
  if (output.kind === 'feedback') {
    const selected = state[output.choice];
    return typeof selected === 'string' ? output.responses[selected] ?? null : null;
  }
  if (output.kind === 'reading') {
    const word = inputs.find(input => input.id === output.word);
    const raw = state[output.word], mode = state[output.mode];
    if (word?.kind !== 'bits' || typeof raw !== 'number' || mode == null) return null;
    return places(word.width, word.order, mode === 'twos').reduce((sum, { bit, weight }) =>
      sum + ((raw >> bit) & 1) * weight, 0);
  }
  const numbers = new Map<string, number>();
  for (const input of inputs) {
    if (input.kind !== 'choice') numbers.set(input.id, typeof state[input.id] === 'number' ? Number(state[input.id]) : NaN);
  }
  return formula(output.formula, numbers);
}
