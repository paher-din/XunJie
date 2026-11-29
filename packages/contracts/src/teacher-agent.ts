import { z } from 'zod';
import { teachingSkillReferenceSchema, teachingSkillReferencesSchema, type TeachingSkillReference } from './agent-skills.js';

export const teacherReleaseReferenceSchema = z.object({
  taskId: z.uuid(), releaseId: z.uuid(),
}).strict();

export const teacherChatInputContextSchema = z.object({
  teacherTarget: teacherReleaseReferenceSchema.extend({ kind: z.literal('release') }).optional(),
  /** 一条消息可以调用多个 Skill，顺序就是教师在输入框里插入的顺序。 */
  teacherSkills: teachingSkillReferencesSchema.optional(),
  /** 只有旧消息还带单数形式，读取时并入 teacherSkills；新消息不再写入。 */
  teacherSkill: teachingSkillReferenceSchema.optional(),
}).strict();
export type TeacherChatInputContext = z.infer<typeof teacherChatInputContextSchema>;

/** 新旧字段合并出当轮真正生效的 Skill；同一 Skill 只保留一次，以 teacherSkills 的版本为准。 */
export function teacherSkillSelections(context: TeacherChatInputContext): TeachingSkillReference[] {
  const merged = [...(context.teacherSkills ?? []), ...(context.teacherSkill ? [context.teacherSkill] : [])];
  return merged.filter((item, index) => merged.findIndex(other => other.skillId === item.skillId) === index);
}
