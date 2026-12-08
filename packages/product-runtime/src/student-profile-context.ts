import { isStudentAgentMarkdown, parseStudentAgentProfile, parseStudentProfileDocument, studentAgentGuidanceHeading, studentAgentNoGuidance,
  studentAgentNoObservations, studentAgentObservationsHeading, type LearningActivity, type StudentAgentProfile } from '@xunjie/contracts/learning-data';
import type { ContextMaterial, Facts } from '@xunjie/agent-runtime';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { StudentProfiles } from '@xunjie/learning-space/learning-data';
import { canonicalDigest } from '@xunjie/storage/identity';

export function legacyStudentAgentMarkdown(agent: StudentAgentProfile) {
  return [
    '## 概览', '', agent.summary, '', studentAgentObservationsHeading, '',
    ...(agent.observations.length ? agent.observations.map(item => [
      `- ${item.statement}`, item.conditions,
      item.basis === 'needs-confirmation' ? '仍待确认。' : '',
      item.evidence.join(' '),
    ].filter(Boolean).join(' ')) : [studentAgentNoObservations]),
    '', studentAgentGuidanceHeading, '',
    ...(agent.guidance.length ? agent.guidance.map(item => [
      `- 适用情境为「${item.trigger}」。${item.action}`,
      item.avoid ?? '', item.evidence.join(' '),
    ].filter(Boolean).join(' ')) : [studentAgentNoGuidance]),
  ].join('\n');
}
export function studentAgentEvidence(markdown?: string, legacyMarkdown?: string) {
  try {
    const document = markdown ? parseStudentProfileDocument(markdown) : null;
    if (document) return isStudentAgentMarkdown(document.agent) ? document.agent : undefined;
    if (!legacyMarkdown) return undefined;
    if (isStudentAgentMarkdown(legacyMarkdown)) return legacyMarkdown;
    return legacyStudentAgentMarkdown(parseStudentAgentProfile(legacyMarkdown));
  } catch {
    return undefined;
  }
}

type ProfileStore = Pick<StudentProfiles, 'profileHistory'>;

export async function studentProfileMaterials(profiles: ProfileStore, activity: LearningActivity): Promise<ContextMaterial[]> {
  if (!activity.course || activity.identity.kind !== 'school' || activity.purpose === 'preview') return [];
  return profileMaterials(profiles, activity.identity, { activityId: activity.activityId, courseId: activity.course.courseId },
    [activity.course.courseId, 'platform']);
}

export async function profileMaterials(profiles: ProfileStore, identity: SpaceIdentity, scope: Facts,
  keys: readonly string[]): Promise<ContextMaterial[]> {
  if (identity.kind !== 'school' || !keys.length) return [];
  const subject = canonicalDigest([identity.environmentId, identity.spaceId, identity.principalId]);
  const histories = await Promise.all(keys.map(async profileKey => {
    const target = profileKey === 'platform' ? { kind: 'platform' as const } : { kind: 'course' as const, courseId: profileKey };
    return profiles.profileHistory(identity, target).catch(() => null);
  }));
  return histories.flatMap(history => {
    if (!history) return [];
    const profileKey = history.target.kind === 'platform' ? 'platform' : history.target.courseId;
    const selected = history.versions.find(version => version.version === history.effectiveVersion);
    if (!selected) return [];
    const content = [selected.studentMarkdown ? '# 学生可见版\n\n' + selected.studentMarkdown : '',
      selected.professionalMarkdown ? '# 专业版\n\n' + selected.professionalMarkdown : ''].filter(Boolean).join('\n\n');
    if (!content) return [];
    const source = { kind: 'student-profile', subject, ...scope, profileKey, version: selected.version,
      ...(profileKey !== 'platform' ? { courseName: selected.courseName } : {}) };
    const sourceId = 'student-profile:' + canonicalDigest(source);
    return [{ materialId: 'M-' + canonicalDigest(sourceId).slice(0, 24), sourceId,
      kind: 'private-material' as const, author: 'model' as const, label: profileKey === 'platform' ? '学生平台画像' : '学生课程画像',
      version: String(selected.version), range: null, digest: canonicalDigest(content), content,
      readState: 'included' as const, citationAllowed: false, source }];
  });
}
