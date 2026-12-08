import { setTimeout as delay } from 'node:timers/promises';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { generalLearningFieldNotes, type ProfileBatch, type ProfileSettings, type StudentProfiles } from '@xunjie/learning-space/learning-data';
import type { createModelGateway } from '@xunjie/model-gateway';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { isThemedProfessionalProfile, platformProfileDimensions, studentProfileText, type StudentProfileDocument } from '@xunjie/contracts/learning-data';
import { canAnalyzeStudentProfiles, modelReasoningError } from '@xunjie/contracts/model-connections';
import { agentPreferencesPrompt, courseProfilePrompt, platformChapterRules, platformEvidencePrompt, platformProfilePrompt,
  studentProfilePrompt } from './student-profile-prompts.js';
import { studentAgentEvidence } from './student-profile-context.js';

export class ProfileInputOverLimit extends Error {}
class ProfileOutputNeedsReview extends Error {}
interface AnalysisModel {
  fits(system: string, messages: readonly string[]): boolean;
  run(key: string, system: string, messages: readonly string[], signal: AbortSignal): Promise<string>;
}
type Models = Awaited<ReturnType<typeof createModelGateway>>;

export async function profileModel(models: Models, identity: SpaceIdentity, setting: NonNullable<ProfileSettings>): Promise<AnalysisModel> {
  const model = (await models.list(identity)).find(item => item.connectionId === setting.connectionId && item.version === setting.version);
  if (!model || !canAnalyzeStudentProfiles(model)) throw new StorageError('unavailable');
  const window = model.contextWindow;
  // Favor the supported routes that leave the most room for visible Markdown in the provider stream.
  const effort = (['none', 'minimal', 'low'] as const).find(reasoningEffort => modelReasoningError({ ...model, reasoningEffort }) === undefined);
  const output = Math.min(model.maxOutputTokens, Math.max(1, Math.floor(window / 4)), effort === 'none' ? 4096 : 16_384);
  const limit = Math.min((window - output - Math.max(1024, Math.ceil(window * 0.05))) * 3, 970_000);
  return {
    fits(system, messages) {
      return messages.every(message => message.length <= 400_000)
        && Buffer.byteLength(JSON.stringify([system, ...messages]), 'utf8') <= limit;
    },
    async run(key, system, messages, signal) {
      signal.throwIfAborted();
      const job = operationId('student-profile:' + canonicalDigest([key, setting, system, messages, output, effort ?? null]));
      const segmentId = operationId(job + ':segment'), attemptId = operationId(job + ':attempt');
      const pinId = operationId(job + ':pin');
      if (effort) {
        const pin = await models.selection.pinSource(identity, pinId, setting.version,
          { kind: 'personal', owner: 'self', connectionId: setting.connectionId, reasoningEffort: effort });
        if (pin.choice.connection.version !== setting.version || pin.choice.connection.reasoningEffort !== effort) throw new StorageError('conflict');
      }
      await models.segments.create(identity, { requestId: job, segmentId, purpose: 'learning',
        source: effort ? { selected: true, selectionVersion: setting.version, pinId } : setting,
        prefix: { system, tools: [] }, portable: messages.slice(0, -1).map(text => ({ role: 'user', text })) });
      try {
        let result = await models.checks.receive(identity, { attemptId, purpose: 'learning', segmentId, expectedSequence: 0,
          input: { text: messages.at(-1)!, images: [], toolResults: [], observations: [] }, limits: { maxOutputTokens: output, timeoutMs: 90_000 } });
        if (result.state === 'accepted') {
          const capacity = await models.checks.capacity(identity, attemptId, window - output);
          if (!capacity.dispatchable) {
            await models.checks.cancel(identity, attemptId);
            throw new ProfileInputOverLimit();
          }
        }
        while (!result.physicalRequestEnded || result.state === 'accepted') {
          signal.throwIfAborted();
          if (result.state === 'accepted') result = await models.checks.dispatch(identity, attemptId);
          else {
            await delay(300, undefined, { signal });
            result = await models.checks.read(identity, attemptId);
          }
        }
        if (result.reason === 'context-capacity-exceeded') throw new ProfileInputOverLimit();
        const markdown = result.text.trim();
        if (result.state !== 'completed' || result.toolIntents?.length || !markdown) throw new StorageError('unavailable');
        return markdown;
      } finally {
        if (signal.aborted) await models.checks.cancel(identity, attemptId).catch(() => {});
        const segment = await models.segments.read(identity, segmentId).catch(() => null);
        if (segment) await models.segments.close(identity, segmentId,
          { requestId: operationId(job + ':close'), expectedSequence: segment.sequence }).catch(() => {});
      }
    },
  };
}

const number = (item: Pick<ProfileBatch, 'courseNumber' | 'submissionLabel'>) => item.submissionLabel ?? String(item.courseNumber).padStart(3, '0');
const label = (batch: ProfileBatch) => `课程：${batch.context.courseName} · ${batch.courseId}\n提交：${number(batch)}\n工作区：${batch.activityId}\n任务：${batch.context.taskTitle}`;
const old = (name: string, markdown?: string) => `历史${name}\n\n${markdown ?? '尚无画像。'}`;
const noLearningObservations = '暂无有依据的学习观察。';
const references = (text: string) => [...text.matchAll(/\[[^[\]\n]*\/L\d+[^[\]\n]*\]/gu)].map(([reference]) => reference);

function courseOverview(markdown: string) {
  const student = studentProfileText(markdown);
  return /^#{1,6}[ \t]+课程学习总览[ \t]*\r?\n([\s\S]*?)(?=^#{1,6}[ \t]|(?![\s\S]))/m.exec(student)?.[1]?.trim();
}

function platformLogIndex(markdown: string, batch: ProfileBatch) {
  const prefix = number(batch);
  if (!markdown.trim()) return `提交 ${prefix} 未新增学习记录。沿用已有证据范围，勿把这次提交算作新的学习情境。`;
  const groups = new Map<string, string[]>();
  for (const match of markdown.matchAll(/^### (L\d+) · [^\r\n]+? · ([^\r\n]+)\r?$/gm)) {
    const [, entry, kind] = match;
    const entries = groups.get(kind!) ?? [];
    entries.push(entry!);
    groups.set(kind!, entries);
  }
  return [`提交 ${prefix} 的日志索引（用于核对记录类别，正文和结果以课程画像为依据）`,
    ...[...groups].map(([kind, entries]) => `${kind}：[${prefix}/${entries[0]}]${entries.length > 1 ? ` … [${prefix}/${entries.at(-1)}]` : ''}`),
  ].join('\n');
}

function proseIssues(markdown: string) {
  const prose = markdown.replace(/\[[^\]\n]*\/L\d+[^\]\n]*\]|［[^］\n]*\/L\d+[^］\n]*］|【[^】\n]*\/L\d+[^】\n]*】/g, '');
  const issues: string[] = [];
  if (/`|\b\d+\s*(?:组|位|轮|条反例)|\b[\w.]+\s*(?:=|:=|==|\+=)\s*[\w~(]|\b[A-Za-z_][\w.]*\s*[&|^]\s*[A-Za-z_][\w.]*|\b[01]{4,}\b/.test(prose))
    issues.push('把代码符号、位宽和实验或反例计数替换成平台能力判断');
  if (prose.split(/[，。；\n]/).some(clause => {
    const claim = /读[到懂出].{0,12}(?:报告|结论)|接受过.{0,12}(?:纠正|修正)|理解.{0,12}(?:有过|出现过).{0,12}(?:纠正|修正)|(?:经|被).{0,8}指出后改为/.exec(clause);
    return claim && !/未|是否|能否|无法|不能|缺少/.test(clause.slice(0, claim.index));
  }))
    issues.push('区分工具返回结论、Agent 给出反馈与学生自己的解读或修正，只记有依据的学生表现');
  return issues;
}

type BatchState = 'course' | 'platform';

function platformChapterIssues(markdown: string, offset: number) {
  const headings = [...markdown.matchAll(/^##[ \t]+([^\r\n]+)/gm)].map(([, title]) => title!.trim());
  const valid = platformProfileDimensions.every((title, index) => headings[index + offset] === title
    && headings.lastIndexOf(title) === index + offset);
  return valid ? [] : [platformChapterRules];
}

function studentIssues(markdown: string, professional: string, stage: BatchState) {
  const overview = stage === 'platform' ? '学生平台画像总览' : '课程学习总览';
  const issues: string[] = [];
  if (!new RegExp('^## +' + overview + '[ \\t]*(?:\\r?\\n|$)').test(markdown))
    issues.push('以「'+overview+'」开篇');
  if (/^#[ \t]|^#{2,6}[ \t]+(?:学习观察|教学参考|专业版|学生可见版)[ \t]*\r?$/m.test(markdown))
    issues.push('只输出学生可见正文及其主题');
  if (/^#{2,6}[ \t]+(?:证据(?:范围|限度)|日志覆盖|版本沿用|审阅说明)(?:说明|记录)?[ \t]*\r?$/m.test(markdown)
    || /(?:本批(?:次)?(?:提交)?|本轮)(?:没有|无|未)新增(?:学习)?(?:记录|日志)|沿用(?:此前|前版|上一版)(?:画像|判断)/.test(markdown))
    issues.push('省去审核说明、空批次和版本流水，把影响判断的条件写进相关学习主题');
  if (/^#{2,6}[ \t]+(?:Agent|智能助手|助手)[ \t]*(?:对话|问答|反馈)/mi.test(markdown))
    issues.push('把 Agent 对话并入预测、理解、实现或验证的相关章节，标题写学生遇到的学习问题');
  const authorized = new Set(references(professional));
  const cited = references(markdown);
  if (cited.some(reference => !authorized.has(reference)) || authorized.size > 0 && cited.length === 0)
    issues.push('就近照录专业版的完整证据引用');
  if (stage === 'platform') issues.push(...platformChapterIssues(markdown, 1), ...proseIssues(markdown));
  if (stage === 'course') {
    const prose = markdown.replace(/\[[^\]\n]*\/L\d+[^\]\n]*\]/g, '');
    const implementationDetails = prose.match(/\x60[^\x60\n]*\x60|\b[A-Za-z]\w*\s*[=＝]\s*\d|\b[01]{4,}\b/g) ?? [];
    const reportCounts = prose.match(/\d+\s*(?:组(?:输入|测试|用例|行为不符)|条(?:反例|不符|错误))/g) ?? [];
    if (implementationDetails.length >= 6 || reportCounts.length >= 2 || /^\s*```/m.test(prose)) {
      issues.push('把成串代码、参数和报告计数改写成一句简短的证据，保留理解学科差异所必需的细节，展开学习分析');
    }
  }
  return issues;
}

async function generateMarkdown(model: AnalysisModel, key: string, prompt: string, messages: readonly string[],
  inspect: (markdown: string) => string[], signal: AbortSignal) {
  if (!model.fits(prompt, messages)) throw new ProfileInputOverLimit();
  const draft = (await model.run(key, prompt, messages, signal)).trim();
  const issues = inspect(draft);
  if (!issues.length) return draft;
  const revision = prompt + '\n\n【本次重写要求】' + issues.join('。') + '。';
  const revisionInput = [...messages.slice(0, -1), messages.at(-1) + '\n\n本次请优先修正以下问题，再交付完整正文。\n'
    + issues.map(issue => `- ${issue}`).join('\n')];
  if (!model.fits(revision, revisionInput)) throw new ProfileInputOverLimit();
  const corrected = (await model.run(key + '-revision', revision, revisionInput, signal)).trim();
  const remaining = inspect(corrected);
  if (remaining.length) throw new ProfileOutputNeedsReview(remaining.join('。'));
  return corrected;
}

async function runProfileOutput(model: AnalysisModel, key: string, prompt: string, messages: readonly string[],
  stage: BatchState, signal: AbortSignal): Promise<StudentProfileDocument> {
  const agent = await generateMarkdown(model, key + ':professional', prompt, messages, markdown => {
    const issues = stage === 'platform' ? [...platformChapterIssues(markdown, 0), ...proseIssues(markdown)] : [];
    if (stage === 'course' && /^##[ \t]+(?:教学|下一步|后续观察)/m.test(markdown))
      issues.push('把下一步安排进各学科主题的末尾，移除单独的教学或下一步章节');
    if (!isThemedProfessionalProfile(markdown)) issues.push('用二级标题分节，每节至少附一处带提交号的完整引用，例如 [本机001/L003]。多个条目分开写，不能只写 [L003] 或 [L003/L005]');
    return issues;
  }, signal);
  const rewriteTask = stage === 'course'
    ? '面向学生写中文学习分析。先写「## 课程学习总览」，再按学科问题展开。用一条短证据支撑判断，接着写学到了哪一步、条件和卡点。比如写「能解释已见到的加法结果。换到新输入时，先分清结果位与进位，再看能否在运行前独立给出判断。」把 Agent 的反馈写入相应主题。用功能名和学科现象表达，省去全部变量赋值、反引号、二进制串和报告计数。保留专业版原样方括号引用。'
    : `完成「## 学生平台画像总览」，接着写平台正文。${platformChapterRules} 直接对学生写，每个判断只简写一句最有代表性的证据，保留能力怎样配合、不同情境下的表现和下一步能验证什么。引用照录专业版，结果可见与独立推导的先后关系必须保留。`;
  const studentSource = `【专业版资料开始】\n${agent}\n【专业版资料结束】\n\n${rewriteTask}`;
  const student = await generateMarkdown(model, key + ':student', studentProfilePrompt(stage), [studentSource],
    markdown => studentIssues(markdown, agent, stage), signal);
  return { agent, student };
}

export async function analyzeProfile(store: StudentProfiles, batch: ProfileBatch, model: AnalysisModel, signal: AbortSignal) {
  const latest = await store.effectiveVersions(batch.subjectKey);
  const log = await store.log(batch.activityId, batch.first, batch.last);
  const previousCourse = latest.find(item => item.profileKey === batch.courseId);
  const previousCourseAgent = latest.find(item => item.profileKey === `agent:${batch.courseId}`);
  const previousPlatform = latest.find(item => item.profileKey === 'platform');
  const previousPlatformAgent = latest.find(item => item.profileKey === 'agent:platform');
  const key = `${batch.requestId}:${batch.state}:${batch.retryKey}`;
  if (batch.state === 'platform') {
    const courses = latest.filter(item => item.profileKey !== 'platform' && !item.profileKey.startsWith('agent:'));
    if (!courses.some(item => item.requestId === batch.requestId && item.profileKey === batch.courseId)) throw new StorageError('conflict');
    const sources = courses.map(item => ({ item, overview: courseOverview(item.markdown),
      evidence: studentAgentEvidence(item.markdown, latest.find(agent => agent.profileKey === `agent:${item.profileKey}`)?.markdown) }));
    const courseCount = sources.filter(({ evidence, overview }) => references(`${evidence ?? ''}\n${overview ?? ''}`).length > 0).length;
    const courseHeader = (item: typeof courses[number]) => `## ${item.courseName} · ${item.profileKey}\n` +
      `${item.requestId === batch.requestId ? '本次更新' : '本次未更新'} · 提交 ${number(item)}`;
    const overviews = sources.map(({ item, overview }) => `${courseHeader(item)}\n${overview ?? '暂无课程学习总览。'}`).join('\n\n');
    const all = `全部最新课程的专业版\n含学习记录引用的课程共 ${courseCount} 门。\n\n` +
      sources.map(({ item, evidence }) => `${courseHeader(item)}\n\n${evidence ?? '本课程暂无专业版。'}`).join('\n\n');
    const authorized = new Set(references(`${overviews}\n${all}`));
    const vettedEvidence = new Set<string>();
    const evidence = courseCount === 0 ? noLearningObservations
      : await generateMarkdown(model, key + ':evidence', platformEvidencePrompt,
        [`课程学习总览\n\n${overviews}`, all, '用简短条目记录不同学习行为及其条件，保留原样引用。让读者无需了解本课知识也能理解。'], candidate => {
          if (candidate === noLearningObservations) return [];
          const issues = proseIssues(candidate);
          const lines = candidate.split(/\r?\n/g).filter(line => line.trim());
          for (const line of lines) {
            const cited = references(line);
            if (line.startsWith('- ') && cited.length && cited.every(reference => authorized.has(reference)) && !proseIssues(line).length)
              vettedEvidence.add(line);
          }
          if (!lines.length || !lines.every(line => line.startsWith('- ') && references(line).length))
            issues.push('只写以 - 开头并附完整引用的学习行为条目');
          if (references(candidate).some(reference => !authorized.has(reference)))
            issues.push('原样复制专业版的方括号引用');
          return issues;
        }, signal).catch(error => {
          if (!(error instanceof ProfileOutputNeedsReview)) throw error;
          return [...vettedEvidence].join('\n') || noLearningObservations;
        });
    const messages = [old('平台专业版', studentAgentEvidence(previousPlatform?.markdown, previousPlatformAgent?.markdown)),
      `从课程学习总览和课程专业版整理的学习行为\n含学习记录引用的课程共 ${courseCount} 门。\n\n${evidence}`,
      platformLogIndex(log, batch) + '\n\n请从各课程材料里提炼学生在新任务中的学习行为与条件。'
        + platformChapterRules + '在固定章节内分析任务理解、独立推理、反馈后的行动或获取提示的条件，简写课内观察，展开能力之间的关系和教学含义。'
        + (courseCount === 1 ? '目前证据来自一门课，将迁移判断写成待新任务验证的线索。' : ''),
      '请用前面的学习行为摘录写平台画像。每节简写有引用的行为事实，再分析成立条件和能力之间的关系。同一记录只算一次。只把真正不同的能力放在三个固定章节之后。'];
    if (!model.fits(platformProfilePrompt, messages)) throw new ProfileInputOverLimit();
    return runProfileOutput(model, key, platformProfilePrompt, messages, 'platform', signal);
  }

  const recent = `本次新增学习日志\n\n${label(batch)}\n\n${log || '本批没有新增条目。'}`
    + `\n\n请按课程学习主题写专业版，用自然语言概括实际功能、理解变化和验证进展。每个判断只简写代表性证据，省去整组数值、变量名和报告统计。必要的规格差异用实际行为与预期行为说明。只用学科主题作标题，有依据的下一步写在相关节末尾。引用本批时逐条写成 [${number(batch)}/L条目号]，多个条目分开写。`;
  const context = '课程上下文与字段说明\n\n' + JSON.stringify(batch.context, null, 2) + '\n' + generalLearningFieldNotes
    + '\n带「本机」前缀的是本机提交批次标识。引用时保留完整前缀，例如 [本机001/L003]。';
  const course = old('课程专业版', studentAgentEvidence(previousCourse?.markdown, previousCourseAgent?.markdown));
  const history = await store.history(batch);
  function messages(selected: Map<number, string>) {
    const provided = history.filter(item => selected.has(item.courseNumber));
    const omitted = history.filter(item => !selected.has(item.courseNumber)).map(number);
    const coverage = [provided.length ? '已载入：' + provided.map(number).join('、') : '无已载入历史批次。',
      omitted.length ? '因容量未载入：' + omitted.join('、') : '本机已登记的此前批次全部覆盖。',
      '此范围仅含本机已登记批次。'].join('\n');
    return [context, course, `当前课程历史日志\n${coverage}\n\n` +
      provided.map(item => selected.get(item.courseNumber)).join('\n\n'), recent];
  }
  let selected = new Map<number, string>();
  if (!model.fits(courseProfilePrompt, messages(selected))) throw new ProfileInputOverLimit();
  const priority = history.length <= 1 ? history : [history.at(-1)!, history[0]!, ...history.slice(1, -1).reverse()];
  for (const item of priority) {
    const log = await store.log(item.activityId, item.first, item.last);
    const candidate = new Map(selected).set(item.courseNumber, `${label(item)}\n\n${log || '本批没有新增条目。'}`);
    if (model.fits(courseProfilePrompt, messages(candidate))) selected = candidate;
  }
  for (;;) {
    try { return await runProfileOutput(model, key, courseProfilePrompt, messages(selected), 'course', signal); }
    catch (error) {
      const lowestPriority = [...selected.keys()].at(-1);
      if (!(error instanceof ProfileInputOverLimit) || lowestPriority === undefined) throw error;
      selected.delete(lowestPriority);
    }
  }
}

export function createStudentProfileAnalyzer(store: StudentProfiles, options: {
  personal(): Promise<SpaceIdentity | null>;
  model(identity: SpaceIdentity, settings: NonNullable<ProfileSettings>): Promise<AnalysisModel>;
}) {
  let active: Promise<void> | undefined, controller: AbortController | undefined, paused = false, next = 0, preferencesAfter = 0;
  async function analyze(signal: AbortSignal) {
    const identity = await options.personal();
    if (!identity) return;
    const settings = await store.settings(identity);
    const batch = settings ? await store.pending() : null;
    if (batch && settings) try {
      const model = await options.model(identity, settings);
      const markdown = await analyzeProfile(store, batch, model, signal);
      signal.throwIfAborted();
      await store.publish(batch, markdown);
      next = 0;
    } catch (error) {
      if (!signal.aborted) {
        const problem = error instanceof ProfileInputOverLimit ? 'input-over-limit'
          : error instanceof ProfileOutputNeedsReview ? 'output-needs-review' : 'model-unavailable';
        await store.defer(batch, problem, problem === 'output-needs-review' ? null
          : new Date(Date.now() + (problem === 'input-over-limit' ? 300_000 : 60_000)).toISOString());
      }
    }
    if (Date.now() >= preferencesAfter) {
      preferencesAfter = Date.now() + 300_000;
      const preferenceSettings = await store.settings(identity, 'preferences');
      if (!preferenceSettings) return;
      const input = await store.preferenceInput(identity);
      if (input.messages.length < 2 || !input.messages.some(item => item.role === 'assistant')) return;
      const model = await options.model(identity, preferenceSettings);
      const messages = [old('交互偏好', input.previous), '学生与 Agent 的可见对话\n\n' + JSON.stringify(input.messages, null, 2)];
      if (!model.fits(agentPreferencesPrompt, messages)) return;
      const markdown = await model.run(`preferences:${input.through}:${preferencesAfter}`, agentPreferencesPrompt, messages, signal);
      signal.throwIfAborted();
      await store.publishPreferences(identity, input.through, markdown);
    }
  }
  return {
    async runSubmission(identity: SpaceIdentity, submissionId: string, settings: NonNullable<ProfileSettings>, requestId: string) {
      if (paused || active) throw new StorageError('resource-busy');
      const abort = new AbortController();
      controller = abort;
      const task = (async () => {
        const state = await store.submissionState(submissionId);
        if (!state) throw new StorageError('missing');
        if (state === 'complete') return;
        if (!await store.pending(submissionId)) throw new StorageError('conflict');
        const model = await options.model(identity, settings);
        for (const stage of ['course', 'platform']) {
          const batch = await store.pending(submissionId);
          if (!batch || batch.state !== stage) continue;
          const markdown = await analyzeProfile(store, { ...batch, retryKey: requestId }, model, abort.signal);
          abort.signal.throwIfAborted();
          await store.publish(batch, markdown);
        }
      })();
      active = task.catch(() => {});
      try { await task; } finally { active = undefined; controller = undefined; }
    },
    poll() {
      if (paused || active || Date.now() < next) return;
      next = Date.now() + 15_000;
      controller = new AbortController();
      active = analyze(controller.signal).catch(() => {}).finally(() => { active = undefined; controller = undefined; });
    },
    wake() { next = 0; },
    reconfigure() { controller?.abort(); next = 0; preferencesAfter = 0; },
    async pause() { paused = true; controller?.abort(); await active; },
    resume() { paused = false; next = 0; },
  };
}
