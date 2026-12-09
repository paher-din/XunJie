import { createTeacherDesign, teacherDesignMigration } from './teacher-design.js';
import { createTeacherUploads } from './teacher-upload.js';
import { createTeacherPublications, publicationCatalogVisibility, publicationReadability, publicationVisibilityJoin,
  teacherPublicationMigration, courseMaterialDedupMigration, type TeacherPublication } from './teacher-publication.js';
import { courseInboxMigration, createCourseInbox } from './inbox.js';
import { contentResourceId, contentSha256 } from '../content-address.js';
import { courseComponentReferenceVerificationSchema } from '@xunjie/contracts/courses';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { parseTeachingSkillPackage } from '../skill-packages.js';
import { StorageError } from '@xunjie/storage';
import type { Migration, OwnedStorage, OwnedTransaction } from '@xunjie/storage';
import {
  courseAccessInputSchema, courseActivityBindingSchema, courseBindingStateSchema, courseImportSchema,
  courseMaterialContentSchema, courseReferenceTextSourceSchema, courseRegistrationResultSchema, courseReleaseSchema,
  courseDigestSchema, courseMaterialSchema, courseReferenceVerificationSchema,
} from '@xunjie/contracts/courses';
import type {
  CourseAccessInput, CourseBindingPointer, CourseBindingState, CourseConfirmInput, CoursePrepareInput,
  CourseRegistrationResult, CourseRelease, CourseStarterWork, CourseCapability, CourseImport,
} from '@xunjie/contracts/courses';
import { spaceIdentitySchema, learningTargetSchema } from '@xunjie/contracts/spaces';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { canonicalValue, courseExecutionPlanBasis, courseExecutionPlanSchema, isCourseExecutionPlanV2 } from '@xunjie/contracts/execution';
import { spaceMigrations, memberPermissionMigration } from '../spaces/index.js';
import { memberAgentBindingMigration } from '../spaces/agent-bindings.js';
import { referenceTextSelection, referenceSelectionDigest } from '../reference-text.js';
import { componentBindingsSchema, componentPreparationReportSubmissionSchema, manifestAlgorithm, manifestOperations, manifestSession } from '@xunjie/contracts/components';
import type { ComponentBinding } from '@xunjie/contracts/components';
import { createCourseExecutionDesign, courseDeploymentMigration, validateCourseDeployments, verifyCourseExecutionDesign, assertCourseDeploymentPrepared, listCourseDeploymentsByDigest } from './execution-design.js';
import type { CoursePublicationOptions } from './execution-design.js';
export type { CoursePublicationOptions } from './execution-design.js';
import { createComponents, componentMigration, componentStatusMigration, componentReportMigration } from './components.js';

export const courseMigrations: readonly Migration[] = [{ version: 5, name: 'course-catalog-and-releases', sql: `
  CREATE TABLE courses (course_id uuid PRIMARY KEY,space_id uuid NOT NULL REFERENCES spaces(id),
    name text NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp());
  CREATE TABLE course_tasks (task_id uuid PRIMARY KEY,course_id uuid NOT NULL REFERENCES courses(course_id),
    title text NOT NULL,summary text NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp());
  CREATE TABLE course_releases (release_id uuid PRIMARY KEY,task_id uuid NOT NULL REFERENCES course_tasks(task_id),
    content_digest text NOT NULL,content jsonb NOT NULL,
    published_at timestamptz NOT NULL DEFAULT clock_timestamp());
  CREATE TABLE course_release_materials (release_id uuid NOT NULL REFERENCES course_releases(release_id),
    material_id uuid NOT NULL,access text NOT NULL CHECK(access IN ('student','private')),
    title text NOT NULL,media_type text NOT NULL,sha256 text NOT NULL,byte_length bigint NOT NULL,
    PRIMARY KEY(release_id,material_id));
` }, { version: 6, name: 'course-access-and-activity-bindings', sql: `
  CREATE TABLE course_access (course_id uuid NOT NULL REFERENCES courses(course_id),space_id uuid NOT NULL,
    principal_id uuid NOT NULL,active boolean NOT NULL,updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(course_id,principal_id));
  CREATE TABLE course_activity_associations (association_id uuid PRIMARY KEY,
    course_id uuid NOT NULL,task_id uuid NOT NULL,release_id uuid NOT NULL,space_id uuid NOT NULL,
    principal_id uuid NOT NULL,identity jsonb NOT NULL,activity_environment_id uuid NOT NULL,
    activity_service_id uuid NOT NULL,activity_id uuid NOT NULL,request_id uuid NOT NULL,
    input_digest text NOT NULL,state text NOT NULL CHECK(state IN ('prepared','accepted','rejected')),
    binding jsonb,error text,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp());
  CREATE TABLE course_registrations (request_id uuid PRIMARY KEY,
    release_id uuid NOT NULL REFERENCES course_releases(release_id),input_digest text NOT NULL,
    result jsonb NOT NULL,registered_at timestamptz NOT NULL DEFAULT clock_timestamp());
` }];

/** The school/course owner migration set: existing space versions plus the course domain. */
export const spaceCourseMigrations: readonly Migration[] = [...spaceMigrations, ...courseMigrations, componentMigration, componentStatusMigration, componentReportMigration, memberAgentBindingMigration, courseDeploymentMigration, memberPermissionMigration, teacherDesignMigration, teacherPublicationMigration, courseMaterialDedupMigration, courseInboxMigration];

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const uuid = z.uuid();
const digestSchema = courseDigestSchema;
const fail = (code: 'forbidden' | 'invalid' | 'missing' | 'corrupt' | 'identity-conflict'): never => {
  throw new StorageError(code);
};

const storedMaterialSchema = z.object({
  materialId: uuid, title: z.string().min(1).max(300), mediaType: z.string().min(1).max(200),
  access: z.enum(['student', 'private']), sha256: digestSchema,
  byteLength: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  chunked: z.literal(true).optional(),
  previewPath: courseMaterialSchema.shape.previewPath,
}).strict();
const storedContentSchema = z.object({
  formatVersion: z.literal(1), courseId: uuid, taskId: uuid, releaseId: uuid,
  objectives: courseReleaseSchema.shape.objectives, requirements: courseReleaseSchema.shape.requirements,
  materials: z.array(storedMaterialSchema), starterWorks: z.array(z.object({
    workId: uuid, title: z.string().min(1).max(300), description: z.string().max(4000), materialId: uuid.nullable(),
  }).strict()).max(50), capabilities: z.array(z.object({
    kind: z.enum(['component', 'executor']), objectId: uuid, version: z.number().int().positive(),
  }).strict()).max(50), components: componentBindingsSchema.optional(),
  skills: courseReleaseSchema.shape.skills,
  executionPlan: courseExecutionPlanSchema.optional(),
  helpPolicy: courseReleaseSchema.shape.helpPolicy,
  deadlineAt: courseReleaseSchema.shape.deadlineAt,
  taskTitle: courseReleaseSchema.shape.taskTitle.optional(),
  taskContent: courseReleaseSchema.shape.taskContent,
  checklist: courseReleaseSchema.shape.checklist,
}).strict();
type StoredContent = z.infer<typeof storedContentSchema>;

function contentDigest(content: StoredContent): string { return digest(content); }

function parseContent(value: unknown): StoredContent {
  try {
    const content = storedContentSchema.parse(value);
    for (const skill of content.skills ?? []) parseTeachingSkillPackage({ requestId: skill.skillId, skillId: skill.skillId,
      source: skill.source, packageVersion: skill.packageVersion, files: skill.files });
    return content;
  } catch { return fail('corrupt'); }
}

function studentMaterials(content: StoredContent) {
  return content.materials.filter(item => item.access === 'student')
    .map(({ access: _access, ...material }) => material);
}

/** The plan and configuration digests share the contract's canonicalisation rule. */
const configurationDigest = (configuration: unknown) => digest(canonicalValue(configuration));
/** `courseExecutionPlanBasis` already returns canonical keys, so this is the one plan digest in the product. */
const planDigest = (plan: Parameters<typeof courseExecutionPlanBasis>[0]) => digest(courseExecutionPlanBasis(plan));

/** The operations a bound component really declares, so a plan cannot hide or invent one. */
function declaredOperations(manifest: ComponentBinding['definition']['manifest']): string[] {
  return manifestOperations(manifest);
}

/**
 * A published plan keeps its meaning only while it still describes the components it was reviewed
 * with. The plan is part of the immutable release content, so this check runs before anything is stored.
 */
function verifyExecutionPlan(content: StoredContent) {
  const plan = content.executionPlan;
  if (!plan) return;
  if (isCourseExecutionPlanV2(plan)) return verifyCourseExecutionDesign(plan, content.components ?? []);
  const bindings = content.components ?? [];
  if (!bindings.length) fail('invalid');
  if (planDigest(plan) !== plan.planDigest) fail('invalid');
  // A plan covers every bound component or none at all; a partial plan would leave one run unruled.
  if (new Set(bindings.map(item => item.key)).size !== plan.components.length
    || bindings.some(item => !plan.components.some(planned => planned.key === item.key))) fail('invalid');
  for (const planned of plan.components) {
    const binding = bindings.find(item => item.key === planned.key)!;
    const manifest = binding.definition.manifest;
    if (planned.definitionDigest !== binding.definition.digest) fail('invalid');
    if (planned.configurationDigest !== configurationDigest(binding.configuration)) fail('invalid');
    const declared = declaredOperations(manifest);
    // Non-executable components still pin their identity and configuration, with no invented run.
    if (declared.length !== planned.operations.length
      || declared.some(id => !planned.operations.includes(id))) fail('invalid');
  }
  // A plan may narrow what the components declare; it may never grant itself a capability they lack.
  const declaredCapabilities = new Set(bindings.flatMap(item => [...item.definition.manifest.requiredCapabilities] as string[]));
  if (plan.capabilities.some(capability => capability !== 'native-session' && !declaredCapabilities.has(capability))) fail('invalid');
  const sessions = bindings.filter(item => manifestSession(item.definition.manifest) !== undefined);
  const browser = bindings.filter(item => declaredOperations(item.definition.manifest).length > 0 && !sessions.includes(item));
  if (plan.locations.includes('browser') ? browser.length === 0 : browser.length > 0) fail('invalid');
  if (plan.locations.includes('native') ? sessions.length === 0 : sessions.length > 0) fail('invalid');
  const native = plan.resources.native;
  // A plan may ask for less than the adapter enforces, never for more than it can hold.
  for (const item of sessions) {
    const session = manifestSession(item.definition.manifest);
    if (!session || !native) continue;
    const budget = session.budgets;
    if (native.memoryMiB > budget.memoryMiB || native.operationTimeoutMs > budget.operationTimeoutMs
      || native.maxMs > budget.maxMs) fail('invalid');
  }
  if (plan.remote && !sessions.some(item => {
    const session = manifestSession(item.definition.manifest);
    if (!session) return false;
    return session.adapterId === plan.remote!.adapter.adapterId
      && session.adapterVersion === plan.remote!.adapter.adapterVersion;
  })) fail('invalid');
}

function taskDetails(content: StoredContent) {
  return { ...(content.taskContent !== undefined ? { taskContent: content.taskContent } : {}),
    ...(content.checklist ? { checklist: content.checklist } : {}),
    ...(content.deadlineAt ? { deadlineAt: content.deadlineAt } : {}) };
}

function bindingOf(associationId: string, courseName: string, taskTitle: string, content: StoredContent) {
  return courseActivityBindingSchema.parse({ associationId, courseId: content.courseId, courseName,
    taskId: content.taskId, taskTitle, releaseId: content.releaseId, contentDigest: contentDigest(content),
    objectives: content.objectives, requirements: content.requirements, materials: studentMaterials(content),
    starterWorks: content.starterWorks, capabilities: content.capabilities, helpPolicy: content.helpPolicy, ...taskDetails(content),
    ...(content.components ? { components: content.components } : {}),
    ...(content.skills ? { skills: content.skills } : {}),
    ...(content.executionPlan ? { executionPlan: content.executionPlan } : {}) });
}

const bindingRowSchema = z.object({
  association_id: uuid, course_id: uuid, task_id: uuid, release_id: uuid, space_id: uuid, principal_id: uuid,
  identity: z.unknown(), activity_environment_id: uuid, activity_service_id: uuid, activity_id: uuid,
  request_id: uuid, input_digest: z.string(), state: z.enum(['prepared', 'accepted', 'rejected']),
  binding: z.unknown(), error: z.string().nullable(),
});

function associationState(row: Record<string, unknown>): CourseBindingState {
  const parsed = bindingRowSchema.parse(row);
  return courseBindingStateSchema.parse({ associationId: parsed.association_id, state: parsed.state,
    binding: parsed.binding ?? null, error: parsed.error });
}

function decodeBase64(value: string): Buffer {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return fail('invalid');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) return fail('invalid');
  return bytes;
}

function planImport(value: unknown, includePreviewPaths = true) {
  let input: CourseImport;
  try { input = courseImportSchema.parse(value); } catch { return fail('invalid'); }
  const materialIds = new Set<string>(), paths = new Set<string>(), workIds = new Set<string>();
  for (const material of input.release.materials) {
    if (materialIds.has(material.materialId) || paths.has(material.path)) fail('invalid');
    materialIds.add(material.materialId); paths.add(material.path);
  }
  for (const work of input.release.starterWorks) {
    if (workIds.has(work.workId)) fail('invalid');
    workIds.add(work.workId);
  }
  const studentIds = new Set(input.release.materials.filter(item => item.access === 'student').map(item => item.materialId));
  if (input.release.starterWorks.some(work => work.materialId !== null && !studentIds.has(work.materialId))) fail('invalid');
  const groupedPreview = includePreviewPaths && input.release.materials.some(material =>
    material.mediaType === 'text/html' || /\.html?$/i.test(material.path) || /\.html?$/i.test(material.title));
  const materials: StoredContent['materials'] = input.release.materials.map(material => ({ materialId: material.materialId,
    title: material.title, mediaType: material.mediaType, access: material.access,
    sha256: material.sha256, byteLength: material.byteLength, ...(material.chunked ? { chunked: true as const } : {}),
    ...(groupedPreview && !material.path.endsWith('/' + material.materialId) ? { previewPath: material.path } : {}) }));
  // Key order is part of the persisted content digest; follow storedContentSchema exactly.
  const content: StoredContent = { formatVersion: 1, courseId: input.course.courseId, taskId: input.task.taskId,
    releaseId: input.release.releaseId, objectives: input.release.objectives, requirements: input.release.requirements,
    materials, starterWorks: input.release.starterWorks as CourseStarterWork[], capabilities: input.release.capabilities as CourseCapability[],
    ...(input.release.components ? { components: input.release.components } : {}),
    ...(input.release.skills ? { skills: input.release.skills } : {}),
    ...(input.release.executionPlan ? { executionPlan: input.release.executionPlan } : {}),
    helpPolicy: input.release.helpPolicy,
    ...(input.release.deadlineAt ? { deadlineAt: input.release.deadlineAt } : {}),
    ...(input.release.taskContent !== undefined ? { taskTitle: input.task.title, taskContent: input.release.taskContent } : {}),
    ...(input.release.checklist ? { checklist: input.release.checklist } : {}) };
  storedContentSchema.parse(content);
  for (const skill of content.skills ?? []) parseTeachingSkillPackage({ requestId: skill.skillId, skillId: skill.skillId,
    source: skill.source, packageVersion: skill.packageVersion, files: skill.files });
  verifyExecutionPlan(content);
  return { input, content, materials, contentHash: contentDigest(content) };
}
function registrationFingerprint(plan: ReturnType<typeof planImport>) {
  return digest({ course: plan.input.course, task: plan.input.task,
    release: { releaseId: plan.input.release.releaseId, contentHash: plan.contentHash,
      materials: plan.materials.map(item => ({ materialId: item.materialId, access: item.access,
        sha256: item.sha256, byteLength: item.byteLength, mediaType: item.mediaType })) } });
}
function readImportResources(input: CourseImport, resourcesAlreadyPresent: ReadonlySet<string>): Map<string, Buffer> {
  const uploaded = new Map<string, Buffer>();
  for (const resource of input.resources) {
    if (uploaded.has(resource.path)) fail('invalid');
    uploaded.set(resource.path, decodeBase64(resource.contentBase64));
  }
  if (uploaded.size !== input.release.materials.filter(material => !resourcesAlreadyPresent.has(material.materialId)).length) fail('invalid');
  for (const material of input.release.materials) {
    if (resourcesAlreadyPresent.has(material.materialId)) continue;
    const bytes = uploaded.get(material.path);
    if (!bytes || bytes.byteLength !== material.byteLength
      || createHash('sha256').update(bytes).digest('hex') !== material.sha256) fail('invalid');
  }
  return uploaded;
}

/** Only this module writes course facts; learning data reaches it through the narrow authority interface. */
export function createCourses(storage: OwnedStorage, spaces: { authorize(identity: SpaceIdentity): Promise<void>;
  hasMemberPermission?(identity: SpaceIdentity, permission: 'course.manage'): Promise<boolean>;
  schoolSpace(): Promise<string> }, publication: CoursePublicationOptions = {}) {
  const components = createComponents(storage);
  const teacherPublications = createTeacherPublications(storage);
  const inbox = createCourseInbox(storage);
  const teacherUploads = createTeacherUploads(storage);
  async function accessActive(identity: SpaceIdentity, courseId: string): Promise<boolean> {
    const { rows } = await storage.read('SELECT 1 FROM course_access WHERE course_id=$1 AND space_id=$2 AND principal_id=$3 AND active',
      [courseId, identity.spaceId, identity.principalId]);
    return rows.length > 0;
  }
  /** Host-only current course eligibility check used by controlled inspection; no student route exposes it. */
  async function hasAccess(identity: SpaceIdentity, courseId: string): Promise<boolean> {
    await spaces.authorize(identity); uuid.parse(courseId);
    return accessActive(identity, courseId);
  }
  async function courseInSchool(identity: SpaceIdentity, courseId: string): Promise<boolean> {
    await spaces.authorize(identity); uuid.parse(courseId);
    if (identity.kind !== 'school') return false;
    const { rows } = await storage.read('SELECT 1 FROM courses WHERE course_id=$1 AND space_id=$2',
      [courseId, identity.spaceId]);
    return rows.length > 0;
  }
  /** Host-only fixed activity-to-course fact used for controlled inspection authorization. */
  async function courseForActivity(identity: SpaceIdentity, activityId: string): Promise<string | null> {
    await spaces.authorize(identity); uuid.parse(activityId);
    const { rows: [row] } = await storage.read(`SELECT course_id FROM course_activity_associations
      WHERE activity_id=$1 AND space_id=$2 AND principal_id=$3 AND state='accepted' ORDER BY created_at LIMIT 1`,
      [activityId, identity.spaceId, identity.principalId]);
    return row ? String(row.course_id) : null;
  }
  async function releaseRow(releaseId: string) {
    const { rows: [row] } = await storage.read(`SELECT r.content_digest,r.content,r.published_at,t.task_id,
      COALESCE(r.content->>'taskTitle',r.task_title,t.title) AS task_title,
      c.course_id,c.name AS course_name,c.space_id FROM course_releases r JOIN course_tasks t ON t.task_id=r.task_id
      JOIN courses c ON c.course_id=t.course_id WHERE r.release_id=$1`, [releaseId]);
    return row as { content_digest: string; content: unknown; published_at: Date; task_id: string; task_title: string;
      course_id: string; course_name: string; space_id: string } | undefined;
  }
  async function materialRows(releaseId: string) {
    const { rows } = await storage.read(`SELECT material_id,resource_id,access,title,media_type,sha256,byte_length
      FROM course_release_materials WHERE release_id=$1 ORDER BY material_id`, [releaseId]);
    return rows;
  }
  async function readMaterialResource(resourceId: string) {
    try {
      return await teacherUploads.metadata(resourceId) ? await teacherUploads.read(resourceId) : await storage.readResource(resourceId);
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      if (['missing', 'resource-gone'].includes(error.code)) return fail('missing');
      if (error.code === 'corrupt') return fail('corrupt');
      throw error;
    }
  }
  async function verifyMaterialBytes(ids: string[]) {
    for (const id of ids) {
      try { await readMaterialResource(id); }
      catch (error) {
        throw error;
      }
    }
  }
  async function ensureStudentResources(content: StoredContent) {
    const rows = await materialRows(content.releaseId);
    await verifyMaterialBytes(studentMaterials(content).map(item =>
      String(rows.find(row => row.material_id === item.materialId)?.resource_id ?? item.materialId)));
  }
  async function authorizedRelease(identity: SpaceIdentity, releaseId: string, teacherCourseId?: string) {
    await spaces.authorize(identity);
    const row = await releaseRow(releaseId);
    if (!row || row.space_id !== identity.spaceId) return fail('missing');
    if (teacherCourseId ? identity.kind !== 'school' || row.course_id !== teacherCourseId
      : !await accessActive(identity, row.course_id) || !await teacherPublications.allows(identity.principalId, releaseId)) return fail('forbidden');
    if (teacherCourseId) {
      const settings = await teacherPublications.settings(releaseId);
      if (settings && settings.teacherId !== identity.principalId) return fail('forbidden');
    }
    const content = parseContent(row.content);
    if (content.releaseId !== releaseId || content.courseId !== row.course_id || content.taskId !== row.task_id
      || contentDigest(content) !== row.content_digest) fail('corrupt');
    return { row, content };
  }

  async function registerRelease(value: unknown, guard?: (tx: OwnedTransaction) => Promise<void>,
    distribution?: TeacherPublication, existingMaterials: ReadonlySet<string> = new Set(),
    materialResources: ReadonlyMap<string, string> = new Map()): Promise<CourseRegistrationResult> {
    let plan = planImport(value);
    if (plan.materials.some(material => material.previewPath)) {
      const known = await releaseRow(plan.content.releaseId);
      if (known && known.content_digest !== plan.contentHash) {
        const previousPlan = planImport(value, false);
        if (known.content_digest === previousPlan.contentHash) plan = previousPlan;
      }
    }
    const { input, content, materials, contentHash } = plan;
    const fingerprint = distribution ? digest([registrationFingerprint(plan), distribution]) : registrationFingerprint(plan);
    // A repeated operation returns its stored result before any resource file is needed.
    const existing = await storage.receipt(input.requestId, fingerprint);
    if (existing) {
      const result = courseRegistrationResultSchema.safeParse(existing.result);
      return result.success ? result.data : fail('identity-conflict');
    }
    const alreadyPresent = new Set([...existingMaterials, ...materialResources.keys()]);
    const resources = readImportResources(input, alreadyPresent);
    for (const binding of content.components ?? []) {
      await components.assertEnabled(binding.definition.manifest.componentId, binding.definition.manifest.version);
      await components.verify(binding.definition);
      if (binding.materialIds.some(id => !studentMaterials(content).some(material => material.materialId === id))) fail('invalid');
    }
    const paths = new Map(input.release.materials.map(item => [item.materialId, item.path]));
    const spaceId = await spaces.schoolSpace();
    for (const material of materials) {
      const assigned = materialResources.get(material.materialId);
      if (assigned) {
        const bytes = await readMaterialResource(assigned);
        if (bytes.byteLength !== material.byteLength || contentSha256(bytes) !== material.sha256) fail('corrupt');
        continue;
      }
      if (existingMaterials.has(material.materialId)) {
        const bytes = await readMaterialResource(material.materialId);
        if (bytes.byteLength !== material.byteLength || contentSha256(bytes) !== material.sha256) fail('corrupt');
        continue;
      }
      if (material.chunked) fail('invalid');
      const bytes = resources.get(paths.get(material.materialId)!)!;
      const resourceId = contentResourceId(material.sha256, material.byteLength);
      const reference = await storage.stageResource({ uploadId: resourceId,
        scope: `course/${content.courseId}`, bytes,
        mediaType: 'application/octet-stream', contentVersion: 1 });
      if (reference.resourceId !== resourceId || reference.sha256 !== material.sha256
        || reference.byteLength !== material.byteLength) fail('invalid');
    }
    const receipt = await storage.request({ requestId: input.requestId, fingerprint }, async tx => {
      await guard?.(tx);
      // A stored preparation is historical evidence; disabled or unavailable school targets cannot
      // authorize a new publication. Cached successful requests return before this fresh check.
      if (content.executionPlan && isCourseExecutionPlanV2(content.executionPlan))
        await assertCourseDeploymentPrepared(storage, { courseId: content.courseId, taskId: content.taskId,
          releaseId: content.releaseId, plan: content.executionPlan, components: content.components ?? [] }, publication);
      const { rows: [course] } = await tx.query('SELECT space_id,name FROM courses WHERE course_id=$1', [content.courseId]);
      if (course) {
        if (course.space_id !== spaceId || course.name !== input.course.name) fail('identity-conflict');
      } else {
        await tx.query('INSERT INTO courses(course_id,space_id,name) VALUES($1,$2,$3) ON CONFLICT(course_id) DO NOTHING',
          [content.courseId, spaceId, input.course.name]);
        const { rows: [created] } = await tx.query('SELECT space_id,name FROM courses WHERE course_id=$1', [content.courseId]);
        if (!created || created.space_id !== spaceId || created.name !== input.course.name) fail('identity-conflict');
      }
      const { rows: [task] } = await tx.query('SELECT course_id,title,summary FROM course_tasks WHERE task_id=$1 FOR UPDATE', [content.taskId]);
      if (task) {
        if (task.course_id !== content.courseId || (!distribution?.previousReleaseId
          && (task.title !== input.task.title || task.summary !== input.task.summary))) {
          fail('identity-conflict');
        }
        if (distribution?.previousReleaseId) {
          const { rows: [latest] } = await tx.query(`SELECT release_id FROM course_releases WHERE task_id=$1
            ORDER BY published_at DESC,release_id LIMIT 1`, [content.taskId]);
          if (latest?.release_id !== distribution.previousReleaseId) throw new StorageError('conflict');
          await tx.query('UPDATE course_tasks SET title=$2,summary=$3 WHERE task_id=$1',
            [content.taskId,input.task.title,input.task.summary]);
        }
      } else {
        await tx.query(`INSERT INTO course_tasks(task_id,course_id,title,summary) VALUES($1,$2,$3,$4)
          ON CONFLICT(task_id) DO NOTHING`, [content.taskId, content.courseId, input.task.title, input.task.summary]);
        const { rows: [created] } = await tx.query('SELECT course_id,title,summary FROM course_tasks WHERE task_id=$1',
          [content.taskId]);
        if (!created || created.course_id !== content.courseId || created.title !== input.task.title
          || created.summary !== input.task.summary) fail('identity-conflict');
      }
      let publishedAt: Date;
      const inserted = await tx.query(`INSERT INTO course_releases(release_id,task_id,content_digest,content,task_title)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(release_id) DO NOTHING RETURNING release_id`,
        [content.releaseId, content.taskId, contentHash, JSON.stringify(content), input.task.title]);
      if (!inserted.rowCount) {
        const { rows: [release] } = await tx.query(`SELECT task_id,content_digest,published_at FROM course_releases
          WHERE release_id=$1`, [content.releaseId]);
        if (!release || release.task_id !== content.taskId || release.content_digest !== contentHash) return fail('identity-conflict');
        publishedAt = release.published_at as Date;
      } else {
        for (const material of materials) {
          const resourceId = materialResources.get(material.materialId)
            ?? (existingMaterials.has(material.materialId) ? material.materialId
              : contentResourceId(material.sha256, material.byteLength));
          await tx.query(`INSERT INTO course_release_materials
            (release_id,material_id,resource_id,access,title,media_type,sha256,byte_length)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [content.releaseId, material.materialId, resourceId, material.access,
            material.title, material.mediaType, material.sha256, material.byteLength]);
          await tx.reference(`${content.releaseId}:${material.materialId}`, resourceId);
        }
        const { rows: [stamp] } = await tx.query('SELECT published_at FROM course_releases WHERE release_id=$1',
          [content.releaseId]);
        publishedAt = stamp!.published_at as Date;
      }
      if (distribution && inserted.rowCount) await tx.query(`INSERT INTO teacher_course_publications
        (release_id,task_id,course_id,teacher_id,previous_release_id,scope,student_ids)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [content.releaseId,content.taskId,content.courseId,distribution.teacherId,distribution.previousReleaseId ?? null,
        distribution.scope,distribution.studentIds ?? []]);
      const result = courseRegistrationResultSchema.parse({ kind: 'course-release', requestId: input.requestId,
        courseId: content.courseId, taskId: content.taskId, releaseId: content.releaseId, contentDigest: contentHash,
        publishedAt: publishedAt.toISOString(), materials: materials.map(item => ({ ...item })) });
      await tx.query(`INSERT INTO course_registrations(request_id,release_id,input_digest,result) VALUES($1,$2,$3,$4)
        ON CONFLICT(request_id) DO NOTHING`, [input.requestId, content.releaseId, contentHash, JSON.stringify(result)]);
      return result;
    });
    return courseRegistrationResultSchema.parse(receipt.result);
  }

  async function registrationResult(requestId: string): Promise<CourseRegistrationResult | null> {
    uuid.parse(requestId);
    const { rows: [row] } = await storage.read('SELECT result FROM course_registrations WHERE request_id=$1', [requestId]);
    return row ? courseRegistrationResultSchema.parse(row.result) : null;
  }

  function catalogFromRows(rows: Record<string, unknown>[]) {
    const courses = new Map<string, { courseId: string; name: string; tasks: Map<string, { taskId: string; title: string;
      summary: string; releases: unknown[]; readableHistory?: string[] }> }>();
    for (const row of rows) {
      let course = courses.get(row.course_id as string);
      if (!course) { course = { courseId: row.course_id as string, name: row.name as string, tasks: new Map() }; courses.set(course.courseId, course); }
      if (!row.release_id) continue;
      let task = course.tasks.get(row.task_id as string);
      if (!task) { task = { taskId: row.task_id as string, title: row.title as string, summary: row.summary as string, releases: [] }; course.tasks.set(task.taskId, task); }
      if (row.listed === false) {
        (task.readableHistory ??= []).push(String(row.release_id));
        continue;
      }
      if (task.releases.length === 0 && typeof row.task_content === 'string') task.summary = row.task_content;
      task.releases.push({ releaseId: row.release_id, contentDigest: row.content_digest, objectives: row.objectives,
        publishedAt: (row.published_at as Date).toISOString(),
        ...(row.deadline_at ? { deadlineAt: row.deadline_at } : {}) });
    }
    return { courses: [...courses.values()].map(course => ({ courseId: course.courseId, name: course.name,
      tasks: [...course.tasks.values()] })) };
  }

  async function listCourses(identity: SpaceIdentity, manage = false) {
    await spaces.authorize(identity);
    if (manage && !await spaces.hasMemberPermission?.(identity, 'course.manage')) fail('forbidden');
    const { rows } = await storage.read(`SELECT c.course_id,c.name,t.task_id,t.title,t.summary,
      CASE WHEN NOT $3::boolean THEN r.content->>'taskContent' END AS task_content,
      r.release_id,r.content_digest,r.content->'objectives' AS objectives,r.content->>'deadlineAt' AS deadline_at,r.published_at,
      ($3::boolean OR ${publicationCatalogVisibility}) AS listed FROM courses c
      LEFT JOIN course_tasks t ON t.course_id=c.course_id
      ${publicationVisibilityJoin}
      LEFT JOIN LATERAL (
        SELECT release.* FROM course_releases release
        LEFT JOIN teacher_course_publications original ON original.release_id=release.release_id
        WHERE release.task_id=t.task_id AND ($3::boolean OR ${publicationReadability})
      ) r ON true
      WHERE c.space_id=$1 AND ($3::boolean OR EXISTS (SELECT 1 FROM course_access a
        WHERE a.course_id=c.course_id AND a.space_id=c.space_id AND a.principal_id=$2 AND a.active))
      ORDER BY c.name,c.course_id,t.title,t.task_id,r.published_at DESC,r.release_id`, [identity.spaceId, identity.principalId, manage]);
    return catalogFromRows(rows);
  }

  /** Teacher catalogs stay inside the current teacher's course assignments and publications. */
  async function listTeacherCourses(identity: SpaceIdentity) {
    await spaces.authorize(identity);
    const { rows } = await storage.read(`SELECT c.course_id,c.name,t.task_id,t.title,t.summary,
      r.release_id,r.content_digest,r.content->'objectives' AS objectives,r.content->>'deadlineAt' AS deadline_at,r.published_at FROM courses c
      LEFT JOIN course_tasks t ON t.course_id=c.course_id
      LEFT JOIN LATERAL (
        SELECT release.*, publication.teacher_id AS publisher_id
        FROM course_releases release
        LEFT JOIN teacher_course_publications publication ON publication.release_id=release.release_id
        WHERE release.task_id=t.task_id
        ORDER BY release.published_at DESC,release.release_id
        LIMIT 1
      ) r ON true
      WHERE c.space_id=$1 AND EXISTS (SELECT 1 FROM course_teachers teacher
        WHERE teacher.course_id=c.course_id AND teacher.teacher_id=$2)
        AND (t.task_id IS NULL OR (r.release_id IS NOT NULL AND (r.publisher_id IS NULL OR r.publisher_id=$2)))
      ORDER BY c.name,t.title`, [identity.spaceId, identity.principalId]);
    return catalogFromRows(rows);
  }

  async function readRelease(identity: SpaceIdentity, releaseId: string, teacherCourseId?: string): Promise<CourseRelease> {
    uuid.parse(releaseId);
    const { row, content } = await authorizedRelease(identity, releaseId, teacherCourseId);
    return courseReleaseSchema.parse({ formatVersion: 1, courseId: content.courseId, taskId: content.taskId,
      releaseId: content.releaseId, contentDigest: row.content_digest, objectives: content.objectives,
      requirements: content.requirements, materials: studentMaterials(content), starterWorks: content.starterWorks,
      capabilities: content.capabilities, helpPolicy: content.helpPolicy,
      ...(content.components ? { components: content.components } : {}),
      ...(content.skills ? { skills: content.skills } : {}),
      ...(content.executionPlan ? { executionPlan: content.executionPlan } : {}),
      ...taskDetails(content),
      publishedAt: row.published_at.toISOString(), courseName: row.course_name,
      taskTitle: row.task_title });
  }

  async function readMaterial(identity: SpaceIdentity, releaseId: string, materialId: string, teacherCourseId?: string) {
    uuid.parse(releaseId); uuid.parse(materialId);
    const { row } = await authorizedRelease(identity, releaseId, teacherCourseId);
    const { rows: [material] } = await storage.read(`SELECT resource_id,access,title,media_type,sha256,byte_length
      FROM course_release_materials WHERE release_id=$1 AND material_id=$2`, [releaseId, materialId]);
    // Private material identity is indistinguishable from a missing one.
    if (!material || material.access !== 'student') return fail('missing');
    const bytes = await readMaterialResource(String(material.resource_id));
    if (bytes.byteLength !== Number(material.byte_length) || createHash('sha256').update(bytes).digest('hex') !== material.sha256) fail('corrupt');
    return courseMaterialContentSchema.parse({ materialId, title: material.title, mediaType: material.media_type,
      byteLength: Number(material.byte_length), sha256: material.sha256, contentBase64: Buffer.from(bytes).toString('base64') });
  }

  async function materialPart(identity: SpaceIdentity, releaseId: string, materialId: string, offset: number,
    teacherCourseId: string | undefined, requireChunked: boolean) {
    const { content } = await authorizedRelease(identity, uuid.parse(releaseId), teacherCourseId);
    const material = studentMaterials(content).find(item => item.materialId === uuid.parse(materialId));
    if (!material || (requireChunked && !material.chunked)
      || !Number.isSafeInteger(offset) || offset < 0 || offset >= material.byteLength) return fail('missing');
    const { rows: [stored] } = await storage.read(`SELECT resource_id FROM course_release_materials
      WHERE release_id=$1 AND material_id=$2`, [releaseId, materialId]);
    if (!stored) return fail('missing');
    const full = await readMaterialResource(String(stored.resource_id));
    const bytes = full.subarray(offset, Math.min(offset + 1024 * 1024, full.byteLength));
    if (!bytes.byteLength) return fail('missing');
    return { offset, contentBase64: Buffer.from(bytes).toString('base64') };
  }
  async function readMaterialPart(identity: SpaceIdentity, releaseId: string, materialId: string, offset: number) {
    return materialPart(identity, releaseId, materialId, offset, undefined, true);
  }
  async function readTeacherMaterialPart(identity: SpaceIdentity, courseId: string, releaseId: string,
    materialId: string, offset: number) {
    return materialPart(identity, releaseId, materialId, offset, courseId, false);
  }

  async function setAccess(value: CourseAccessInput) {    const input = courseAccessInputSchema.parse(value);
    const receipt = await storage.request({ requestId: input.requestId, fingerprint: digest(input) }, async tx => {
      const { rows: [course] } = await tx.query('SELECT space_id FROM courses WHERE course_id=$1', [input.courseId]);
      if (!course) return fail('missing');
      const { rows: [member] } = await tx.query(`SELECT p.space_id FROM principals p JOIN memberships m
        ON m.space_id=p.space_id AND m.principal_id=p.id WHERE p.id=$1 AND m.active`, [input.principalId]);
      if (!member || member.space_id !== course.space_id) return fail('missing');
      await tx.query(`INSERT INTO course_access(course_id,space_id,principal_id,active,updated_at)
        VALUES($1,$2,$3,$4,clock_timestamp()) ON CONFLICT(course_id,principal_id)
        DO UPDATE SET active=EXCLUDED.active,updated_at=clock_timestamp()`,
        [input.courseId, course.space_id, input.principalId, input.active]);
      return { courseId: input.courseId, principalId: input.principalId, active: input.active };
    });
    return receipt.result as { courseId: string; principalId: string; active: boolean };
  }

  function readableText(mediaType: string) {
    return mediaType.startsWith('text/') || mediaType === 'application/json';
  }

  /** Current eligibility and the exact immutable release are rechecked before returning selectable text. */
  async function referenceText(identity: SpaceIdentity, value: unknown): Promise<{ text: string }> {
    let source;
    try { source = courseReferenceTextSourceSchema.parse(value); } catch { return fail('invalid'); }
    const { row, content } = await authorizedRelease(identity, source.releaseId);
    if (row.course_id !== source.courseId || row.task_id !== source.taskId || row.content_digest !== source.contentDigest)
      return fail('identity-conflict');
    if (source.kind === 'course-field') return { text: content.requirements };
    const { rows: [material] } = await storage.read(`SELECT resource_id,access,media_type,sha256,byte_length
      FROM course_release_materials WHERE release_id=$1 AND material_id=$2`, [source.releaseId, source.materialId]);
    if (!material || material.access !== 'student') return fail('missing');
    if (material.sha256 !== source.materialSha256 || material.media_type !== source.mediaType) return fail('identity-conflict');
    if (!readableText(material.media_type as string)) return fail('invalid');
    const bytes = await readMaterialResource(String(material.resource_id));
    if (bytes.byteLength !== Number(material.byte_length) || createHash('sha256').update(bytes).digest('hex') !== material.sha256)
      return fail('corrupt');
    return { text: Buffer.from(bytes).toString('utf8') };
  }

  async function verifyReference(identity: SpaceIdentity, value: unknown): Promise<void> {
    let reference;
    try { reference = courseReferenceVerificationSchema.parse(value); } catch { return fail('invalid'); }
    const { text } = await referenceText(identity, reference.source);
    if (referenceSelectionDigest(referenceTextSelection(text, reference.range)) !== reference.selectionDigest)
      return fail('invalid');
  }

  async function prepare(value: CoursePrepareInput): Promise<CourseBindingState> {
    const input = z.object({ associationId: uuid, requestId: uuid, identity: spaceIdentitySchema, target: learningTargetSchema,
      activityId: uuid, releaseId: uuid, inputDigest: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(value);
    const identity = input.identity;
    const target = input.target;
    await spaces.authorize(identity);
    const { row, content } = await authorizedRelease(identity, input.releaseId);
    await ensureStudentResources(content);
    const binding = bindingOf(input.associationId, row.course_name, row.task_title, content);
    const receipt = await storage.request({ requestId: `course-prepare:${input.associationId}`,
      fingerprint: digest({ ...input, identity, target }) }, async tx => {
      const { rows: [existing] } = await tx.query('SELECT * FROM course_activity_associations WHERE association_id=$1', [input.associationId]);
      if (existing) {
        const parsed = bindingRowSchema.parse(existing);
        if (parsed.request_id !== input.requestId || parsed.space_id !== identity.spaceId || parsed.principal_id !== identity.principalId
          || parsed.release_id !== input.releaseId || parsed.activity_id !== input.activityId || parsed.input_digest !== input.inputDigest
          || parsed.activity_environment_id !== target.environmentId || parsed.activity_service_id !== target.serviceId)
          fail('identity-conflict');
        return associationState(existing);
      }
      await tx.query(`INSERT INTO course_activity_associations(association_id,course_id,task_id,release_id,space_id,
        principal_id,identity,activity_environment_id,activity_service_id,activity_id,request_id,input_digest,state,binding)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'prepared',$13)`,
        [input.associationId, content.courseId, content.taskId, content.releaseId, identity.spaceId, identity.principalId,
        JSON.stringify(identity), target.environmentId, target.serviceId, input.activityId, input.requestId, input.inputDigest,
        JSON.stringify(binding)]);
      return { associationId: input.associationId, state: 'prepared', binding, error: null };
    });
    return courseBindingStateSchema.parse(receipt.result);
  }

  async function confirm(value: CourseConfirmInput): Promise<CourseBindingState> {
    const input = z.object({ associationId: uuid, requestId: uuid, inputDigest: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(value);
    const { rows: [stored] } = await storage.read('SELECT binding FROM course_activity_associations WHERE association_id=$1',
      [input.associationId]);
    if (stored?.binding) {
      const binding = courseActivityBindingSchema.parse(stored.binding);
      const rows = await materialRows(binding.releaseId);
      await verifyMaterialBytes(binding.materials.map(material =>
        String(rows.find(row => row.material_id === material.materialId)?.resource_id ?? material.materialId)));
    }
    const receipt = await storage.request({ requestId: `course-confirm:${input.associationId}`, fingerprint: digest(input) },
      async tx => {
        const { rows: [row] } = await tx.query('SELECT * FROM course_activity_associations WHERE association_id=$1 FOR UPDATE',
          [input.associationId]);
        if (!row) return fail('missing');
        const parsed = bindingRowSchema.parse(row);
        if (parsed.request_id !== input.requestId || parsed.input_digest !== input.inputDigest) return fail('identity-conflict');
        if (parsed.state !== 'prepared') return associationState(row);
        const identity = spaceIdentitySchema.parse(parsed.identity);
        const binding = courseActivityBindingSchema.parse(parsed.binding);
        async function reject(code: string) {
          await tx.query(`UPDATE course_activity_associations SET state='rejected',error=$2,updated_at=clock_timestamp()
            WHERE association_id=$1`, [input.associationId, code]);
          return { associationId: input.associationId, state: 'rejected', binding, error: code };
        }
        const { rows: [member] } = await tx.query(`SELECT 1 FROM memberships m JOIN spaces s ON s.id=m.space_id
          WHERE m.space_id=$1 AND m.principal_id=$2 AND m.active AND s.kind=$3`, [identity.spaceId, identity.principalId, identity.kind]);
        if (!member) return reject('forbidden');
        const { rows: [access] } = await tx.query(`SELECT 1 FROM course_access WHERE course_id=$1 AND space_id=$2
          AND principal_id=$3 AND active`, [parsed.course_id, identity.spaceId, identity.principalId]);
        if (!access || !await teacherPublications.allows(identity.principalId, parsed.release_id, tx)) return reject('forbidden');
        const { rows: [release] } = await tx.query('SELECT content_digest FROM course_releases WHERE release_id=$1', [parsed.release_id]);
        if (!release) return reject('missing');
        if (release.content_digest !== binding.contentDigest) return reject('corrupt');
        await tx.query(`UPDATE course_activity_associations SET state='accepted',error=NULL,updated_at=clock_timestamp()
          WHERE association_id=$1`, [input.associationId]);
        return { associationId: input.associationId, state: 'accepted', binding, error: null };
      });
    const state = courseBindingStateSchema.parse(receipt.result);
    if (state.state === 'rejected' && state.error) throw new StorageError(state.error as 'forbidden' | 'missing' | 'corrupt');
    return state;
  }

  async function bindingResult(associationId: string): Promise<CourseBindingState | null> {
    uuid.parse(associationId);
    const { rows: [row] } = await storage.read('SELECT * FROM course_activity_associations WHERE association_id=$1', [associationId]);
    return row ? associationState(row) : null;
  }

  async function confirmForMember(identity: SpaceIdentity, input: CourseConfirmInput) {
    await spaces.authorize(identity);
    const { rows: [association] } = await storage.read(`SELECT association_id FROM course_activity_associations
      WHERE association_id=$1 AND space_id=$2 AND principal_id=$3`, [uuid.parse(input.associationId), identity.spaceId, identity.principalId]);
    if (!association) return fail('missing');
    return confirm(input);
  }

  async function authorize(identity: SpaceIdentity, pointer: CourseBindingPointer): Promise<void> {
    uuid.parse(pointer.associationId); uuid.parse(pointer.releaseId); digestSchema.parse(pointer.contentDigest);
    const { row, content } = await authorizedRelease(identity, pointer.releaseId);
    if (row.content_digest !== pointer.contentDigest) return fail('corrupt');
    const { rows: [association] } = await storage.read(`SELECT state FROM course_activity_associations
      WHERE association_id=$1 AND space_id=$2 AND principal_id=$3 AND release_id=$4`,
      [pointer.associationId, identity.spaceId, identity.principalId, pointer.releaseId]);
    if (!association || association.state !== 'accepted') return fail('missing');
    await ensureStudentResources(content);
  }

  async function validate() {
    await validateCourseDeployments(storage);
    await components.validate();
    const { rows: courses } = await storage.read('SELECT course_id,space_id,name FROM courses');
    for (const course of courses) {
      const { rows: [space] } = await storage.read('SELECT 1 FROM spaces WHERE id=$1', [course.space_id]);
      if (!space) fail('corrupt');
    }
    const { rows: tasks } = await storage.read('SELECT task_id,course_id FROM course_tasks');
    for (const task of tasks) {
      if (!courses.some(course => course.course_id === task.course_id)) fail('corrupt');
    }
    const { rows: releases } = await storage.read('SELECT release_id,task_id,content_digest,content FROM course_releases');
    for (const release of releases) {
      const content = parseContent(release.content);
      for (const binding of content.components ?? []) await components.verify(binding.definition);
      if (content.releaseId !== release.release_id || content.taskId !== release.task_id
        || contentDigest(content) !== release.content_digest) fail('corrupt');
      if (content.executionPlan) {
        try { verifyExecutionPlan(content); } catch { fail('corrupt'); }
      }
      const rows = await materialRows(release.release_id as string);
      if (rows.length !== content.materials.length) fail('corrupt');
      for (const material of content.materials) {
        const stored = rows.find(row => row.material_id === material.materialId);
        if (!stored || stored.access !== material.access || stored.title !== material.title || stored.media_type !== material.mediaType
          || stored.sha256 !== material.sha256 || Number(stored.byte_length) !== material.byteLength) fail('corrupt');
        // Retention links are owner facts; storage exposes no read API for them.
        const { rows: links } = await storage.read('SELECT resource_id FROM _storage_references WHERE reference_id=$1',
          [`${release.release_id}:${material.materialId}`]);
        if (!links.length || links[0]!.resource_id !== stored!.resource_id) fail('corrupt');
      }
    }
    const { rows: access } = await storage.read('SELECT course_id,space_id,principal_id,active FROM course_access');
    for (const row of access) {
      const course = courses.find(item => item.course_id === row.course_id);
      if (!course || course.space_id !== row.space_id || typeof row.active !== 'boolean') fail('corrupt');
      const { rows: [member] } = await storage.read('SELECT 1 FROM memberships WHERE space_id=$1 AND principal_id=$2',
        [row.space_id, row.principal_id]);
      if (!member) fail('corrupt');
    }
    const { rows: associations } = await storage.read('SELECT * FROM course_activity_associations');
    for (const row of associations) {
      const parsed = bindingRowSchema.parse(row);
      const release = releases.find(item => item.release_id === parsed.release_id);
      if (!release || release.task_id !== parsed.task_id) return fail('corrupt');
      if (parsed.state === 'accepted' || parsed.state === 'prepared') {
        const binding = courseActivityBindingSchema.parse(parsed.binding);
        if (binding.releaseId !== parsed.release_id || binding.contentDigest !== release.content_digest) fail('corrupt');
      }
      if (parsed.state === 'rejected' && !parsed.error) fail('corrupt');
    }
    const { rows: registrations } = await storage.read('SELECT request_id,release_id,input_digest,result FROM course_registrations');
    for (const row of registrations) {
      const result = courseRegistrationResultSchema.parse(row.result);
      if (result.requestId !== row.request_id || result.releaseId !== row.release_id || result.contentDigest !== row.input_digest
        || !releases.some(release => release.release_id === row.release_id)) return fail('corrupt');
    }
  }

  async function readComponent(identity: SpaceIdentity, releaseId: string, key: string) {
    const { content } = await authorizedRelease(identity, releaseId);
    const binding = content.components?.find(item => item.key === key);
    if (!binding) return fail('missing');
    await components.assertEnabled(binding.definition.manifest.componentId, binding.definition.manifest.version);
    const definition = await components.verify(binding.definition);
    return { definition, contentBase64: (await components.bytes(definition)).toString('base64') };
  }
  /** The restricted algorithm reaches the host through the same authorised release, never the view. */
  async function readComponentAlgorithm(identity: SpaceIdentity, releaseId: string, key: string) {
    const { content } = await authorizedRelease(identity, releaseId);
    const binding = content.components?.find(item => item.key === key);
    if (!binding) return fail('missing');
    await components.assertEnabled(binding.definition.manifest.componentId, binding.definition.manifest.version);
    const definition = await components.verify(binding.definition);
    const algorithm = manifestAlgorithm(definition.manifest);
    if (!algorithm) return fail('missing');
    return { definition, mediaType: algorithm.mediaType, entry: algorithm.entry, memoryPages: algorithm.memoryPages,
      sha256: algorithm.resource.sha256, byteLength: algorithm.resource.byteLength,
      contentBase64: (await components.resource(algorithm.resource, definition.manifest)).toString('base64') };
  }
  /** Fixed dependency bytes for an already-eligible caller; the id must be declared by the bound version. */
  async function readComponentDependency(identity: SpaceIdentity, releaseId: string, key: string, dependencyId: string) {
    const { content } = await authorizedRelease(identity, releaseId);
    const binding = content.components?.find(item => item.key === key);
    if (!binding) return fail('missing');
    await components.assertEnabled(binding.definition.manifest.componentId, binding.definition.manifest.version);
    return components.dependencyContent(await components.verify(binding.definition), dependencyId);
  }
  /**
   * One runtime file, addressed by the relative path its own manifest declared. The path is resolved against
   * the pinned definition, so an undeclared path is refused and no traversal reaches the storage root.
   */
  async function readComponentRuntimeResource(identity: SpaceIdentity, releaseId: string, key: string, path: string) {
    const { content } = await authorizedRelease(identity, releaseId);
    const binding = content.components?.find(item => item.key === key);
    if (!binding) return fail('missing');
    await components.assertEnabled(binding.definition.manifest.componentId, binding.definition.manifest.version);
    return components.resourceContent(await components.verify(binding.definition), { path });
  }
  /** A report is one device's diagnostic: submitting or reading it changes no eligibility and activates no environment. */
  async function submitComponentReport(identity: SpaceIdentity, releaseId: string, key: string, value: unknown) {
    const { content } = await authorizedRelease(identity, releaseId);
    const binding = content.components?.find(item => item.key === key);
    if (!binding) return fail('missing');
    const input = componentPreparationReportSubmissionSchema.parse(value);
    if (input.report.componentId !== binding.definition.manifest.componentId
      || input.report.version !== binding.definition.manifest.version) return fail('invalid');
    return components.submitReport(input);
  }
  async function readComponentReports(identity: SpaceIdentity, releaseId: string, key: string) {
    const { content } = await authorizedRelease(identity, releaseId);
    const binding = content.components?.find(item => item.key === key);
    if (!binding) return fail('missing');
    return components.readReports(binding.definition.manifest.componentId, binding.definition.manifest.version);
  }
  async function verifyComponentReference(identity: SpaceIdentity, value: unknown) {
    const input = courseComponentReferenceVerificationSchema.parse(value);
    const bundle = await readComponent(identity, input.releaseId, input.key);
    if (bundle.definition.digest !== input.definitionDigest) return fail('identity-conflict');
  }
  function taskSummary(row: Record<string, unknown>) {
    return { taskId: String(row.task_id), releaseId: String(row.release_id), title: String(row.title),
      publishedAt: (row.published_at as Date).toISOString() };
  }

  function teacherPublished(identity: SpaceIdentity, courseId: string, authorize: () => Promise<void>) {
    return {
      async list(offset: number, limit: number) {
        await authorize();
        const { rows } = await storage.read(`SELECT task_id, title, release_id, published_at FROM (
          SELECT DISTINCT ON (t.task_id) t.task_id, t.title, r.release_id, r.published_at, p.teacher_id AS publisher_id
          FROM courses c JOIN course_tasks t ON t.course_id=c.course_id JOIN course_releases r ON r.task_id=t.task_id
          LEFT JOIN teacher_course_publications p ON p.release_id=r.release_id
          WHERE c.space_id=$1 AND c.course_id=$2
          ORDER BY t.task_id, r.published_at DESC, r.release_id
        ) latest WHERE publisher_id IS NULL OR publisher_id=$5 ORDER BY title, task_id LIMIT $3 OFFSET $4`,
        [identity.spaceId, courseId, limit, offset, identity.principalId]);
        return rows.map(taskSummary);
      },
      async find(query: string, offset = 0, limit = 21) {
        await authorize();
        const { rows } = await storage.read(`SELECT task_id, title, release_id, published_at FROM (
          SELECT DISTINCT ON (t.task_id) t.task_id, t.title, r.release_id, r.published_at, p.teacher_id AS publisher_id
          FROM courses c JOIN course_tasks t ON t.course_id=c.course_id JOIN course_releases r ON r.task_id=t.task_id
          LEFT JOIN teacher_course_publications p ON p.release_id=r.release_id
          WHERE c.space_id=$1 AND c.course_id=$2 AND
            strpos(regexp_replace(lower(normalize(t.title, NFKC)), '[[:space:]]', '', 'g'),
              regexp_replace(lower(normalize($3::text, NFKC)), '[[:space:]]', '', 'g')) > 0
          ORDER BY t.task_id, r.published_at DESC, r.release_id
        ) latest WHERE publisher_id IS NULL OR publisher_id=$6 ORDER BY title, task_id LIMIT $4 OFFSET $5`,
          [identity.spaceId, courseId, query, limit, offset, identity.principalId]);
        return rows.map(taskSummary);
      },
      async release(releaseId: string) {
        await authorize();
        return readRelease(identity, releaseId, courseId);
      },
      async material(releaseId: string, materialId: string) {
        await authorize();
        return readMaterial(identity, releaseId, materialId, courseId);
      },
    };
  }
  return { verifyComponentReference, components, readComponent, readComponentAlgorithm, readComponentDependency,
    readComponentRuntimeResource, submitComponentReport, readComponentReports,
    async readComponentReportsByVersion(componentId: string, version: number) {
      try {
        return await components.readReports(componentId, version);
      } catch (error) {
        if (error instanceof StorageError && error.code === 'missing') return [];
        throw error;
      }
    },
    async listComponentDeployments(definitionDigest: string) {
      return listCourseDeploymentsByDigest(storage, definitionDigest);
    },
    registerRelease, registrationResult, listCourses, listTeacherCourses, teacherPublications, inbox,
    readMaterialPart, readTeacherMaterialPart,
    async latestEligibleRelease(identity: SpaceIdentity, binding: { taskId: string }) {
      await spaces.authorize(identity);
      return teacherPublications.latestEligibleRelease(identity, binding.taskId);
    },
    readRelease: (identity: SpaceIdentity, releaseId: string) => readRelease(identity, releaseId),
    readMaterial: (identity: SpaceIdentity, releaseId: string, materialId: string) => readMaterial(identity, releaseId, materialId),
    teacherPublished, teacherDesign: createTeacherDesign(storage, {
      registerComponent: components.register, componentBytes: components.bytes, componentResource: components.resource,
      async authorize(identity, courseId) {
        await spaces.authorize(identity);
        if (identity.kind !== 'school' || !await spaces.hasMemberPermission?.(identity, 'course.manage')
          || !await courseInSchool(identity, courseId)) fail('forbidden');
      },
      async verifyEvidence(identity, courseId, evidence) {
        for (const source of evidence) {
          const release = await readRelease(identity, source.releaseId, courseId);
          if (release.taskId !== source.taskId) fail('invalid');
          if (source.materialId) await readMaterial(identity, source.releaseId, source.materialId, courseId);
        }
      },
      readRelease: (identity, courseId, releaseId) => readRelease(identity, releaseId, courseId),
      async materialResourceId(identity, courseId, releaseId, materialId) {
        await readRelease(identity, releaseId, courseId);
        const { rows: [row] } = await storage.read(`SELECT resource_id FROM course_release_materials
          WHERE release_id=$1 AND material_id=$2`, [releaseId, materialId]);
        if (!row) fail('missing');
        return String(row!.resource_id);
      },
      async prepare(identity, prepared) {
        const { executionPlan, ...target } = prepared;
        for (const binding of target.components ?? []) {
          const { componentId, version } = binding.definition.manifest;
          await components.assertEnabled(componentId, version);
          await components.verify(binding.definition);
        }
        if (!executionPlan || !isCourseExecutionPlanV2(executionPlan))
          return [{ state: 'ready', detail: '已核对发布所需的固定组件资源。' }];
        const owner = createCourseExecutionDesign(storage, { authorize: actor => spaces.authorize(actor) });
        return (await owner.prepareCourseDeployment(identity, { ...target, components: target.components ?? [], plan: executionPlan })).targets;
      },
      register: registerRelease, result: registrationResult, publications: teacherPublications,
    }).execute, referenceText, verifyReference, setAccess, hasAccess, courseInSchool, courseForActivity,
    prepare, confirm, confirmForMember, bindingResult, authorize, validate };
}
