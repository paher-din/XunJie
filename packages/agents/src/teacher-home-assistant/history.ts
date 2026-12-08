import { canonicalDigest } from '@xunjie/storage/identity';
import type { Facts, HistoryEntry, ScenarioInput } from '@xunjie/agent-runtime';
import type { TeacherHomePort } from './ports.js';

const object = (value: unknown): Facts | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Facts : undefined;

/**
 * A revoked course or a removed roster must not keep answering through earlier tool receipts.
 * Every teacher-home source names the course it came from, and this pass drops any entry whose
 * courses are no longer in the teacher's current catalog.
 */
export async function authorizeTeacherHomeHistory(input: ScenarioInput, history: readonly HistoryEntry[],
  port: TeacherHomePort): Promise<HistoryEntry[]> {
  const catalog = await port.courses(input.identity).catch(() => null);
  if (!catalog) return [...history];
  const allowed = new Set(catalog.map(course => course.courseId));
  const checked = new Map<string, boolean>();

  function permits(source: Facts): boolean {
    if (source.kind === 'tool-call') {
      const nested = object(source.source);
      return nested ? permits(nested) : true;
    }
    if (source.kind === 'teacher-home-course')
      return typeof source.courseId === 'string' && allowed.has(source.courseId);
    if (source.kind === 'teacher-home-submission')
      return typeof source.courseId === 'string' && allowed.has(source.courseId);
    if (source.kind === 'teacher-home-catalog')
      return Array.isArray(source.courseIds) && source.courseIds.every(id => typeof id === 'string' && allowed.has(id));
    return true;
  }
  function cached(source: Facts) {
    const key = canonicalDigest(source);
    let value = checked.get(key);
    if (value === undefined) {
      try { value = permits(source); } catch { value = false; }
      checked.set(key, value);
    }
    return value;
  }

  const kept: HistoryEntry[] = [];
  const dropped: string[] = [];
  for (const entry of history) {
    if ((entry.sources ?? []).every(({ source }) => cached(source))) kept.push(entry);
    else dropped.push(entry.id);
  }
  if (!dropped.length) return kept;
  kept.push({ id: 'authorization-notice:' + canonicalDigest([...dropped].sort()), version: 1, role: 'user',
    text: `前文有 ${dropped.length} 条记录因来源课程或名单当前不可访问，已从本轮模型上下文移除。`
      + '不得推断其正文、结果或学生表现；如问题依赖这些记录，请说明缺口并从其余获准材料继续。' });
  return kept;
}
