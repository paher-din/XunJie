import { z } from 'zod';
import { learningTargetSchema, spaceIdentitySchema } from './spaces.js';

export const createActivitySchema = z.object({ requestId: z.uuid(), goal: z.string().max(4000),
  question: z.string().max(10000), references: z.array(z.object({ kind: z.literal('url'),
    url: z.url().refine(value => /^https:\/\//.test(value)), label: z.string().min(1).max(300) }).strict()).max(50),
}).strict().refine(value => !!(value.goal.trim() || value.question.trim() || value.references.length));
export type CreateActivity = z.infer<typeof createActivitySchema>;

/** Activities without a course carry neither a release nor course progress. */
export const standaloneActivitySchema = z.object({ activityId: z.uuid(), identity: spaceIdentitySchema,
  target: learningTargetSchema, goal: z.string(), question: z.string(), references: createActivitySchema.shape.references,
  status: z.enum(['open', 'closed']), createdAt: z.string(), course: z.undefined().optional(), purpose: z.literal('preview').optional(),
  completedObjectives: z.undefined().optional(),
}).strict();
export const standaloneHomeActivityListSchema = z.object({
  activities: z.array(standaloneActivitySchema),
  projectTitles: z.record(z.uuid(), z.string().min(1).max(300)),
}).strict();
