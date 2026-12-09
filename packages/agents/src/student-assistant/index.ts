import { verifySessionSearch, type DocumentMaterialsPort } from '../capabilities/documents/index.js';
import { inputMaterials } from '../capabilities/documents/input-materials.js';
import type { AgentScenario, AgentTool, Facts, HistoryEntry, ScenarioInput } from '@xunjie/agent-runtime';
import { modelMessageImagesSchema } from '@xunjie/contracts/model-connections';
import { createUserQuestions, validateTeachingAnswer } from '../capabilities/user-questions/index.js';
import { createConversationCompaction, type CompactionOptions } from '../capabilities/context-compaction/conversation.js';
import { createLearningTools, type LearningToolsHost } from './tools/learning-tools.js';
import { ruleVersions, STUDENT_RULES_VERSION, studentInboxSystem, studentSystem } from '../rules.js';
import { chinaDateString, chinaTimeString } from '@xunjie/contracts/scheduled-tasks';
import { canonicalDigest } from '@xunjie/storage/identity';
import { createHomeProfileTools, requestedStudentProfileMaterials, studentProfileGuidance, type HomeProfileReader } from '../workspace-assistant/tools/student-profile.js';

export interface StudentAssistantOptions {
  /** Product host supplies real owner sources and the fixed local personal creation ports. */
  learning?: LearningToolsHost;
  /** A dependency host supplies the Step's tool set from the data owner; questions come with it. */
  tools?(input: ScenarioInput): Promise<readonly AgentTool[]>;
  /** Optional injected capabilities, already assembled as kernel tools. */
  documents?: readonly AgentTool[];
  documentsForInput?(input: ScenarioInput): readonly AgentTool[];
  materialSearchOwner?: Pick<DocumentMaterialsPort, 'search'>;
  skills?: readonly AgentTool[];
  /** Host-owned authorized context for this Step, such as explicit session Skill instructions. */
  contextExtension?(input: ScenarioInput): Promise<string | undefined>;
  experimentMaterials?(input: ScenarioInput): Promise<readonly import('@xunjie/agent-runtime').ContextMaterial[]>;
  studentProfiles?: HomeProfileReader;
  compaction?: CompactionOptions | false;
}

/** Scenario assembly only: the shared kernel supplies the serial model/tool loop. */
export function createStudentAssistant(options: StudentAssistantOptions): AgentScenario {
  const learning = options.learning ? createLearningTools(options.learning) : undefined;
  const questions = createUserQuestions();
  const compaction = options.compaction === false ? undefined : createConversationCompaction(options.compaction ?? {});
  return {
    id: 'student-assistant', version: STUDENT_RULES_VERSION,
    async messageImages(input, contexts) {
      const images = contexts.flatMap(context => context.messageImages === undefined ? []
        : modelMessageImagesSchema.parse(context.messageImages));
      return images.length ? { scope: { kind: 'session', sessionId: input.sessionId }, images } : undefined;
    },
    // Query provenance comes from the injected owner tools, never invented from input context.
    async context(input) {
      const selectedSkills = await options.contextExtension?.(input);
      const materials = [...inputMaterials(input), ...await options.experimentMaterials?.(input) ?? []];
      const now = new Date();
      const baseSystem = options.learning?.inbox && !options.tools && !input.textOnlyModel ? studentInboxSystem : studentSystem;
      const profiles = options.studentProfiles;
      const portraits = profiles ? await requestedStudentProfileMaterials(input, keys => profiles(input, keys)) : [];
      const system = profiles && !input.textOnlyModel ? baseSystem + '\n\n' + studentProfileGuidance('home') : baseSystem;
      return { system, facts: {
        currentChinaTime: { date: chinaDateString(now), time: chinaTimeString(now), timeZone: 'Asia/Shanghai' },
        ...(selectedSkills ? { selectedSkills } : {}),
      }, sources: [], materials: [...materials, ...portraits], ruleVersions: ruleVersions(undefined, 'student-assistant') };
    },
    async tools(input) {
      const documents = options.documentsForInput?.(input) ?? options.documents ?? [];
      const profileTools = options.studentProfiles ? createHomeProfileTools(input, options.studentProfiles) : [];
      if (options.tools) {
        // Remote owner tools never include the kernel-local question: merge by unique name, local first-class capability.
        const remote = await options.tools(input);
        const owned = [questions, ...profileTools, ...documents, ...(options.skills ?? [])];
        return [...remote, ...owned.filter(tool => !remote.some(item => item.definition.name === tool.definition.name))];
      }
      if (!learning) throw new Error('missing-student-scene');
      return [...profileTools, ...learning, questions, ...documents, ...(options.skills ?? [])];
    },
    async authorizeHistory(input, history) {
      const host = options.learning;
      if (!host?.historySource && !options.materialSearchOwner && !options.studentProfiles) return [...history];
      const profileSources = new Map<string, Promise<readonly import('@xunjie/agent-runtime').ContextMaterial[]>>();
      async function verify(source: Facts): Promise<boolean> {
        const nested = source.kind === 'tool-call' ? source.source : source;
        if (nested && typeof nested === 'object' && !Array.isArray(nested) && nested.kind === 'student-profile') {
          if (!options.studentProfiles || nested.sessionId !== input.sessionId || typeof nested.profileKey !== 'string') return false;
          const key = nested.profileKey;
          let permitted = profileSources.get(key);
          if (!permitted) {
            permitted = options.studentProfiles(input, [key]);
            profileSources.set(key, permitted);
          }
          return (await permitted).some(item => item.source.profileKey === key && item.source.subject === nested.subject);
        }
        if (nested && typeof nested === 'object' && !Array.isArray(nested) && nested.kind === 'material-search')
          return !!options.materialSearchOwner && verifySessionSearch(options.materialSearchOwner, input, nested);
        return host?.historySource ? host.historySource(input.identity, input.sessionId, source) : true;
      }
      const checked = new Map<string, Promise<boolean>>();
      const allowed = (source: Facts) => {
        const key = canonicalDigest(source);
        let pending = checked.get(key);
        if (!pending) {
          pending = verify(source).catch(() => false);
          checked.set(key, pending);
        }
        return pending;
      };
      const kept: HistoryEntry[] = [];
      const dropped: string[] = [];
      for (const entry of history) {
        if (entry.id.startsWith('native-source:') && entry.sources?.some(({ source }) => source.kind === 'student-profile'
          && source.turnId !== input.turnId)) continue;
        let permitted = true;
        for (const source of entry.sources ?? []) if (!await allowed(source.source)) {
          permitted = false;
          break;
        }
        if (permitted) kept.push(entry); else dropped.push(entry.id);
      }
      if (!dropped.length) return kept;
      kept.push({ id: 'authorization-notice:' + canonicalDigest([...dropped].sort()), version: 1, role: 'user',
        text: `前文有 ${dropped.length} 条记录因原来源当前不可访问或无法核验，已从本轮模型上下文移除。`
          + '不得推断其正文、结果或学生表现；如问题依赖这些记录，请说明缺口并从其余获准材料继续。' });
      return kept;
    },
    async validateAnswer(presentation, answer) { validateTeachingAnswer(presentation, answer); },
    ...(compaction ? { compaction } : {}),
  };
}
