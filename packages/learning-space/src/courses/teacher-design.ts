import { createHash } from 'node:crypto';
import { z } from 'zod';
import { StorageError, type Migration, type OwnedStorage, type OwnedTransaction } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { teacherDesignCommandSchema, teacherDesignProposalSchema, teacherDraftSchema,
  teacherReleasePreviewSchema, teacherReleaseDesignResultSchema, teacherDesignFieldsSignature,
  pendingTeacherProposalFields, teacherCourseFileSchema, teacherCourseFileTypes, teacherDraftFileSchema,
  legacyTeacherDraftListSchema, teacherDraftMaterialPartSchema, teacherDraftSaveReceiptSchema,
  type TeacherDesignCommand, type TeacherDraftFields } from '@xunjie/contracts/teacher-agent';
import type { CourseImport, CourseMaterialContent, CourseRegistrationResult, CourseRelease } from '@xunjie/contracts/courses';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { createTeacherUploads } from './teacher-upload.js';
import { createTeacherPublications, type TeacherPublication } from './teacher-publication.js';
import { contentResourceId, contentSha256 } from '../content-address.js';
import { mergeTeacherDraftSave } from '../teacher-draft-merge.js';
import { fixedTeacherComponent, readTeacherComponent, storeTeacherComponent } from './teacher-components.js';
import { releasedActivityTools, type TeacherActivityTool } from '@xunjie/contracts/teacher-agent';
import { componentBindingsSchema, componentImportSchema, courseWorkspaceTool, manifestAlgorithm, manifestDependencies, manifestOperations, runtimeAdapter, type ComponentBinding, type ComponentImport } from '@xunjie/contracts/components';
import { canonicalValue, courseExecutionPlanBasis, isCourseExecutionPlanV2, type CourseExecutionPlan } from '@xunjie/contracts/execution';

function activityExecutionPlan(bindings: ComponentBinding[], template?: CourseRelease): CourseExecutionPlan | undefined {
  const original = template?.executionPlan;
  if (!bindings.some(binding => courseWorkspaceTool(binding.definition.manifest) === 'board')) return original;
  // Explicit placements and native/remote budgets always go through their original design review.
  if (original && (isCourseExecutionPlanV2(original) || original.locations.some(location => location !== 'browser'))) return original;
  if (bindings.some(({ definition: { manifest } }) => manifestOperations(manifest).length && runtimeAdapter(manifest)?.adapterId !== 'icarus-alu')) return original;
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const plan: CourseExecutionPlan = {
    planId: original?.planId ?? 'alu-browser', planVersion: original?.planVersion ?? 1, planDigest: '',
    components: bindings.map(({ key, definition, configuration }) => ({ key, definitionDigest: definition.digest,
      configurationDigest: hash(canonicalValue(configuration)), operations: manifestOperations(definition.manifest) })),
    capabilities: original?.capabilities ?? ['workspace.read', 'workspace.change', 'execution.submit'],
    locations: ['browser'], remote: null, resources: original?.resources ?? { browser: { features: ['worker','webassembly','sandboxed-frame'] }, native: null },
  };
  plan.planDigest = hash(courseExecutionPlanBasis(plan));
  return plan;
}

export const teacherDesignMigration: Migration = { version: 13, name: 'teacher-task-design', sql: `
  CREATE TABLE teacher_task_drafts (
    draft_id uuid PRIMARY KEY, course_id uuid NOT NULL REFERENCES courses(course_id), revision integer NOT NULL
  );
  CREATE TABLE teacher_task_draft_revisions (
    draft_id uuid NOT NULL REFERENCES teacher_task_drafts(draft_id), revision integer NOT NULL,
    snapshot jsonb NOT NULL, PRIMARY KEY(draft_id, revision)
  );
  CREATE TABLE teacher_task_proposals (
    proposal_id uuid PRIMARY KEY, draft_id uuid NOT NULL REFERENCES teacher_task_drafts(draft_id), content jsonb NOT NULL
  );
  CREATE TABLE teacher_task_conflicts (
    conflict_id uuid PRIMARY KEY, draft_id uuid NOT NULL REFERENCES teacher_task_drafts(draft_id),
    basis jsonb NOT NULL, decision text
  );
  CREATE TABLE teacher_task_release_previews (
    preview_id uuid PRIMARY KEY, request_id uuid UNIQUE NOT NULL,
    draft_id uuid NOT NULL REFERENCES teacher_task_drafts(draft_id), content jsonb NOT NULL
  );
` };

type CourseDesignDependencies = {
  registerComponent(value: ComponentImport): Promise<ComponentBinding['definition']>;
  componentBytes(definition: ComponentBinding['definition']): Promise<Buffer>;
  componentResource?(reference: { resourceId: string; sha256: string; byteLength: number }, manifest: ComponentImport['manifest']): Promise<Buffer>;
  authorize(identity: SpaceIdentity, courseId: string): Promise<void>;
  verifyEvidence(identity: SpaceIdentity, courseId: string, evidence: Extract<z.infer<typeof teacherDesignProposalSchema>['proposal']['evidence'][number], { releaseId: string }>[]): Promise<void>;
  readRelease(identity: SpaceIdentity, courseId: string, releaseId: string): Promise<CourseRelease>;
  materialResourceId(identity: SpaceIdentity, courseId: string, releaseId: string,
    materialId: string): Promise<string>;
  prepare(identity: SpaceIdentity, value: Pick<CourseImport['release'], 'components' | 'executionPlan'> &
    { requestId: string; courseId: string; taskId: string; releaseId: string }):
    Promise<{ detail: string; state: string }[]>;
  register(value: CourseImport, guard: (tx: OwnedTransaction) => Promise<void>,
    distribution?: TeacherPublication, existingMaterials?: ReadonlySet<string>,
    materialResources?: ReadonlyMap<string, string>): Promise<CourseRegistrationResult>;
  result(requestId: string): Promise<CourseRegistrationResult | null>;
  publications: ReturnType<typeof createTeacherPublications>;
};

export function createTeacherDesign(storage: OwnedStorage, deps: CourseDesignDependencies) {
  const uploads = createTeacherUploads(storage);
  async function execute(identity: SpaceIdentity, courseId: string, value: unknown,
    verifyAttachment?: (source: Extract<z.infer<typeof teacherDesignProposalSchema>['proposal']['evidence'][number], { kind: 'attachment' }>) => Promise<void>) {
    const input = teacherDesignCommandSchema.parse(value);
    await deps.authorize(identity, courseId);
    async function fixedBinding(tool: TeacherActivityTool) {
      const release = await deps.readRelease(identity, courseId, tool.sourceReleaseId!);
      return fixedTeacherComponent(release, tool);
    }
    if (input.action === 'storeActivityComponent') return storeTeacherComponent(storage, identity, courseId, input.bundle);
    if (input.action === 'tryActivities') throw new StorageError('unavailable'); // The product creates the private student workspace.
    if (input.action === 'readActivityComponent') {
      const tool = input.tool;
      if (!tool.sourceReleaseId) return readTeacherComponent(storage, identity, courseId, tool);
      const { definition } = await fixedBinding(tool);
      const manifest = definition.manifest;
      const readResource = deps.componentResource;
      const algo = manifestAlgorithm(manifest);
      const algorithmBase64 = algo && readResource ? (await readResource(algo.resource, manifest)).toString('base64') : undefined;
      const depsList = manifestDependencies(manifest);
      const dependencies = depsList.length && readResource ? await Promise.all(depsList.map(async dep => ({
        resourceId: dep.resourceId,
        contentBase64: (await readResource(dep, manifest)).toString('base64'),
      }))) : undefined;
      const runtime = runtimeAdapter(manifest);
      const runtimeResources = runtime && readResource ? await Promise.all(runtime.resources.map(async res => ({
        resourceId: res.resourceId,
        contentBase64: (await readResource(res, manifest)).toString('base64'),
      }))) : undefined;
      return componentImportSchema.parse({ requestId: operationId('read-course-tool:' + definition.digest), manifest,
        contentBase64: (await deps.componentBytes(definition)).toString('base64'),
        ...(algorithmBase64 !== undefined ? { algorithmBase64 } : {}),
        ...(dependencies ? { dependencies } : {}),
        ...(runtimeResources ? { runtimeResources } : {}) });
    }
    async function selectedBindings(fields: TeacherDraftFields, template?: CourseRelease, allowedMaterialIds?: ReadonlySet<string>): Promise<ComponentBinding[]> {
      if (!fields.activityTools) return template?.components ?? [];
      const selected: ComponentBinding[] = [];
      for (const tool of fields.activityTools) {
        const ref = tool.sourceReleaseId ? await fixedBinding(tool) : undefined;
        const definition = ref?.definition ?? await deps.registerComponent(await readTeacherComponent(storage, identity, courseId, tool));
        const configuredMaterials = tool.materialIds?.filter(id => !allowedMaterialIds || allowedMaterialIds.has(id));
        selected.push({
          key: tool.key,
          configuration: {
            ...ref?.configuration,
            title: tool.title,
            placement: tool.placement,
            ...(tool.parameters ? { parameters: tool.parameters } : {}),
          },
          definition,
          materialIds: configuredMaterials?.length ? configuredMaterials : (ref?.materialIds ?? []),
        });
      }
      return componentBindingsSchema.parse([...(template?.components ?? []).filter(item => !item.configuration.placement), ...selected]);
    }
    async function verifyEvidence(evidence: z.infer<typeof teacherDesignProposalSchema>['proposal']['evidence']) {
      await deps.verifyEvidence(identity, courseId, evidence.filter(source => 'releaseId' in source));
      for (const source of evidence) if ('kind' in source) {
        if (!verifyAttachment) throw new StorageError('forbidden');
        await verifyAttachment(source);
      }
    }
    const readDraft = async (draftId: string, revision?: number, tx?: OwnedTransaction) => {
      const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
      const { rows: [row] } = await query(`SELECT r.snapshot FROM teacher_task_drafts d
        JOIN teacher_task_draft_revisions r ON r.draft_id=d.draft_id AND r.revision=COALESCE($3,d.revision)
        WHERE d.course_id=$1 AND d.draft_id=$2 AND (d.author_id IS NULL OR d.author_id=$4)`,
      [courseId, draftId, revision ?? null, identity.principalId]);
      if (!row) throw new StorageError('missing');
      return teacherDraftSchema.parse(row.snapshot);
    };
    const readProposal = async (proposalId: string, tx?: OwnedTransaction) => {
      const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
      const { rows: [row] } = await query(`SELECT p.content FROM teacher_task_proposals p
        JOIN teacher_task_drafts d ON d.draft_id=p.draft_id WHERE d.course_id=$1 AND p.proposal_id=$2
        AND (d.author_id IS NULL OR d.author_id=$3)`, [courseId, proposalId, identity.principalId]);
      if (!row) throw new StorageError('missing');
      return teacherDesignProposalSchema.parse(row.content);
    };
    const readPreview = async (requestId: string) => {
      const { rows: [row] } = await storage.read(`SELECT p.content FROM teacher_task_release_previews p
        JOIN teacher_task_drafts d ON d.draft_id=p.draft_id WHERE d.course_id=$1 AND p.request_id=$2
        AND (d.author_id IS NULL OR d.author_id=$3)`, [courseId, requestId, identity.principalId]);
      if (!row) throw new StorageError('missing');
      return teacherReleasePreviewSchema.parse(row.content);
    };
    async function lockedRevision(tx: OwnedTransaction, draftId: string) {
      const { rows: [row] } = await tx.query(
        `SELECT revision FROM teacher_task_drafts WHERE course_id=$1 AND draft_id=$2
          AND (author_id IS NULL OR author_id=$3) FOR UPDATE`, [courseId, draftId, identity.principalId]);
      if (!row) throw new StorageError('missing');
      return Number(row.revision);
    }
    async function assertRevision(tx: OwnedTransaction, draftId: string, revision: number) {
      if (await lockedRevision(tx, draftId) !== revision) throw new StorageError('conflict');
    }
    async function isPublished(draftId: string, tx?: OwnedTransaction) {
      const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
      const { rows } = await query(`SELECT 1 FROM course_tasks WHERE task_id=$1 AND course_id=$2
        UNION ALL SELECT 1 FROM teacher_task_release_previews p JOIN course_registrations r ON r.request_id=p.request_id
          WHERE p.draft_id=$1`, [draftId, courseId]);
      return rows.length > 0;
    }
    async function blockedFields(tx: OwnedTransaction, draftId: string) {
      const { rows } = await tx.query('SELECT basis FROM teacher_task_conflicts WHERE draft_id=$1 AND decision IS NULL', [draftId]);
      return new Set(rows.flatMap(row => {
        const basis = teacherDesignCommandSchema.parse(row.basis);
        return basis.action === 'recordConflict' ? basis.fields : [];
      }));
    }
    async function save(tx: OwnedTransaction, draftId: string, revision: number, fields: unknown,
      source?: Pick<z.infer<typeof teacherDraftSchema>, 'taskId' | 'baseReleaseId'>) {
      const draft = teacherDraftSchema.parse({ courseId, draftId, revision, fields, updatedAt: new Date().toISOString(),
        ...(source?.baseReleaseId ? { taskId: source.taskId, baseReleaseId: source.baseReleaseId } : {}) });
      await tx.query('INSERT INTO teacher_task_draft_revisions(draft_id,revision,snapshot) VALUES($1,$2,$3)',
        [draftId, revision, JSON.stringify(draft)]);
      return draft;
    }
    if (input.action === 'roster') return deps.publications.roster(identity, courseId);
    if (input.action === 'submissionReceipts' || input.action === 'courseReview' || input.action === 'reviewSubmissions'
      || input.action === 'reviewAttachment' || input.action === 'sendFeedback')
      throw new StorageError('unavailable');
    if (input.action === 'releaseSettings') {
      const release = await deps.readRelease(identity, courseId, input.releaseId);
      const settings = await deps.publications.settings(input.releaseId);
      if (settings && settings.teacherId !== identity.principalId) throw new StorageError('forbidden');
      return { scope: settings?.scope ?? 'course', studentIds: settings?.studentIds ?? [], deadlineAt: release.deadlineAt };
    }
    if (input.action === 'release') {
      const release = await deps.readRelease(identity, courseId, input.releaseId);
      if (release.taskId !== input.taskId) throw new StorageError('invalid');
      return release;
    }
    if (input.action === 'releaseDesign') {
      const { rows: releases } = await storage.read(`SELECT r.release_id,r.published_at,
        COALESCE(r.task_title,t.title) AS title,t.summary
        FROM course_releases r JOIN course_tasks t USING(task_id)
        JOIN courses c ON c.course_id=t.course_id
        WHERE c.course_id=$1 AND c.space_id=$2 AND t.task_id=$3
        ORDER BY r.published_at DESC,r.release_id DESC`,
      [courseId, identity.spaceId, input.taskId]);
      if (!releases.length) throw new StorageError('missing');
      const currentReleaseId = String(releases[0]!.release_id);
      const selectedRow = input.releaseId
        ? releases.find(row => row.release_id === input.releaseId)
        : releases[0];
      if (!selectedRow) throw new StorageError('missing');
      const release = await deps.readRelease(identity, courseId, String(selectedRow.release_id));
      const settings = await deps.publications.settings(release.releaseId);
      if (settings && settings.teacherId !== identity.principalId) throw new StorageError('forbidden');
      const visibleReleases: typeof releases = [];
      for (const row of releases) {
        const versionSettings = await deps.publications.settings(String(row.release_id));
        if (!versionSettings || versionSettings.teacherId === identity.principalId) visibleReleases.push(row);
      }
      const selectedFields = draftFieldsFromRelease(release,
        release.releaseId === currentReleaseId ? String(releases[0]!.summary) : undefined);
      let draft: z.infer<typeof teacherDraftSchema> | null = null;
      if (release.releaseId === currentReleaseId) {
        const { rows: [row] } = await storage.read(`SELECT r.snapshot
          FROM teacher_task_drafts d JOIN teacher_task_draft_revisions r
            ON r.draft_id=d.draft_id AND r.revision=d.revision
          WHERE d.course_id=$1 AND d.revision_of=$2 AND d.author_id=$3`,
        [courseId, currentReleaseId, identity.principalId]);
        if (row) draft = teacherDraftSchema.parse(row.snapshot);
      }
      return teacherReleaseDesignResultSchema.parse({
        taskId: input.taskId,
        currentReleaseId,
        versions: visibleReleases.map(row => ({
          releaseId: String(row.release_id),
          publishedAt: (row.published_at as Date).toISOString(),
          title: String(row.title),
          isCurrent: row.release_id === currentReleaseId,
        })),
        selected: {
          taskId: input.taskId,
          releaseId: release.releaseId,
          publishedAt: release.publishedAt,
          isCurrent: release.releaseId === currentReleaseId,
          fields: selectedFields,
          settings: {
            scope: settings?.scope ?? 'course',
            studentIds: settings?.studentIds ?? [],
            ...(release.deadlineAt ? { deadlineAt: release.deadlineAt } : {}),
          },
        },
        draft,
      });
    }
    const materialReceiptId = (draftId: string, assetId: string) => operationId('draft-file:' + draftId + ':' + assetId);
    const fileBasis = (file: z.infer<typeof teacherDraftFileSchema>) => ({
      title: file.title, assetId: file.assetId, mediaType: file.mediaType,
      byteLength: file.byteLength, sha256: file.sha256,
    });
    async function assertDraftFile(draftId: string, file: z.infer<typeof teacherDraftFileSchema>) {
      const uploaded = await uploads.metadata(file.assetId);
      if (uploaded && uploaded.draftId === draftId && canonicalDigest(uploaded.material) === canonicalDigest(fileBasis(file))) return;
      const receipt = await storage.receipt(materialReceiptId(draftId, file.assetId));
      if (!receipt || canonicalDigest(teacherCourseFileSchema.parse(receipt.result)) !== canonicalDigest(fileBasis(file)))
        throw new StorageError('forbidden');
    }
    if (input.action === 'legacyDrafts') {
      const { rows: headers } = await storage.read(`SELECT draft_id,author_id,revision,revision_of
        FROM teacher_task_drafts WHERE course_id=$1 AND (author_id=$2 OR author_id IS NULL)
        ORDER BY draft_id`, [courseId, identity.principalId]);
      const drafts = [];
      for (const header of headers) {
        try {
          const draftId = String(header.draft_id);
          if (await isPublished(draftId)) continue;
          const { rows: revisionRows } = await storage.read(`SELECT snapshot FROM teacher_task_draft_revisions
            WHERE draft_id=$1 ORDER BY revision`, [draftId]);
          const revisions = revisionRows.map(row => teacherDraftSchema.parse(row.snapshot));
          const draft = revisions.find(item => item.revision === Number(header.revision));
          if (!draft) throw new StorageError('corrupt');
          const files = new Map<string, z.infer<typeof teacherCourseFileSchema>>();
          for (const revision of revisions) for (const material of revision.fields.publicMaterials) {
            if ('assetId' in material) {
              files.set(material.assetId, teacherCourseFileSchema.parse({
                title: material.title, assetId: material.assetId, mediaType: material.mediaType,
                byteLength: material.byteLength, sha256: material.sha256,
              }));
            }
          }
          const { rows: proposalRows } = await storage.read(
            'SELECT content FROM teacher_task_proposals WHERE draft_id=$1 ORDER BY proposal_id', [draftId]);
          const proposals = proposalRows.map(row => teacherDesignProposalSchema.parse(row.content));
          for (const proposal of proposals) for (const material of proposal.before.publicMaterials) {
            if ('assetId' in material) {
              files.set(material.assetId, teacherCourseFileSchema.parse({
                title: material.title, assetId: material.assetId, mediaType: material.mediaType,
                byteLength: material.byteLength, sha256: material.sha256,
              }));
            }
          }
          const { rows: conflictRows } = await storage.read(
            'SELECT conflict_id,basis,decision FROM teacher_task_conflicts WHERE draft_id=$1 ORDER BY conflict_id', [draftId]);
          const { rows: previewRows } = await storage.read(
            'SELECT 1 FROM teacher_task_release_previews WHERE draft_id=$1 LIMIT 1', [draftId]);
          const blank = !draft.fields.title.trim() && !draft.fields.summary.trim()
            && !draft.fields.requirements.trim() && !draft.fields.objectives.some(Boolean)
            && !(draft.fields.checklist ?? []).some(item => item.text.trim())
            && !draft.fields.publicMaterials.length && !draft.fields.componentSource && !draft.fields.activityTools?.length;
          let identical = false;
          if (!blank && draft.baseReleaseId) {
            const release = await deps.readRelease(identity, courseId, draft.baseReleaseId);
            const { rows: [task] } = await storage.read('SELECT summary FROM course_tasks WHERE task_id=$1', [release.taskId]);
            identical = teacherDesignFieldsSignature(draft.fields)
              === teacherDesignFieldsSignature(draftFieldsFromRelease(release, task ? String(task.summary) : undefined));
          }
          const artifactFree = !files.size && !proposals.length && !conflictRows.length && !previewRows.length;
          drafts.push({
            draft,
            revisions,
            files: [...files.values()],
            proposals,
            conflicts: conflictRows.map(row => ({ conflictId: String(row.conflict_id), basis: row.basis,
              decision: row.decision === null ? null : String(row.decision) })),
            safeToDiscard: header.author_id !== null && artifactFree && (blank || identical),
            pending: previewRows.length > 0,
            unowned: header.author_id === null,
          });
        } catch (error) {
          if (!(error instanceof StorageError) || error.code !== 'corrupt') throw error;
        }
      }
      return legacyTeacherDraftListSchema.parse({ drafts });
    }
    if (input.action === 'readDraftMaterial') {
      const draft = await readDraft(input.draftId);
      const uploaded = await uploads.metadata(input.assetId);
      let file: z.infer<typeof teacherCourseFileSchema> | undefined;
      if (uploaded?.draftId === draft.draftId) file = uploaded.material;
      else {
        const receipt = await storage.receipt(materialReceiptId(draft.draftId, input.assetId));
        if (receipt) file = teacherCourseFileSchema.parse(receipt.result);
      }
      if (!file || input.offset >= file.byteLength) throw new StorageError('missing');
      const bytes = await uploads.part(input.assetId, input.offset);
      return teacherDraftMaterialPartSchema.parse({ offset: input.offset,
        contentBase64: Buffer.from(bytes).toString('base64') });
    }
    if (input.action === 'uploadChunk') {
      await readDraft(input.draftId);
      if (await isPublished(input.draftId)) throw new StorageError('conflict');
      return uploads.append(input);
    }
    if (input.action === 'uploadMaterial') {
      await readDraft(input.draftId);
      const extension = input.title.split('.').at(-1)?.toLowerCase() as keyof typeof teacherCourseFileTypes;
      if (!Object.hasOwn(teacherCourseFileTypes, extension)) throw new StorageError('invalid');
      const mediaType = teacherCourseFileTypes[extension];
      const bytes = Buffer.from(input.contentBase64, 'base64');
      const prefix = extension === 'pdf' ? '255044462d' : extension.endsWith('x') ? '504b0304' : 'd0cf11e0a1b11ae1';
      if (bytes.toString('base64') !== input.contentBase64 || !bytes.toString('hex', 0, 8).startsWith(prefix))
        throw new StorageError('invalid');
      const assetId = operationId('draft-upload:' + input.draftId + ':' + input.requestId);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const file = teacherCourseFileSchema.parse({ assetId, title: input.title, mediaType, sha256, byteLength: bytes.length });
      const requestId = materialReceiptId(input.draftId, assetId), fingerprint = canonicalDigest(file);
      const previous = await storage.receipt(requestId, fingerprint);
      if (previous) return previous.result;
      if (await isPublished(input.draftId)) throw new StorageError('conflict');
      await storage.stageResource({ uploadId: assetId, scope: 'teacher-draft/' + input.draftId, bytes, mediaType, contentVersion: 1 });
      const receipt = await storage.request({ requestId, fingerprint }, async tx => {
        await tx.query('SELECT draft_id FROM teacher_task_drafts WHERE draft_id=$1 AND course_id=$2 FOR UPDATE', [input.draftId, courseId]);
        if (await isPublished(input.draftId, tx)) throw new StorageError('conflict');
        await tx.reference('draft-material:' + assetId, assetId);
        return file;
      });
      return receipt.result;
    }
    if (input.action === 'list') {
      const { rows } = await storage.read(`SELECT r.snapshot FROM teacher_task_drafts d
        JOIN teacher_task_draft_revisions r ON r.draft_id=d.draft_id AND r.revision=d.revision
        WHERE d.course_id=$1 AND d.revision_of IS NULL AND (d.author_id IS NULL OR d.author_id=$2) AND NOT EXISTS (
          SELECT 1 FROM course_tasks t WHERE t.task_id=d.draft_id AND t.course_id=d.course_id
        ) ORDER BY d.draft_id`, [courseId, identity.principalId]);
      const drafts = rows.map(row => teacherDraftSchema.parse(row.snapshot));
      const { rows: revisions } = await storage.read(`SELECT r.snapshot,t.summary
        FROM teacher_task_drafts d
        JOIN teacher_task_draft_revisions r ON r.draft_id=d.draft_id AND r.revision=d.revision
        JOIN course_releases release ON release.release_id=d.revision_of
        JOIN course_tasks t ON t.task_id=release.task_id
        LEFT JOIN teacher_course_publications p ON p.release_id=release.release_id
        WHERE d.course_id=$1 AND d.author_id=$2 AND d.revision_of IS NOT NULL
          AND release.release_id=(
            SELECT current.release_id FROM course_releases current
            WHERE current.task_id=release.task_id
            ORDER BY current.published_at DESC,current.release_id DESC LIMIT 1
          )
          AND (p.release_id IS NULL OR p.teacher_id=$2)
        ORDER BY t.task_id`, [courseId, identity.principalId]);
      for (const row of revisions) {
        const draft = teacherDraftSchema.parse(row.snapshot);
        const release = await deps.readRelease(identity, courseId, draft.baseReleaseId!);
        const publishedFields = draftFieldsFromRelease(release, String(row.summary));
        if (teacherDesignFieldsSignature(draft.fields) !== teacherDesignFieldsSignature(publishedFields)) drafts.push(draft);
      }
      return drafts;
    }
    if (input.action === 'read') return readDraft(input.draftId, input.revision);
    if (input.action === 'proposal') return readProposal(input.proposalId);
    if (input.action === 'conflicts') {
      const draft = await readDraft(input.draftId);
      const { rows } = await storage.read('SELECT conflict_id,basis FROM teacher_task_conflicts WHERE draft_id=$1 AND decision IS NULL ORDER BY conflict_id', [draft.draftId]);
      return rows.flatMap(row => {
        const basis = teacherDesignCommandSchema.parse(row.basis);
        return basis.action === 'recordConflict' ? [{ conflictId: row.conflict_id, fields: basis.fields, note: basis.note, evidence: basis.evidence }] : [];
      });
    }
    if (input.action === 'publicationForDraft') throw new StorageError('invalid');
    if (input.action === 'publication') return readPreview(input.requestId);
    if (input.action === 'discardDraft') {
      const draft = await readDraft(input.draftId);
      if (await isPublished(input.draftId)) throw new StorageError('conflict');
      const receipt = await storage.request({ requestId: operationId('teacher-discard:' + input.requestId),
        fingerprint: canonicalDigest({ courseId, subject: identity.principalId, draftId: draft.draftId }) }, async tx => {
        const { rows: uploads } = await tx.query(`SELECT asset_id FROM teacher_draft_uploads WHERE draft_id=$1 FOR UPDATE`,
          [input.draftId]);
        for (const upload of uploads) {
          await tx.unreference('draft-material:' + upload.asset_id);
          const { rows: parts } = await tx.query('SELECT part_offset FROM teacher_draft_upload_parts WHERE asset_id=$1',
            [upload.asset_id]);
          for (const part of parts) await tx.unreference(`draft-material-part:${upload.asset_id}:${part.part_offset}`);
        }
        await tx.query('DELETE FROM teacher_task_release_previews WHERE draft_id=$1', [input.draftId]);
        await tx.query('DELETE FROM teacher_task_conflicts WHERE draft_id=$1', [input.draftId]);
        await tx.query('DELETE FROM teacher_task_proposals WHERE draft_id=$1', [input.draftId]);
        await tx.query('DELETE FROM teacher_draft_upload_parts WHERE asset_id IN (SELECT asset_id FROM teacher_draft_uploads WHERE draft_id=$1)',
          [input.draftId]);
        await tx.query('DELETE FROM teacher_draft_uploads WHERE draft_id=$1', [input.draftId]);
        await tx.query('DELETE FROM teacher_task_draft_revisions WHERE draft_id=$1', [input.draftId]);
        await tx.query('DELETE FROM teacher_task_drafts WHERE draft_id=$1', [input.draftId]);
        return { discarded: true };
      });
      return receipt.result;
    }
    if (input.action === 'result') {
      await readPreview(input.requestId);
      return deps.result(input.requestId);
    }
    if (input.action === 'confirm') {
      const preview = await readPreview(input.requestId);
      if (preview.previewId !== input.previewId) throw new StorageError('invalid');
      const previous = await deps.result(input.requestId);
      if (previous) return previous;
      if (preview.blocking.length) throw new StorageError('conflict');
      const { rows: [course] } = await storage.read('SELECT name FROM courses WHERE course_id=$1 AND space_id=$2', [courseId, identity.spaceId]);
      if (!course) throw new StorageError('missing');
      const { fields } = preview;
      const draft = await readDraft(preview.draftId, preview.revision);
      const taskId = draft.taskId ?? draft.draftId;
      const managed = fields.checklist !== undefined || draft.baseReleaseId !== undefined;
      const distribution = managed ? { teacherId: identity.principalId,
        ...(draft.baseReleaseId ? { previousReleaseId: draft.baseReleaseId } : {}),
        scope: preview.scope, studentIds: preview.studentIds, deadlineAt: preview.deadlineAt } : undefined;
      const resources: CourseImport['resources'] = [];
      const materials: CourseImport['release']['materials'] = [];
      const existing = new Set<string>();
      const materialResources = new Map<string, string>();
      function retainMaterial(material: CourseRelease['materials'][number], resourceId: string) {
        if (materials.some(item => item.materialId === material.materialId)) return;
        existing.add(material.materialId);
        materialResources.set(material.materialId, resourceId);
        const binary = !material.mediaType.startsWith('text/') && material.mediaType !== 'application/json';
        materials.push({ ...material, path: 'materials/' + material.materialId, access: 'student',
          ...(material.chunked || binary ? { chunked: true as const } : {}) });
      }
      const addMaterial = async (material: CourseMaterialContent) => {
        const { contentBase64, ...meta } = material;
        const bytes = Buffer.from(contentBase64, 'base64');
        const resourceId = contentResourceId(meta.sha256, meta.byteLength);
        const resource = await storage.stageResource({ uploadId: resourceId,
          scope: 'course-content/' + preview.candidateReleaseId, bytes,
          mediaType: 'application/octet-stream', contentVersion: 1 });
        if (resource.resourceId !== resourceId || resource.sha256 !== meta.sha256
          || resource.byteLength !== meta.byteLength) throw new StorageError('corrupt');
        materialResources.set(meta.materialId, resourceId);
        existing.add(meta.materialId);
        materials.push({ ...meta, path: 'materials/' + material.materialId, access: 'student' });
      };
      for (const [index, item] of fields.publicMaterials.entries()) {
        if ('releaseId' in item) {
          const source = await deps.readRelease(identity, courseId, item.releaseId);
          const material = source.materials.find(material => material.materialId === item.materialId);
          if (!material) throw new StorageError('missing');
          const resourceId = await deps.materialResourceId(identity, courseId, item.releaseId, item.materialId);
          retainMaterial({ ...material, title: item.title }, resourceId);
          continue;
        }
        if ('assetId' in item) {
          await assertDraftFile(preview.draftId, item);
          const { assetId, sourceLibraryItemId: _sourceLibraryItemId,
            sourceLibraryVersion: _sourceLibraryVersion, ...material } = item;
          const resourceId = await uploads.deduplicate(preview.draftId, item);
          retainMaterial({ ...material, chunked: true,
            materialId: operationId(`teacher-file-material:${preview.candidateReleaseId}:${index}:${assetId}`),
          }, resourceId);
          continue;
        }
        const bytes = Buffer.from('text' in item ? item.text : item.url);
        await addMaterial({ materialId: operationId('teacher-public-material:' + preview.candidateReleaseId + ':' + index),
          title: item.title, mediaType: 'text' in item ? 'text/plain' : 'text/uri-list', byteLength: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'), contentBase64: bytes.toString('base64') });
      }
      const template = draft.baseReleaseId ? await deps.readRelease(identity, courseId, draft.baseReleaseId)
        : fields.componentSource && await componentRelease(fields.componentSource);
      if (template) for (const material of template.materials) {
        const required = template.starterWorks.some(work => work.materialId === material.materialId)
          || template.components?.some(component => component.materialIds.includes(material.materialId));
        if (!draft.baseReleaseId || required) {
          const resourceId = await deps.materialResourceId(identity, courseId, template.releaseId, material.materialId);
          retainMaterial(material, resourceId);
        }
      }
      const studentMaterialIds = new Set(materials.filter(item => item.access === 'student').map(item => item.materialId));
      const bindings = await selectedBindings(fields, template, studentMaterialIds);
      const executionPlan = activityExecutionPlan(bindings, template);
      return deps.register({ formatVersion: 1, requestId: input.requestId, course: { courseId, name: String(course.name) },
        task: { taskId, title: fields.title, summary: fields.summary },
        release: { releaseId: preview.candidateReleaseId,
          objectives: fields.checklist?.map(item => item.text) ?? fields.objectives.filter(Boolean),
          ...(managed ? { taskContent: fields.summary, checklist: fields.checklist ?? [] } : {}),
          ...(preview.deadlineAt ? { deadlineAt: preview.deadlineAt } : {}),
          requirements: [fields.requirements || fields.summary, fields.assessment && '评价依据\n' + fields.assessment].filter(Boolean).join('\n\n'),
          helpPolicy: fields.helpPolicy, materials, starterWorks: template?.starterWorks ?? [], capabilities: template?.capabilities ?? [],
          ...(bindings.length ? { components: bindings } : {}),
          ...(template?.skills ? { skills: template.skills } : {}),
          ...(executionPlan ? { executionPlan } : {}) }, resources },
      async tx => {
        await assertRevision(tx, preview.draftId, preview.revision);
        if ((await blockedFields(tx, preview.draftId)).size) throw new StorageError('conflict');
        if (await isPublished(preview.draftId, tx)) throw new StorageError('conflict');
        if (distribution && !await deps.publications.assertAudience(identity, courseId, distribution, tx))
          throw new StorageError('conflict');
      }, distribution, existing, materialResources);
    }
    if (input.action === 'draftSaveResult') {
      const receipt = await storage.receipt(operationId('teacher-design:' + input.requestId));
      const saved = teacherDraftSaveReceiptSchema.safeParse(receipt?.result).data;
      if (!saved) return null;
      const result = 'status' in saved && saved.status === 'merged' ? saved.draft : saved;
      const draftId = 'status' in result ? (result.target?.kind === 'draft' ? result.target.draftId : undefined) : result.draftId;
      if (!draftId || result.courseId !== courseId) return null;
      const { rows } = await storage.read(`SELECT 1 FROM teacher_task_drafts WHERE course_id=$1 AND draft_id=$2 AND author_id=$3`,
        [courseId, draftId, identity.principalId]);
      return rows.length ? saved : null;
    }
    if (input.action === 'create' && input.fields.publicMaterials.some(item => 'assetId' in item)) throw new StorageError('invalid');
    if (input.action === 'save') for (const item of input.fields.publicMaterials)
      if ('assetId' in item) await assertDraftFile(input.draftId, item);
    const requestId = operationId('teacher-design:' + input.requestId);
    const fingerprint = canonicalDigest({ courseId, subject: [identity.environmentId, identity.spaceId, identity.principalId], input });
    const previous = await storage.receipt(requestId, fingerprint);
    if (previous) return previous.result;
    if (input.action === 'propose') await verifyEvidence(input.proposal.evidence);
    if (input.action === 'recordConflict') await verifyEvidence(input.evidence);
    if (input.action === 'adopt') await verifyEvidence((await readProposal(input.proposalId)).proposal.evidence);
    const candidateReleaseId = operationId('teacher-release:' + requestId);
    const preparation = input.action === 'preview' ? await prepare(input.draftId, input.revision) : undefined;
    const revisionSource = input.action === 'revise' ? await deps.readRelease(identity, courseId, input.releaseId) : undefined;
    if (revisionSource) {
      const settings = await deps.publications.settings(revisionSource.releaseId);
      if (settings && settings.teacherId !== identity.principalId) throw new StorageError('forbidden');
    }
    const receipt = await storage.request({ requestId, fingerprint }, async tx => {
      if (revisionSource) {
        const { rows: [head] } = await tx.query(`SELECT r.release_id,t.summary FROM course_releases r JOIN course_tasks t USING(task_id)
          WHERE t.task_id=$1 ORDER BY r.published_at DESC,r.release_id LIMIT 1`, [revisionSource.taskId]);
        if (!head || head.release_id !== revisionSource.releaseId) throw new StorageError('conflict');
        const draftId = operationId(`teacher-revision:${identity.principalId}:${revisionSource.releaseId}`);
        const inserted = await tx.query(`INSERT INTO teacher_task_drafts(draft_id,course_id,revision,revision_of,author_id)
          VALUES($1,$2,1,$3,$4) ON CONFLICT DO NOTHING`, [draftId,courseId,revisionSource.releaseId,identity.principalId]);
        if (!inserted.rowCount) return readDraft(draftId, undefined, tx);
        const { taskId, releaseId: baseReleaseId } = revisionSource;
        const checklist = revisionSource.checklist ?? revisionSource.objectives.map((text,index) =>
          ({ itemId: operationId(`legacy-checklist:${baseReleaseId}:${index}`), text }));
        return save(tx, draftId, 1, { title: revisionSource.taskTitle, summary: revisionSource.taskContent ?? head.summary,
          requirements: revisionSource.requirements.slice(0,17000), objectives: checklist.map(item => item.text), checklist,
          assessment: '', helpPolicy: revisionSource.helpPolicy,
          publicMaterials: revisionSource.materials.map(material => ({ title: material.title, materialId: material.materialId, releaseId: baseReleaseId })),
        }, { taskId, baseReleaseId });
      }
      if (input.action === 'revise') throw new StorageError('missing');
      if (input.action === 'create') {
        const draftId = operationId('teacher-draft:' + requestId);
        await tx.query('INSERT INTO teacher_task_drafts(draft_id,course_id,revision,author_id) VALUES($1,$2,1,$3)',
          [draftId, courseId, input.fields.checklist !== undefined ? identity.principalId : null]);
        return save(tx, draftId, 1, input.fields);
      }
      if (input.action === 'save' && input.merge) {
        const revision = await lockedRevision(tx, input.draftId);
        const latest = await readDraft(input.draftId, revision, tx);
        const before = revision === input.revision ? latest : await readDraft(input.draftId, input.revision, tx);
        return mergeTeacherDraftSave(input, before, latest, await blockedFields(tx, input.draftId),
          await isPublished(input.draftId, tx), async fields => {
            await tx.query('UPDATE teacher_task_drafts SET revision=revision+1 WHERE draft_id=$1', [input.draftId]);
            return save(tx, input.draftId, revision + 1, fields, latest);
          });
      }
      await assertRevision(tx, input.draftId, input.revision);
      const published = await isPublished(input.draftId, tx);
      if (published && input.action !== 'preview') throw new StorageError('conflict');
      if (input.action === 'recordConflict') {
        if (new Set(input.evidence.map(item => 'kind' in item ? item.attachment.scope.sessionId + ':' + item.attachment.objectId
          : item.releaseId + ':' + (item.materialId ?? ''))).size < 2)
          throw new StorageError('invalid');
        const conflictId = operationId('teacher-conflict:' + requestId);
        await tx.query('INSERT INTO teacher_task_conflicts(conflict_id,draft_id,basis) VALUES($1,$2,$3)',
          [conflictId, input.draftId, JSON.stringify(input)]);
        return { conflictId };
      }
      if (input.action === 'resolveConflict') {
        const changed = await tx.query('UPDATE teacher_task_conflicts SET decision=$3 WHERE conflict_id=$1 AND draft_id=$2 AND decision IS NULL',
          [input.conflictId, input.draftId, input.decision]);
        if (!changed.rowCount) throw new StorageError('conflict');
        await tx.query('UPDATE teacher_task_drafts SET revision=revision+1 WHERE draft_id=$1', [input.draftId]);
        const current = await readDraft(input.draftId, input.revision, tx);
        return save(tx, input.draftId, input.revision + 1, current.fields, current);
      }
      if (input.action === 'save' || input.action === 'adopt') {
        const draft = await readDraft(input.draftId, input.revision, tx);
        const fields = input.action === 'save' ? input.fields : await selectedFields(tx, input, draft.fields);
        if (input.action === 'save' && [...await blockedFields(tx, input.draftId)].some(field =>
          canonicalDigest(fields[field] ?? null) !== canonicalDigest(draft.fields[field] ?? null))) throw new StorageError('conflict');
        if (input.action === 'adopt') {
          const blocked = await blockedFields(tx, input.draftId);
          if (input.fields.some(field => blocked.has(field))) throw new StorageError('conflict');
        }
        await tx.query('UPDATE teacher_task_drafts SET revision=revision+1 WHERE draft_id=$1', [input.draftId]);
        return save(tx, input.draftId, input.revision + 1, fields, draft);
      }
      const draft = await readDraft(input.draftId, input.revision, tx);
      if (input.action === 'propose') {
        if (!Object.keys(input.proposal.patch).length) throw new StorageError('invalid');
        const proposal = teacherDesignProposalSchema.parse({ draftId: draft.draftId, revision: draft.revision,
          proposalId: operationId('teacher-proposal:' + requestId), before: draft.fields, proposal: input.proposal });
        await tx.query('INSERT INTO teacher_task_proposals(proposal_id,draft_id,content) VALUES($1,$2,$3)',
          [proposal.proposalId, draft.draftId, JSON.stringify(proposal)]);
        return proposal;
      }
      const { fields } = draft;
      const settings = { scope: input.scope ?? 'course' as const,
        ...(input.studentIds?.length ? { studentIds: input.studentIds } : {}),
        ...(input.deadlineAt ? { deadlineAt: input.deadlineAt } : {}) };
      const blocking = [...preparation?.blocking ?? []];
      if ((await blockedFields(tx, draft.draftId)).size) blocking.push('请先裁定任务草稿的讲义冲突。');
      if (published) blocking.push('该任务已发布。');
      if (!published && draft.baseReleaseId) {
        const baseRelease = await deps.readRelease(identity, courseId, draft.baseReleaseId);
        const { rows: [task] } = await tx.query('SELECT summary FROM course_tasks WHERE task_id=$1', [baseRelease.taskId]);
        const baseFields = draftFieldsFromRelease(baseRelease, task ? String(task.summary) : undefined);
        const baseSettings = await deps.publications.settings(baseRelease.releaseId);
        const sameContent = teacherDesignFieldsSignature(fields) === teacherDesignFieldsSignature(baseFields);
        const sameAudience = (baseSettings?.scope ?? 'course') === settings.scope
          && JSON.stringify([...(baseSettings?.studentIds ?? [])].sort())
            === JSON.stringify([...(settings.studentIds ?? [])].sort());
        const sameDeadline = (baseRelease.deadlineAt ?? '') === (settings.deadlineAt ?? '');
        if (sameContent && sameAudience && sameDeadline) blocking.push('任务内容与发布设置均未变化。');
      }
      if (!fields.title) blocking.push('请填写任务标题。');
      if (fields.checklist !== undefined) {
        if (!fields.summary) blocking.push('请填写任务内容。');
        if (!fields.requirements) blocking.push('请填写任务要求。');
      } else {
        if (!fields.requirements && !fields.summary) blocking.push('请填写任务要求。');
        if (!fields.objectives.some(Boolean)) blocking.push('请填写至少一个学习目标。');
        if (input.scope !== undefined) blocking.push('请先保存本次任务草稿。');
      }
      if (!await deps.publications.assertAudience(identity, courseId, settings, tx))
        blocking.push('请从当前教学名单选择发布对象。');
      const preview = teacherReleasePreviewSchema.parse({ draftId: draft.draftId, revision: draft.revision, fields,
        blocking, ...settings, previewId: operationId('teacher-preview:' + requestId),
        requestId: operationId('teacher-confirm:' + requestId), candidateReleaseId,
        componentPreparation: preparation?.targets ?? [], visibleMaterialTitles: preparation?.titles ?? [] });
      await tx.query('INSERT INTO teacher_task_release_previews(preview_id,request_id,draft_id,content) VALUES($1,$2,$3,$4)',
        [preview.previewId, preview.requestId, draft.draftId, JSON.stringify(preview)]);
      return preview;
    });
    return receipt.result;

    async function componentRelease(source: { taskId: string; releaseId: string }) {
      const release = await deps.readRelease(identity, courseId, source.releaseId);
      if (release.taskId !== source.taskId || !release.components?.length) throw new StorageError('invalid');
      return release;
    }

    function draftFieldsFromRelease(release: CourseRelease, taskSummary?: string): TeacherDraftFields {
      const checklist = release.checklist ?? release.objectives.map((text, index) => ({
        itemId: operationId(`legacy-checklist:${release.releaseId}:${index}`), text,
      }));
      return {
        title: release.taskTitle,
        ...(release.components?.some(item => item.configuration.placement)
          ? { activityTools: releasedActivityTools(release.releaseId, release.components) } : {}),
        summary: release.taskContent ?? taskSummary ?? '',
        requirements: release.requirements.slice(0, 17000),
        objectives: checklist.map(item => item.text),
        checklist,
        publicMaterials: release.materials.map(material => ({
          title: material.title, releaseId: release.releaseId, materialId: material.materialId,
        })),
        assessment: '',
        helpPolicy: release.helpPolicy,
      };
    }
    async function prepare(draftId: string, revision: number) {
      const draft = await readDraft(draftId, revision);
      const titles = draft.fields.publicMaterials.map(item => item.title);
      const source = draft.fields.componentSource;
      if (!source && !draft.baseReleaseId && !draft.fields.activityTools?.length) return { titles };
      try {
        const template = draft.baseReleaseId ? await deps.readRelease(identity, courseId, draft.baseReleaseId)
          : source ? await componentRelease(source) : undefined;
        const bindings = await selectedBindings(draft.fields, template);
        if (!bindings.length) return { titles };
        const targets = await deps.prepare(identity, { requestId: operationId('teacher-deployment:' + requestId),
          courseId, taskId: draft.taskId ?? draftId, releaseId: candidateReleaseId, components: bindings, executionPlan: activityExecutionPlan(bindings, template) });
        const visible = draft.baseReleaseId ? titles : [...titles, ...(template?.materials ?? []).map(item => item.title)];
        return { titles: visible, targets, blocking: targets.filter(item => item.state !== 'ready').map(item => item.detail) };
      } catch (error) {
        if (!(error instanceof StorageError)) throw error;
        return { titles, blocking: ['组件版本或执行准备无法核验。'] };
      }
    }

    async function selectedFields(tx: OwnedTransaction, command: Extract<TeacherDesignCommand, { action: 'adopt' }>, current: z.infer<typeof teacherDraftSchema>['fields']) {
      const found = await readProposal(command.proposalId, tx);
      if (found.draftId !== command.draftId || found.revision !== command.revision)
        throw new StorageError('conflict');
      if (command.fields.some(field => pendingTeacherProposalFields(found.proposal).includes(field)))
        throw new StorageError('conflict');
      const patch = found.proposal.patch;
      for (const field of command.fields) if (!Object.hasOwn(patch, field)) throw new StorageError('invalid');
      return { ...current, ...Object.fromEntries(command.fields.map(field => [field, patch[field]])) };
    }
  }
  return { execute };
}
