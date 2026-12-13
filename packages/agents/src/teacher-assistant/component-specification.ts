import { z } from 'zod';
import { componentAgentInterfaceSchema, componentSemanticReferenceSchema } from '@xunjie/contracts/components';
import { componentPresentationSchema, componentReturnPaths, componentStageViewSchema } from '@xunjie/contracts/course-component-design';
import { authoredComponentSchema } from './component-browser.js';
import type { ReadComponentCall } from './component-revision.js';

export const acceptanceSchema = authoredComponentSchema.pick({ requiredActions: true, checks: true }).required();
const stageRecordSchema = z.object({
  turnId: z.uuid(), originId: z.uuid().nullable(), baseId: z.uuid().nullable(), planId: z.uuid().nullable(),
  view: componentStageViewSchema, acceptance: acceptanceSchema.optional(), pauseAfterPlan: z.boolean().optional(),
  // The teacher's non-negotiables carried from the confirmed plan into the detailed design.
  constraints: z.array(z.string().trim().min(1).max(400)).max(8).optional(),
  presentation: componentPresentationSchema.optional(), returnPaths:componentReturnPaths.optional(),
  proofVerified: z.literal(true).optional(),
  stateShape: z.record(z.string(), z.unknown()).optional(),
  summary: z.string().max(500).optional(),
  tags: z.array(z.string().max(40)).max(8).optional(),
  outputFormatVersion: z.union([z.literal(1), z.literal(4)]).optional(),
  semanticReferences: z.array(componentSemanticReferenceSchema).max(16).optional(),
  agentInterface: componentAgentInterfaceSchema.optional(),
});
export type ComponentStage = z.infer<typeof stageRecordSchema>;
export async function readComponentStage(id: string, read: ReadComponentCall): Promise<ComponentStage> {
  const call = await read(id);
  const result = call?.result;
  if (call?.name === 'design_course_component' && call.state === 'closed' &&
    result?.kind === 'completed' && result.outcome === 'success') {
    const parsed = stageRecordSchema.safeParse(result.data);
    if (parsed.success) return parsed.data;
  }
  throw new Error('请从当前教师对话选择已确认的方案或详细设计。');
}

export function specificationOf(record: ComponentStage) {
  if (record.view.stage !== 'detail' || !record.acceptance) throw new Error('请先细化布局、反馈与可执行的验收情景。');
  return { title: record.view.title, goal: record.view.goal, ...record.acceptance };
}
