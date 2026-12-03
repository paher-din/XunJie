import { z } from 'zod';

/** The catalog lists release summaries; opening a release loads its materials, components and execution plan. */
export const courseDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const courseDeadlineSchema = z.iso.datetime({ offset: true }).optional();
export const courseReleaseSummarySchema = z.object({
  releaseId: z.uuid(), contentDigest: courseDigestSchema, objectives: z.array(z.string().min(1).max(500)),
  publishedAt: z.string(), deadlineAt: courseDeadlineSchema,
  /** Present on the authenticated member catalog so the card status shares its one request. */
  submitted: z.boolean().optional(),
}).strict();
export type CourseReleaseSummary = z.infer<typeof courseReleaseSummarySchema>;

export const courseTaskSchema = z.object({
  taskId: z.uuid(), title: z.string().min(1).max(300), summary: z.string().max(4000),
  releases: z.array(courseReleaseSummarySchema),
  readableHistory: z.array(z.uuid()).optional(),
}).strict();
export type CourseTask = z.infer<typeof courseTaskSchema>;

export const courseSchema = z.object({
  courseId: z.uuid(), name: z.string().min(1).max(200), tasks: z.array(courseTaskSchema),
}).strict();
export type Course = z.infer<typeof courseSchema>;

export const courseCatalogSchema = z.object({
  courses: z.array(courseSchema),
  checkedAt: z.iso.datetime().optional(),
  offline: z.literal(true).optional(),
}).strict();
export type CourseCatalog = z.infer<typeof courseCatalogSchema>;

export const createCourseActivitySchema = z.object({ requestId: z.uuid(), releaseId: z.uuid(), purpose: z.literal('preview').optional() }).strict();
export type CreateCourseActivity = z.infer<typeof createCourseActivitySchema>;
