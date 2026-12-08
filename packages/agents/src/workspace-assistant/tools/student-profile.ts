import { z } from 'zod';
import type { AgentTool, ContextMaterial, ScenarioInput } from '@xunjie/agent-runtime';
import type { LearningActivity } from '@xunjie/contracts/learning-data';
import { conversationHistory } from '@xunjie/agent-runtime/history';
import { sameAgentSubject } from '@xunjie/contracts/agent-service';
import { StorageError } from '@xunjie/storage';
import { canonicalDigest } from '@xunjie/storage/identity';
import { completed, errored } from '../../capabilities/tool-support.js';
import { authorizedPredictionPhase, resultsHidden } from '../../teaching-stage.js';
import { resolveWorkspace, type WorkspaceToolOptions } from './module.js';

export const profileToolNames = { course: 'read_student_course_profile', platform: 'read_student_platform_profile' } as const;
type ProfileScope = keyof typeof profileToolNames;
export type StudentProfileReader = (activity: LearningActivity) => Promise<readonly ContextMaterial[]>;
export type HomeProfileReader = (input: ScenarioInput, keys?: readonly string[]) => Promise<readonly ContextMaterial[]>;
const courseInput = z.object({ courseName: z.string().trim().min(1).max(200).optional() }).strict();
const emptyInput = z.object({}).strict();
const isProfileTool = (name?: string) => name === profileToolNames.course || name === profileToolNames.platform;

export function studentProfileGuidance(location: 'home' | 'workspace') {
  const defaultTool = location === 'home' ? profileToolNames.platform : profileToolNames.course;
  return `学生明确要求查看、解读或根据自己的画像给建议时，先读已发布的画像。泛问「看一下我的画像」时先调用 ${defaultTool}。点名课程画像时用 ${profileToolNames.course}，点名平台或整体画像时用 ${profileToolNames.platform}。要看两项就分别调用。主页读取课程画像可传课程全名，工具返回多个候选时再请学生选择。画像读取用这两个专用工具。普通知识问题直接回答，过往表现确实能帮助定位卡点、选择提示深度或安排下一步时按需查阅。读取后，基于学生可见版向学生解释画像，用专业版理解证据、适用条件和辅导方式。以当前作答和课程帮助策略为准，专业版正文和内部引用留作辅导参考。缺少画像时如实说明，继续基于当前材料辅导。`;
}

export function studentProfileAvailableIn(activity: LearningActivity) {
  return !!activity.course && activity.identity.kind === 'school' && activity.purpose !== 'preview';
}

function createProfileTools(input: ScenarioInput, chooseCourse: boolean,
  read: (scope: ProfileScope, courseName?: string) => Promise<ContextMaterial | string | undefined>): AgentTool[] {
  return (['course', 'platform'] as const).map(scope => ({
    definition: { name: profileToolNames[scope], description: scope === 'course'
      ? '查看学生课程画像。用于学生要求读某门课程的画像，或需要了解该课程的学科理解、实践进展和具体卡点时。'
      : '查看学生平台画像。用于学生要求看自己的整体画像，或需要了解跨任务学习方式、推理和验证能力时。',
    inputSchema: { type: 'object', properties: scope === 'course' && chooseCourse ? {
      courseName: { type: 'string', description: '已知课程全名时填写。只有一份可读课程画像时可省略。', maxLength: 200 },
    } : {}, additionalProperties: false } },
    supportsBackground: false,
    async execute(call, ctx) {
      const courseName = scope === 'course' && chooseCourse ? courseInput.parse(call.input).courseName : undefined;
      if (scope !== 'course' || !chooseCourse) emptyInput.parse(call.input);
      if (ctx.sessionId !== input.sessionId || ctx.turnId !== input.turnId || !sameAgentSubject(ctx.identity, input.identity))
        throw new StorageError('forbidden');
      await ctx.assertActive();
      const material = await read(scope, courseName);
      if (typeof material === 'string') return errored(material);
      if (!material) return errored('暂时没有这份学生画像。');
      return completed('已找到学生画像。本轮学习资料会附上已发布的可读版本。', {
        // Keep the body out of the tool receipt and the student-facing tool trace.
        source: { ...material.source, turnId: ctx.turnId, profileDigest: material.digest }, resultWithheld: true,
      });
    },
  }));
}

export function createWorkspaceProfileTools(options: WorkspaceToolOptions, input: ScenarioInput, read: StudentProfileReader) {
  return createProfileTools(input, false, async scope => {
    const { activity, action } = await resolveWorkspace(options, input);
    if (!studentProfileAvailableIn(activity)) throw new StorageError('forbidden');
    const records = options.learning.executionRecords;
    const phase = await authorizedPredictionPhase(activity, action,
      records ? requestId => records.read(input.identity, activity.activityId, requestId) : undefined);
    if (resultsHidden(phase)) return '当前阶段需先提交预测，再查阅学生画像。';
    const key = scope === 'platform' ? 'platform' : activity.course!.courseId;
    return (await read(activity)).find(item => item.source.profileKey === key);
  });
}

export function createHomeProfileTools(input: ScenarioInput, read: HomeProfileReader) {
  return createProfileTools(input, true, async (scope, courseName) => {
    const materials = await read(input, scope === 'platform' ? ['platform'] : undefined);
    if (scope === 'platform') return materials.find(item => item.source.profileKey === 'platform');
    const courses = materials.filter(item => item.source.profileKey !== 'platform');
    const selected = courseName ? courses.filter(item => item.source.courseName === courseName) : courses;
    if (selected.length === 1) return selected[0];
    if (!courses.length) return undefined;
    const names = [...new Set(courses.map(item => item.source.courseName))].slice(0, 15).join('、');
    return `请确认要查看哪门课程。已有课程画像：${names}。`;
  });
}

export async function requestedStudentProfileMaterials(input: ScenarioInput, read: (keys: readonly string[]) => Promise<readonly ContextMaterial[]>) {
  const receipts = conversationHistory(input.sessionState).flatMap(entry => {
    if (entry.turnId !== input.turnId || !isProfileTool(entry.toolName) || entry.toolOutcome !== 'success') return [];
    return (entry.sources ?? []).flatMap(({ source }) => {
      const receipt = source.source;
      if (source.kind !== 'tool-call' || source.toolName !== entry.toolName || !receipt
        || typeof receipt !== 'object' || Array.isArray(receipt) || receipt.kind !== 'student-profile'
        || receipt.turnId !== input.turnId || typeof receipt.profileKey !== 'string' || typeof receipt.profileDigest !== 'string') return [];
      return [receipt];
    });
  });
  if (!receipts.length) return [];
  const materials = await read([...new Set(receipts.map(receipt => String(receipt.profileKey)))]).catch(() => []);
  return materials.filter(item => receipts.some(receipt => canonicalDigest(receipt)
    === canonicalDigest({ ...item.source, turnId: input.turnId, profileDigest: item.digest })))
    .map(item => ({ ...item, source: { ...item.source, turnId: input.turnId } }));
}
