import { compareTeacherDraftSave, type TeacherDesignCommand, type TeacherDesignPrefill,
  type teacherDraftSchema, type TeacherDraftFields } from '@xunjie/contracts/teacher-agent';
import type { z } from 'zod';

type Draft = z.infer<typeof teacherDraftSchema>;
type MergeSave = Pick<Extract<TeacherDesignCommand, { action: 'save' }>, 'fields' | 'merge'>;

export async function mergeTeacherDraftSave(input: MergeSave, before: Draft, latest: Draft,
  blocked: Iterable<string>, publishChanged: boolean, write: (fields: TeacherDraftFields) => Promise<Draft>,
  attachments?: TeacherDesignPrefill['attachments'], proposedFields = input.fields) {
  const { fields, conflicts, changedFields } = compareTeacherDraftSave(before.fields, latest.fields,
    input.fields, input.merge?.workingFields);
  const forbidden = new Set(blocked);
  const scopeChanged = publishChanged || before.baseReleaseId !== latest.baseReleaseId;
  for (const field of changedFields) {
    if ((scopeChanged || forbidden.has(field)) && !conflicts.includes(field)) conflicts.push(field);
  }
  if (conflicts.length) {
    const review: TeacherDesignPrefill = { status: 'prefilled', courseId: latest.courseId, prefillId: input.merge!.prefillId,
      target: { kind: 'draft', draftId: latest.draftId, revision: latest.revision },
      before: before.fields, fields: proposedFields, conflicts, ...(attachments ? { attachments } : {}) };
    return review;
  }
  const draft = changedFields.length ? await write(fields) : latest;
  return { status: 'merged' as const, draft, beforeRevision: latest.revision, changedFields };
}
