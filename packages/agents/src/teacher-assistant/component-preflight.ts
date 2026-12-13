import { z } from 'zod';
import {
  resolveStateShapePath,
  type ComponentAgentInterface,
  type ComponentSemanticReference,
  type StateShape,
} from '@xunjie/contracts/components';
import { componentCoverageSchema, componentPresentationSchema, type ComponentReturnPath } from '@xunjie/contracts/course-component-design';
import { type AuthoredDesign, isAssertion, returnObservations } from './component-browser.js';

type Checks = AuthoredDesign['checks'];
export function targetIds(checks: Checks) {
  return [...new Set(checks.flatMap(c => c.steps.flatMap(s => 'to' in s ? [s.target, s.to] : [s.target])))];
}

export function mergeScenarios(previous: Checks, proposed: Checks, retire: { name: string; reason: string }[]) {
  const retained = new Map(previous.map(c => [c.name, c]));
  for (const item of retire) {
    if (!retained.delete(item.name)) throw new Error('要移除的原情景不存在：' + item.name);
  }
  for (const item of proposed) retained.set(item.name, item);
  if (retained.size > 6) throw new Error('保留原验收后超出 6 个情景。同名可更新；合并或移除原情景请用 retireScenarios 写明原名与原因。原情景：' + previous.map(c => c.name).join('、'));
  return [...retained.values()];
}

export function preflight(checks: Checks, required: NonNullable<AuthoredDesign['requiredActions']>,
  coverage: z.infer<typeof componentCoverageSchema>, visual: z.infer<typeof componentPresentationSchema>,
  existingTargets: string[] = [], intentionalTargets: string[] = [], returnPaths:ComponentReturnPath[] = []) {
  const errors: string[] = [];
  if (visual.walkthrough) {
    const {scenario, middleStep} = visual.walkthrough;
    const steps = checks.find(check => check.name === scenario)?.steps;
    const candidates = steps?.flatMap((step, i) => isAssertion(step) && steps.slice(0,i).some(s => !isAssertion(s))
      && steps.slice(i+1).some(s => !isAssertion(s)) ? [i + 1] : []) ?? [];
    const hint = candidates.length ? '可选步号：' + candidates.join('、') + '。' : '本情景没有中途反馈，请省略 middleStep。';
    if (!steps?.some(step => !isAssertion(step))) errors.push('walkthrough.scenario 需指向含学生操作的核心情景。');
    else if (middleStep === undefined && candidates.length)
      errors.push('该情景有中途反馈，请用 walkthrough.middleStep 标记要审看的中间结果。' + hint);
    else if (middleStep !== undefined && !candidates.includes(middleStep))
      errors.push('walkthrough.middleStep 需指向首次操作之后、下一次操作之前的一条中间结果断言（从 1 数起）。' + hint);
  }
  for (const [part, names] of Object.entries(coverage)) {
    for (const name of Array.isArray(names) ? names : [names]) {
      const scenario = checks.find(c => c.name === name);
      if (!scenario?.steps.some(s => !isAssertion(s))) errors.push('coverage.' + part + ' 需引用含学生实际操作与结果的情景全名「' + name + '」。');
    }
  }
  if (visual.materialId === visual.entryId) errors.push('分别标记主要材料与起步控件，可以是有包含关系的两个元素。');
  if (!checks.some(c => c.steps.some(s => !isAssertion(s) && s.target === visual.entryId)))
    errors.push('起步控件 #' + visual.entryId + ' 需要出现在实际操作步骤里。');
  for (const id of [...new Set([...targetIds(checks), visual.materialId, visual.entryId])]) {
    if (existingTargets.includes(id) || intentionalTargets.includes(id)) continue;
    const similar = existingTargets.filter(old => old.endsWith('-' + id) || id.endsWith('-' + old));
    if (similar.length) errors.push('原作品使用 ' + similar.map(old => '#' + old).join(' / ') + '，请核对 #' + id + '。确需另设此元素可在 newTargetIds 声明。');
  }
  let observesDrag = false;
  for (const c of checks) {
    if (!isAssertion(c.steps.at(-1)!)) errors.push('「' + c.name + '」需要以可见结果收尾。');
    const disabled = new Set<string>(), hidden = new Set<string>();
    for (const [i, s] of c.steps.entries()) {
      if (isAssertion(s)) {
        if (s.action === 'enabled') { if (s.value) disabled.delete(s.target); else disabled.add(s.target); }
        if (s.action === 'hidden') hidden.add(s.target); else hidden.delete(s.target);
        continue;
      }
      const blocked = hidden.has(s.target) || (disabled.has(s.target) && ['click','fill'].includes(s.action));
      if (blocked || (s.action === 'drag' && hidden.has(s.to)))
        errors.push('「' + c.name + '」第 ' + (i + 1) + ' 步 ' + s.action + ' #' + s.target + ' 与刚断言的禁用或隐藏状态矛盾。验证不可用可止于断言，或先执行能解除该状态的操作。');
      disabled.clear(); hidden.clear();
      if (s.action === 'drag') {
        const next = c.steps[i + 1];
        if (next && isAssertion(next)) observesDrag = true;
        else if (visual.walkthrough)
          errors.push('「' + c.name + '」第 ' + (i + 1) + ' 步拖放 #' + s.target + ' 后请先核对落点或读数，再进行下一次操作。');
      }
    }
  }
  if (required.includes('drag') && !observesDrag) errors.push('至少一处有效拖放要在下一次输入前直接核对落点或结果。');
  for (const path of returnPaths) {
    const c = checks.find(c=>c.name===path.scenario);
    if (!c || !returnObservations(c.steps,path.target).length) {
      const observed = c?.steps.flatMap((s,i) => isAssertion(s) && s.target === path.target ? [i + 1] : []);
      errors.push('「' + path.promise + '」需在「' + path.scenario + '」对 #' + path.target + ' 观察原态、操作后改变态、再次操作后恢复同一原态。' +
        (observed ? '已有断言步号：' + (observed.join('、') || '无') + '。首尾断言字段和值须完全相同。' : '请核对情景全名。'));
    }
  }
  if (errors.length) throw new Error('写页面前请修正详细设计：\n' + [...new Set(errors)].slice(0,8).join('\n'));
}

export function preflightContracts(options: {
  stateShape?: StateShape;
  operations?: readonly string[];
  semanticReferences?: readonly ComponentSemanticReference[];
  agentInterface?: ComponentAgentInterface;
}) {
  const errors: string[] = [];
  const declaredOps = new Set(options.operations ?? []);

  for (const [index, ref] of (options.semanticReferences ?? []).entries()) {
    if (ref.kind === 'state-objects') {
      if (!options.stateShape) {
        errors.push(`semanticReferences[${index}] 使用 state-objects，需先在 work 中声明 stateShape。`);
        continue;
      }
      const listNode = resolveStateShapePath(options.stateShape, ref.listPath);
      if (!listNode || listNode.type !== 'array' || listNode.items.type !== 'object') {
        errors.push(`semanticReferences[${index}].listPath="${ref.listPath}" 在 stateShape 中不是对象数组。`);
        continue;
      }
      const itemProps = listNode.items.properties;
      for (const field of [ref.idField, ref.titleField, ...ref.summaryFields]) {
        if (!Object.hasOwn(itemProps, field)) {
          errors.push(`semanticReferences[${index}] 引用的字段 ${field} 不存在于 ${ref.listPath} 元素结构中。`);
        }
      }
    } else if (ref.kind === 'observation-records' && !declaredOps.has(ref.operationId)) {
      errors.push(`semanticReferences[${index}].operationId="${ref.operationId}" 未在组件操作中声明。`);
    }
  }

  const iface = options.agentInterface;
  if (iface) {
    for (const view of iface.stateViews ?? []) {
      for (const field of view.fields) {
        if (!options.stateShape || !resolveStateShapePath(options.stateShape, field.path)) {
          errors.push(`agentInterface.stateViews[${view.viewId}] 字段路径 "${field.path}" 不在 stateShape 中。`);
        }
      }
    }
    for (const view of iface.observationViews ?? []) {
      for (const opId of view.operationIds) {
        if (!declaredOps.has(opId)) {
          errors.push(`agentInterface.observationViews[${view.viewId}] 引用了未声明的操作 "${opId}"。`);
        }
      }
    }
    for (const op of iface.exposedOperations ?? []) {
      if (!declaredOps.has(op.operationId)) {
        errors.push(`agentInterface.exposedOperations 引用了未声明的操作 "${op.operationId}"。`);
      }
    }
  }

  if (errors.length) {
    throw new Error('写页面前请修正组件语义引用或 Agent 暴露契约：\n' + [...new Set(errors)].slice(0, 8).join('\n'));
  }
}
