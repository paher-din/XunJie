import { z } from 'zod';
import type { AgentToolCall } from '@xunjie/contracts/agent-runtime';
import type { AgentTool, ContextCapabilityGroup } from './ports.js';

export const loadCapabilities = 'load_capabilities';

/** Resolve model visibility from the current authorized set and completed receipts in this Turn. */
export function selectTools(tools: readonly AgentTool[], groups: readonly ContextCapabilityGroup[], calls: readonly AgentToolCall[]) {
  const names = new Set(tools.map(tool => tool.definition.name));
  const available = groups.filter(group => group.toolNames.some(name => names.has(name)));
  const successful = new Set(calls.flatMap(({ name, state, result }) =>
    state === 'closed' && result?.kind === 'completed' && result.outcome === 'success' ? [name] : []));
  const loaded = new Set(calls.flatMap(({ name, result }) => {
    if (name !== loadCapabilities || !successful.has(name) || result?.kind !== 'completed' || result.outcome !== 'success') return [];
    const data = result.data;
    const groups = data && typeof data === 'object' && !Array.isArray(data) ? data.groups : undefined;
    return Array.isArray(groups) ? groups.filter((id): id is string => typeof id === 'string') : [];
  }));
  const isVisible = (group: ContextCapabilityGroup) => group.eager || loaded.has(group.id)
    || group.afterTools?.some(name => successful.has(name));
  const pending = available.filter(group => !isVisible(group));
  if (!pending.length) return tools;

  const visible = new Set(available.filter(isVisible).flatMap(group => group.toolNames));
  const hidden = new Set(pending.flatMap(group => group.toolNames).filter(name => !visible.has(name)));
  const ids = pending.map(group => group.id);
  const args = z.strictObject({ groups: z.array(z.enum(ids)).min(1).max(ids.length) });
  const loader: AgentTool = {
    definition: { name: loadCapabilities,
      description: '需要以下能力时可以一次请求多个类别。获准能力在下一步可用。'
        + pending.map(group => `${group.id}：${group.description}`).join('；'),
      inputSchema: z.toJSONSchema(args, { target: 'draft-7' }) },
    supportsBackground: false,
    async execute(call) {
      const selected = args.safeParse(call.input);
      if (!selected.success) return { kind: 'completed', outcome: 'error', summary: '请选择当前列出的能力类别。' };
      const groups = [...new Set(selected.data.groups)];
      return { kind: 'completed', outcome: 'success', summary: '已准备能力：' + groups.join('、'), data: { groups } };
    },
  };
  return [...tools.filter(tool => !hidden.has(tool.definition.name)), loader];
}
