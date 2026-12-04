import { conversationHistory, type ScenarioInput } from '@xunjie/agent-runtime';
import type { resolveWorkspace } from '@xunjie/agents/workspace-assistant/index';
import { isOnDeviceChatConnection, modelAllowsImages, type ModelSelection, type ModelSelectionSource } from '@xunjie/contracts/model-connections';
import { workspaceRoutingText } from '@xunjie/contracts/workspace-routing';
import { StorageError } from '@xunjie/storage';
import type { OnDeviceInference } from './on-device-inference.js';

/** V2 workspace dispatch policy, calibrated against the independent routing benchmark. */
const workspaceCloudThreshold = 0.30;
const workspaceDecisionInstructions = {
  raw: '根据学生实际要完成的事选择处理位置。忽略错字、拼音缩写、中英混输、口语省略和字数长短，只看答案能否直接从材料读出或只需单点解释。只要需要按规则逐步计算、模拟状态、排查原因、比较取舍或设计验证，即使只问一两个数字或说成“帮我捋下/对下/咋填”，也应选 cloud；拿不准时优先选 cloud。',
  context: '学生原话常省略对象或动作。先结合工作区线索（活动、引用、上次问题）还原学生此刻要完成的完整任务，再选择处理位置；仅当原话明确转向全新问题时才只看原话。忽略错字、口语和字数长短。只要还原后的任务需要按规则逐步推演、计算核对、排查原因、判断边界或设计验证，即使原话只问“填啥/看一眼/落哪个数”，也应选 cloud；拿不准时优先选 cloud。',
};
const workspaceDecisionCriteria = {
  local: '直接查读或单点说明。答案在单份材料/回执/手册里已直接写出（如抄参数、读单条记录值、看是否已运行），或只是解释单个术语/语法/报错含义、单句翻译改写、指出一处显而易见的单点写法错误；不需要逐步演算、状态模拟或多条件推理。',
  cloud: '需要计算、推演、排错或设计。必须按规则一步步计算或模拟过程（如调度、缓存、队列、寻道、滤波、位运算、排序、去重筛选、加权汇总），核对推导出的数值；或需要跨记录/多版本定位原因、处理边界与规则冲突、对比方案取舍、整理多轮证据脉络或设计复验/测试用例。',
};

type Choice = Extract<ModelSelection['options'][number], { kind: 'personal' }>;
type Workspace = Pick<Awaited<ReturnType<typeof resolveWorkspace>>, 'activity' | 'action' | 'inputId' | 'actions'>;

function ready({ connection }: Choice) {
  return connection.enabled && connection.hasCredential && connection.adapterState === 'ready'
    && connection.capabilities.text !== 'unsupported' && !!connection.maxOutputTokens;
}

/** A connection may appear both as an owned option and via a self-grant. Distinct providers are not interchangeable. */
function onlyConnection(options: Choice[]) {
  const first = options[0];
  return first && options.every(option => option.connection.routeId === first.connection.routeId) ? first : undefined;
}

function sourceFor(choice: Choice): ModelSelectionSource | undefined {
  const connectionId = choice.connection.connectionId;
  const effort = choice.reasoningEffort ? { reasoningEffort: choice.reasoningEffort } : {};
  if (choice.origin === 'grant') return choice.grantId ? { kind: 'personal', connectionId, grantId: choice.grantId, ...effort } : undefined;
  return { kind: 'personal', connectionId, owner: choice.origin, ...effort };
}

/** Only the host selects endpoints. The classifier sees student text and bounded, authorized workspace labels. */
export async function selectWorkspaceTurnModel(input: ScenarioInput, selection: ModelSelection, signal: AbortSignal,
  getInference: () => OnDeviceInference, readWorkspace: () => Promise<Workspace>): Promise<ModelSelectionSource | undefined> {
  const selected = selection.selected;
  if (input.identity.kind !== 'personal' || selected?.kind !== 'personal' || !ready(selected)) return;
  const entries = input.inputs?.filter(entry => !Object.hasOwn(entry.context, 'questionId')) ?? [];
  const origin = input.originInput ?? input.resumedInput;
  const question = (entries.length ? entries.map(entry => entry.text).join('\n') : origin?.text)?.trim();
  if (!question || question.length > 8192) return;
  const options = selection.options.filter((choice): choice is Choice => choice.kind === 'personal' && ready(choice));
  const devices = options.filter(choice => isOnDeviceChatConnection(choice.connection));
  const alternatives = options.filter(choice => !isOnDeviceChatConnection(choice.connection));
  if (!devices.length || !alternatives.length) return;
  let inference: OnDeviceInference;
  try { inference = getInference(); }
  catch (error) {
    if (error instanceof StorageError && ['unavailable', 'forbidden'].includes(error.code)) return;
    throw error;
  }
  const localOptions = devices.filter(choice => choice.connection.baseUrl.replace(/\/$/, '') === inference.baseUrl);
  const selectedLocal = isOnDeviceChatConnection(selected.connection);
  if (!localOptions.length || selectedLocal && !localOptions.some(choice => choice.connection.routeId === selected.connection.routeId)) return;

  const { activity, action, inputId, actions } = await readWorkspace();
  const currentIds = new Set(entries.map(entry => entry.inputId));
  if (origin) currentIds.add(origin.inputId);
  const refs = currentIds.has(inputId) ? action.draft.references : [];
  const currentActions = actions.filter(item => currentIds.has(item.inputId)).map(item => item.action);
  const history = conversationHistory(input.sessionState);
  const previous = [...history].reverse().find(entry => entry.role === 'user' && (!entry.kind || entry.kind === 'message')
    && entry.turnId !== input.turnId && !currentIds.has(entry.id) && entry.text.trim());
  const visibleInputs = new Set([...currentIds, ...history.filter(entry => entry.role === 'user' && (!entry.kind || entry.kind === 'message')).map(entry => entry.id)]);
  const needsImages = actions.some(item => visibleInputs.has(item.inputId) && item.action.draft.references.some(ref => ref.source.kind === 'image'
    || ref.source.kind === 'pdf' && ref.range.kind === 'semantic' && ref.range.typeId === 'pdf-pages' && !!ref.range.target.region))
    || history.some(entry => entry.images?.length);
  const needsTools = currentActions.some(item => item.draft.skills?.length || item.pluginRefs?.length)
    || entries.some(entry => Array.isArray(entry.context.pluginRefs) && entry.context.pluginRefs.length)
    || Boolean(Array.isArray(origin?.context.pluginRefs) && origin.context.pluginRefs.length);
  const capable = (option: Choice) => (!needsImages || modelAllowsImages(option.connection))
    && (!needsTools || option.connection.capabilities.tools !== 'unsupported');
  const cloud = selectedLocal ? onlyConnection(alternatives.filter(capable)) : selected;
  if (!cloud || !capable(cloud)) return;

  const { routingContext } = workspaceRoutingText(question, activity.course?.taskTitle || activity.goal, refs.map(ref => ref.sourceName), previous?.text);
  const state = routingContext ? '学生原话：' + question + '\n工作区线索：' + routingContext : question;
  if (state.length > 8192) return;
  let decision: Awaited<ReturnType<OnDeviceInference['decide']>>;
  try {
    decision = await inference.decide({ state, instructions: workspaceDecisionInstructions[routingContext ? 'context' : 'raw'],
      criteria: workspaceDecisionCriteria }, signal);
  } catch (error) {
    // An offline/busy sidecar or an input outside its token budget keeps the student's selected connection.
    if (error instanceof StorageError && ['unavailable', 'invalid'].includes(error.code)) return;
    throw error;
  }
  const local = selectedLocal && selected.connection.modelId === decision.modelId ? selected
    : onlyConnection(localOptions.filter(choice => choice.connection.modelId === decision.modelId));
  if (!local) return;
  const target = decision.scores.cloud >= workspaceCloudThreshold || !capable(local) ? cloud : local;
  return target.connection.routeId === selected.connection.routeId ? undefined : sourceFor(target);
}
