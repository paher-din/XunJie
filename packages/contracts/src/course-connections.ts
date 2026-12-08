import { z } from 'zod';

const id = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/);
const label = z.string().trim().min(1).max(64);
const text = z.string().trim().min(1).max(400);
const link = z.strictObject({ from: id, to: id });
const links = z.array(link).max(16);
const port = z.strictObject({ id, label, direction: z.enum(['in', 'out']), signal: id,
  lane: z.number().int().min(1).max(12).describe('同一水平轴取相同的行号，从 1 开始。') });
export const connectionDesignSchema = z.strictObject({
  title: label, goal: text, instruction: text,
  columns: z.array(z.strictObject({ label, nodes: z.array(z.strictObject({ id, label,
    ports: z.array(port).min(1).max(8) })).min(1).max(6) })).min(2).max(6),
  solution: links.min(1).describe('每个输入接收一个输出；这是检查时使用的目标连线。'),
  checks: z.array(z.strictObject({ links, expect: z.enum(['incomplete', 'incorrect', 'correct']) })).min(2).max(12),
});
export type ConnectionDesign = z.infer<typeof connectionDesignSchema>;
export type CourseLink = z.infer<typeof link>;

// Direction/type checks govern physical assembly. Grading the assembled work is a separate learner action.
export function gradeCourseConnections(solution: CourseLink[], actual: CourseLink[]) {
  const incoming = new Map(actual.map(edge => [edge.to, edge.from]));
  const missing: string[] = [], incorrect: string[] = [];
  for (const edge of solution) {
    if (!incoming.has(edge.to)) missing.push(edge.to);
    else if (incoming.get(edge.to) !== edge.from) incorrect.push(edge.to);
  }
  return { status: incorrect.length ? 'incorrect' : missing.length ? 'incomplete' : 'correct', incorrect, missing };
}

export function reviewConnectionDesign(design: ConnectionDesign) {
  const ports = new Map<string, ConnectionDesign['columns'][number]['nodes'][number]['ports'][number]>();
  const nodes = new Set<string>();
  for (const column of design.columns) {
    const occupied = new Set<number>();
    for (const node of column.nodes) {
      if (nodes.has(node.id)) throw new Error('对象标识重复：' + node.id);
      nodes.add(node.id);
      const slots = new Set<string>();
      const lanes = node.ports.map(port => port.lane);
      for (let lane = Math.min(...lanes); lane <= Math.max(...lanes); lane++) {
        if (occupied.has(lane)) throw new Error(column.label + ' 中两个对象占用了同一行。请调整 ' + node.label + ' 的行号。');
        occupied.add(lane);
      }
      for (const port of node.ports) {
        if (ports.has(port.id)) throw new Error('端口标识必须全局唯一：' + port.id);
        const slot = port.direction + ':' + port.lane;
        if (slots.has(slot)) throw new Error(node.label + ' 同侧的两个端口需要不同行号。');
        slots.add(slot); ports.set(port.id, port);
      }
    }
  }
  const inputs = [...ports.values()].filter(port => port.direction === 'in');
  function checkLinks(edges: CourseLink[]) {
    const destinations = new Set<string>();
    for (const edge of edges) {
      const source = ports.get(edge.from), sink = ports.get(edge.to);
      if (source?.direction !== 'out' || sink?.direction !== 'in') throw new Error(edge.from + ' → ' + edge.to + ' 必须从已有输出连接到已有输入。');
      if (source.signal !== sink.signal) throw new Error(edge.from + ' 与 ' + edge.to + ' 的信号类型不同。');
      if (destinations.has(edge.to)) throw new Error(edge.to + ' 同时有两个来源。');
      destinations.add(edge.to);
    }
  }
  checkLinks(design.solution);
  if (inputs.length !== design.solution.length) throw new Error('目标接线应覆盖每个输入端口。');
  for (const [index, check] of design.checks.entries()) {
    checkLinks(check.links);
    const result = gradeCourseConnections(design.solution, check.links);
    if (result.status !== check.expect) throw new Error('接线样例 ' + (index + 1) + ' 实际为 ' + result.status + '，预期为 ' + check.expect);
  }
  if (!design.checks.some(check => !check.links.length) || !design.checks.some(check => check.expect === 'correct'))
    throw new Error('请用初始空画布和全部接对的作品各做一次检查。');
  const alternatives = inputs.some(input => [...ports.values()].filter(p => p.direction === 'out' && p.signal === input.signal).length > 1);
  if (alternatives && !design.checks.some(check => check.links.length === inputs.length && check.expect === 'incorrect'))
    throw new Error('存在同类型的可错接输出。请补一个全部已连接、检查时才判错的样例。');
  return { goal: design.goal, action: '拖线、检查并改接', observation: '检查结果', before: '尚未连接', after: '全部接对',
    connections: design.solution.map(edge => edge.from + ' → ' + edge.to),
    layout: design.columns.map(column => column.label + ' · ' + column.nodes.map(node => node.label).join('、')) };
}
