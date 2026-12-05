import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import { pluginIdSchema, pluginVersionSchema, type PluginReference } from '@xunjie/contracts/agent-plugins';
import { builtinTaskDesignSkill } from '@xunjie/contracts/agent-skills';
import type { AgentTool, ScenarioInput } from '@xunjie/agent-runtime';
import { assemblePluginTools, validatePluginPackage, type AgentPluginStore, type InstalledPlugin, type TurnPlugins } from './agent-plugins.js';

export const activatePluginToolName = 'activate_plugin';
const builtInId = 'teacher-task-design';
const readOnlyTools = new Set(['read_course_task', 'read_design_material', 'read_course_release_result',
  'list_materials', 'read_personal_material', 'read_pdf_text', 'read_plugin_info']);
const activationArgs = z.strictObject({ pluginId: pluginIdSchema });
const activationSchema = z.strictObject({ inputId: z.uuid(), pluginId: pluginIdSchema, version: pluginVersionSchema,
  digest: z.string().regex(/^[a-f0-9]{64}$/), source: z.enum(['builtin', 'local']), once: z.literal(true).optional() });
type Activation = z.infer<typeof activationSchema>;
type Candidate = Omit<Activation, 'inputId'> & { name: string; description: string };

let builtin: Promise<InstalledPlugin> | undefined;
function loadBuiltin() {
  builtin ??= (async () => {
    const paths = ['plugin.json', 'skills/project-lesson-design/SKILL.md',
      'skills/project-lesson-design/references/alu-task-example.md'];
    const packaged = new URL('./builtin-plugins/teacher-task-design/', import.meta.url);
    const source = new URL('../../../plugins/teacher-task-design/', import.meta.url);
    let base = packaged;
    let manifest: string;
    try { manifest = await readFile(new URL(paths[0]!, base), 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      base = source;
      manifest = await readFile(new URL(paths[0]!, base), 'utf8');
    }
    const files = await Promise.all(paths.map(async (path, index) => ({
      path, text: index === 0 ? manifest : await readFile(new URL(path, base), 'utf8'),
    })));
    const item = validatePluginPackage({ files });
    if (item.manifest.id !== builtInId) throw new StorageError('invalid');
    return { ...item, enabled: true };
  })();
  return builtin;
}

function priorActivation(input: ScenarioInput, inputId: string): Activation | undefined {
  const history = input.sessionState.history;
  if (!Array.isArray(history)) return undefined;
  for (const entry of history) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || entry.turnId !== input.turnId ||
      entry.kind !== 'tool-result' || entry.toolName !== activatePluginToolName ||
      entry.toolOutcome !== 'success' || typeof entry.text !== 'string') continue;
    try {
      const parsed = activationSchema.safeParse(JSON.parse(entry.text));
      if (parsed.success && parsed.data.inputId === inputId) return parsed.data;
    } catch { /* Ignore unrelated historical tool output. */ }
  }
  return undefined;
}

export async function prepareAutomaticPlugins(tools: readonly AgentTool[], input: ScenarioInput,
  scenario: string, store: AgentPluginStore, authorize?: () => Promise<void>,
  taskDesign?: { keys: readonly string[]; provide: ((keys: ReadonlySet<string>) => Promise<readonly AgentTool[]>) | undefined },
  manual: TurnPlugins = []) {
  const manualIds = new Set(manual.map(item => item.ref.pluginId));
  const assembleManual = (available: readonly AgentTool[]) =>
    assemblePluginTools(available, manual, input, store, taskDesign?.provide);
  const inputId = (input.originInput ?? input.resumedInput)?.inputId;
  if (!inputId) return assembleManual(tools);
  const plugin = scenario === 'teacher-assistant' && input.identity.kind === 'school' && !manualIds.has(builtInId)
    ? await loadBuiltin() : undefined;
  const builtinAllowed = async () => (await store.skillAutomation(input.identity))[builtinTaskDesignSkill];

  async function resolve(ref: PluginReference & Pick<Activation, 'source' | 'digest'>, allowPinned: boolean) {
    if (ref.source === 'local') return store.automatic(input.identity, ref, scenario, ref.digest, allowPinned);
    if (plugin?.manifest.id === ref.pluginId && plugin.manifest.version === ref.version &&
      plugin.digest === ref.digest && plugin.manifest.scenarios.some(value => value === scenario)) return plugin;
    return undefined;
  }
  const activation = priorActivation(input, inputId);
  if (activation) {
    const { pluginId, version } = activation;
    const ref = { pluginId, version };
    const installed = activation.source === 'builtin' && !activation.once && !await builtinAllowed()
      ? undefined : await resolve(activation, true);
    const granted = new Set(tools.map(tool => tool.definition.name));
    const keys = [...(installed?.manifest.tools.filter(key => readOnlyTools.has(key) && (granted.has(key) || key === 'read_plugin_info')) ?? []),
      ...(activation.source === 'builtin' ? taskDesign?.keys ?? [] : [])];
    const item = installed && { ...installed, manifest: { ...installed.manifest,
      tools: keys, hooks: activation.source === 'builtin' ? installed.manifest.hooks.filter(hook => keys.includes(hook.tool)) : [],
    } };
    const assembly = await assemblePluginTools(tools, [...manual, { ref, ...(item ? { item } : {}) }], input,
      { async canRead(identity, candidate) {
        if (candidate !== item) return store.canRead(identity, candidate);
        await authorize?.();
        if (activation.source === 'builtin' && !activation.once && !await builtinAllowed()) return false;
        return !!await resolve(activation, true);
      } }, taskDesign?.provide);
    return { ...assembly, automatic: true };
  }

  const installed = (await store.list(input.identity)).filter(item => item.enabled && item.autoUse &&
    item.manifest.scenarios.some(value => value === scenario) && item.manifest.id !== plugin?.manifest.id &&
    !manualIds.has(item.manifest.id) &&
    (item.manifest.skills.length || item.manifest.tools.some(key => readOnlyTools.has(key) &&
      (key === 'read_plugin_info' || tools.some(tool => tool.definition.name === key)))));
  const candidates: Candidate[] = [
    ...(plugin ? [{ ...plugin, source: 'builtin' as const }] : []),
    ...installed.map(item => ({ ...item, source: 'local' as const })),
  ].slice(0, 8).map(({ manifest, digest, source }) => ({ pluginId: manifest.id, version: manifest.version, digest, source,
    name: manifest.name, description: source === 'builtin' ? '参考项目式备课方法，查阅本课资料并填写任务设计。'
      : Array.from(manifest.description.replace(/\s+/g, ' ')).slice(0, 120).join('') }));
  if (!candidates.length) return assembleManual(tools);
  let activated = false;
  const tool: AgentTool = {
    definition: { name: activatePluginToolName, description: '按标识启用当前消息所需的一个候选插件。成功后下一步提供其可用能力。',
      inputSchema: z.toJSONSchema(activationArgs, { io: 'input' }) },
    supportsBackground: false,
    timeoutPolicy: 'business',
    async execute(call, context) {
      await context.assertActive();
      await authorize?.();
      const args = activationArgs.parse(call.input);
      const selected = candidates.find(candidate => candidate.pluginId === args.pluginId);
      if (!selected || !await resolve(selected, false)) throw new StorageError('forbidden');
      if (activated) return { kind: 'completed', outcome: 'error', summary: '本条消息已启用一个插件。' };
      activated = true;
      const { pluginId, version, digest, source } = selected;
      let once = false;
      if (source === 'builtin' && !await builtinAllowed()) {
        const reply = await context.ask({ presentation: {
          question: '要为本条请求使用「项目式备课」Skill 吗？允许自动使用后，可在 Agent 个性化中关闭。', source: '任务设计插件',
          options: [{ id: 'allow', label: '仅本次使用' },
            { id: 'always', label: '总是允许自动使用' },
            { id: 'decline', label: '取消' }],
          allowText: false, skippable: false, sourceInputId: inputId,
        }, deadline: context.deadline ?? null });
        if (reply.kind !== 'answered' || reply.answer.kind !== 'choice' ||
          (reply.answer.optionId !== 'allow' && reply.answer.optionId !== 'always'))
          return { kind: 'completed', outcome: 'error', summary: reply.kind === 'expired'
            ? '授权请求已过期。可继续原请求并重新选择。' : '教师这次未授权使用项目式备课 Skill。' };
        await context.assertActive();
        await authorize?.();
        if (reply.answer.optionId === 'always') {
          await store.setSkillAutomation(input.identity, { skillId: builtinTaskDesignSkill, autoUse: true });
        } else once = true;
      }
      const receipt = { inputId, pluginId, version, digest, source, ...(once ? { once: true } : {}) };
      return { kind: 'completed', outcome: 'success', summary: JSON.stringify(receipt), data: {
        pluginId, version, resultWithheld: true,
        source: { kind: 'plugin-activation', inputId, pluginId, version },
      } };
    },
  };
  return { ...await assembleManual([...tools, tool]),
    candidates: candidates.map(({ pluginId, name, description }) => ({ pluginId, name, description })) };
}
