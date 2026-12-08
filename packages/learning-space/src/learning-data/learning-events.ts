import { StorageError, type OwnedTransaction } from '@xunjie/storage';
import type { LearningActivity, WorkFile } from '@xunjie/contracts/learning-data';
import { ALU_REFLECTION_MEDIA_TYPE, parseAluReflectionFile } from '@xunjie/contracts/alu-learning';

export interface LearningEvent {
  key: string;
  at: string;
  kind: string;
  fields: Record<string, unknown>;
  diff?: string;
  sources?: readonly string[];
}

const technicalFields = new Set(['installationId', 'ownerInstanceId', 'executorInstanceId', 'processGeneration',
  'sourceInstallationId', 'connectionId', 'credentialRef', 'authorization', 'apiKey', 'accessToken', 'password']);

function businessFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(businessFields);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !technicalFields.has(key)).map(([key, child]) => [key, businessFields(child)]));
  return value;
}

function fenced(language: string, value: string) {
  const fence = '`'.repeat((value.match(/`+/g) ?? []).reduce((length, run) => Math.max(length, run.length + 1), 3));
  return `${fence}${language}\n${value}\n${fence}`;
}

export const learningEntryNumber = (ordinal: number) => `L${String(ordinal).padStart(3, '0')}`;

function render(ordinal: number, event: LearningEvent) {
  return [`### ${learningEntryNumber(ordinal)} · ${event.at} · ${event.kind}`,
    fenced('json', JSON.stringify(businessFields(event.fields), null, 2)),
    ...(event.diff ? [fenced('diff', event.diff)] : []),
    ...(event.sources?.length ? [`来源：${event.sources.map(source => `\`${source}\``).join('、')}`] : []),
  ].join('\n\n') + '\n';
}

/** The workspace lock serializes appends with the submission cutoff, including on different owner handles. */
export async function lockLearningLog(tx: OwnedTransaction, activityId: string) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['learning-log:' + activityId]);
}

export async function appendLearningEvents(tx: OwnedTransaction, activity: LearningActivity, events: readonly LearningEvent[]) {
  if (!events.length || !activity.course || activity.purpose === 'preview') return;
  await lockLearningLog(tx, activity.activityId);
  const { rows: [head] } = await tx.query('SELECT COALESCE(MAX(ordinal),0) AS ordinal FROM learning_log_entries WHERE activity_id=$1', [activity.activityId]);
  let ordinal = Number(head!.ordinal);
  for (const event of events) {
    if (!Number.isFinite(Date.parse(event.at))) throw new StorageError('invalid');
    const saved = await tx.query(`INSERT INTO learning_log_entries(activity_id,ordinal,source_key,markdown)
      VALUES($1,$2,$3,$4) ON CONFLICT(activity_id,source_key) DO NOTHING RETURNING ordinal`,
    [activity.activityId, ordinal + 1, event.key, render(ordinal + 1, event)]);
    if (saved.rows.length) ordinal++;
  }
}

function codeDiff(previous: string, next: string) {
  const before = previous.split('\n'), after = next.split('\n');
  let start = 0, end = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  while (end < before.length - start && end < after.length - start && before.at(-1 - end) === after.at(-1 - end)) end++;
  const removed = before.slice(start, before.length - end), added = after.slice(start, after.length - end);
  if (!removed.length && !added.length) return '';
  return [`@@ -${start + 1},${removed.length} +${start + 1},${added.length} @@`,
    ...removed.map(line => '-' + line), ...added.map(line => '+' + line)].join('\n').replaceAll('\0', '\\0');
}

export async function appendWorkVersions(tx: OwnedTransaction, activity: LearningActivity,
  files: readonly WorkFile[], at: string) {
  if (!activity.course || activity.purpose === 'preview') return;
  await lockLearningLog(tx, activity.activityId);
  const events: LearningEvent[] = [];
  for (const file of files) {
    if (file.mediaType === ALU_REFLECTION_MEDIA_TYPE) {
      const reflection = parseAluReflectionFile(file);
      events.push({ key: `reflection:${file.contentId}`, kind: '学生反思', at,
        fields: reflection, sources: [`work/${file.contentId}`] });
    }
    if (file.kind !== 'code' || file.encoding !== 'utf8') continue;
    const key = `code:${file.contentId}`;
    const { rows: [known] } = await tx.query('SELECT 1 FROM learning_log_entries WHERE activity_id=$1 AND source_key=$2', [activity.activityId, key]);
    if (!known) {
      const { rows: [head] } = await tx.query('SELECT content_id,source_text FROM learning_log_work_heads WHERE activity_id=$1 AND object_id=$2',
        [activity.activityId, file.objectId]);
      const before = head ? JSON.parse(String(head.source_text)) as string : '';
      events.push({ key, at, kind: '代码版本', fields: { file: file.name, previousVersion: head?.content_id ?? null, version: file.contentId },
        diff: codeDiff(before, file.value), sources: [`work/${file.contentId}`] });
    }
    await tx.query(`INSERT INTO learning_log_work_heads VALUES($1,$2,$3,$4) ON CONFLICT(activity_id,object_id)
      DO UPDATE SET content_id=EXCLUDED.content_id,source_text=EXCLUDED.source_text
      WHERE learning_log_work_heads.content_id<>EXCLUDED.content_id`, [activity.activityId, file.objectId, file.contentId, JSON.stringify(file.value)]);
  }
  await appendLearningEvents(tx, activity, events);
}

export const generalLearningFieldNotes = `
日志条目包含原发生时间、工作区条目号和稳定来源引用，分析时只使用给出的正文。
works 中的内容版本是不可变的，运行条目指向实际受检版本。重复运行同一版本不会生成新的作品差异。
prediction 是学生在结果显示前固定的预测，reflection 是事后记录。expected 是课程预期，actual 是工具实测。
observationState=complete 只表示采样完整。helpReported=false 只表示学生未报告获得帮助。
question 中的选项来自 Agent。response 中的 choice、text 和 skip 分别表示点选、自行表达和跳过。
批量检查的计数、执行状态、检查结果和列出的反例数是不同字段，引用不代表模型已阅读原件。
`;
