import { createHash } from 'node:crypto';
import { z } from 'zod';
import { StorageError, type Migration, type OwnedStorage, type OwnedTransaction } from '@xunjie/storage';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';
import { teacherDesignCommandSchema, teacherDesignProposalSchema, teacherDraftSchema,
  teacherReleasePreviewSchema, pendingTeacherProposalFields, teacherCourseFileSchema, teacherCourseFileTypes, type TeacherDesignCommand } from '@xunjie/contracts/teacher-agent';
import type { CourseImport, CourseMaterialContent, CourseRegistrationResult, CourseRelease } from '@xunjie/contracts/courses';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';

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
  authorize(identity: SpaceIdentity, courseId: string): Promise<void>;
  verifyEvidence(identity: SpaceIdentity, courseId: string, evidence: Extract<z.infer<typeof teacherDesignProposalSchema>['proposal']['evidence'][number], { releaseId: string }>[]): Promise<void>;
  readRelease(identity: SpaceIdentity, courseId: string, releaseId: string): Promise<CourseRelease>;
  readMaterial(identity: SpaceIdentity, courseId: string, releaseId: string, materialId: string): Promise<CourseMaterialContent>;
  prepare(identity: SpaceIdentity, value: Pick<CourseImport['release'], 'components' | 'executionPlan'> &
    { requestId: string; courseId: string; taskId: string; releaseId: string }):
    Promise<{ detail: string; state: string }[]>;
  register(value: CourseImport, guard: (tx: OwnedTransaction) => Promise<void>): Promise<CourseRegistrationResult>;
  result(requestId: string): Promise<CourseRegistrationResult | null>;
};

export function createTeacherDesign(storage: OwnedStorage, deps: CourseDesignDependencies) {
  async function execute(identity: SpaceIdentity, courseId: string, value: unknown,
    verifyAttachment?: (source: Extract<z.infer<typeof teacherDesignProposalSchema>['proposal']['evidence'][number], { kind: 'attachment' }>) => Promise<void>) {
    const input = teacherDesignCommandSchema.parse(value);
    await deps.authorize(identity, courseId);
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
        WHERE d.course_id=$1 AND d.draft_id=$2`, [courseId, draftId, revision ?? null]);
      if (!row) throw new StorageError('missing');
      return teacherDraftSchema.parse(row.snapshot);
    };
    const readProposal = async (proposalId: string, tx?: OwnedTransaction) => {
      const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
      const { rows: [row] } = await query(`SELECT p.content FROM teacher_task_proposals p
        JOIN teacher_task_drafts d ON d.draft_id=p.draft_id WHERE d.course_id=$1 AND p.proposal_id=$2`, [courseId, proposalId]);
      if (!row) throw new StorageError('missing');
      return teacherDesignProposalSchema.parse(row.content);
    };
    const readPreview = async (requestId: string) => {
      const { rows: [row] } = await storage.read(`SELECT p.content FROM teacher_task_release_previews p
        JOIN teacher_task_drafts d ON d.draft_id=p.draft_id WHERE d.course_id=$1 AND p.request_id=$2`, [courseId, requestId]);
      if (!row) throw new StorageError('missing');
      return teacherReleasePreviewSchema.parse(row.content);
    };
    async function assertRevision(tx: OwnedTransaction, draftId: string, revision: number) {
      const { rows: [row] } = await tx.query(
        'SELECT revision FROM teacher_task_drafts WHERE course_id=$1 AND draft_id=$2 FOR UPDATE', [courseId, draftId]);
      if (!row) throw new StorageError('missing');
      if (row.revision !== revision) throw new StorageError('conflict');
    }
    async function isPublished(draftId: string, tx?: OwnedTransaction) {
      const query = tx ? tx.query.bind(tx) : storage.read.bind(storage);
      const { rows } = await query('SELECT 1 FROM course_tasks WHERE task_id=$1 AND course_id=$2', [draftId, courseId]);
      return rows.length > 0;
    }
    async function blockedFields(tx: OwnedTransaction, draftId: string) {
      const { rows } = await tx.query('SELECT basis FROM teacher_task_conflicts WHERE draft_id=$1 AND decision IS NULL', [draftId]);
      return new Set(rows.flatMap(row => {
        const basis = teacherDesignCommandSchema.parse(row.basis);
        return basis.action === 'recordConflict' ? basis.fields : [];
      }));
    }
    async function save(tx: OwnedTransaction, draftId: string, revision: number, fields: unknown) {
      const draft = teacherDraftSchema.parse({ courseId, draftId, revision, fields, updatedAt: new Date().toISOString() });
      await tx.query('INSERT INTO teacher_task_draft_revisions(draft_id,revision,snapshot) VALUES($1,$2,$3)',
        [draftId, revision, JSON.stringify(draft)]);
      return draft;
    }
    if (input.action === 'release') {
      const release = await deps.readRelease(identity, courseId, input.releaseId);
      if (release.taskId !== input.taskId) throw new StorageError('invalid');
      return release;
    }
    const materialReceiptId = (draftId: string, assetId: string) => operationId('draft-file:' + draftId + ':' + assetId);
    async function assertDraftFile(draftId: string, file: z.infer<typeof teacherCourseFileSchema>) {
      const receipt = await storage.receipt(materialReceiptId(draftId, file.assetId));
      if (!receipt || canonicalDigest(teacherCourseFileSchema.parse(receipt.result)) !== canonicalDigest(file))
        throw new StorageError('forbidden');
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
        WHERE d.course_id=$1 AND NOT EXISTS (
          SELECT 1 FROM course_tasks t WHERE t.task_id=d.draft_id AND t.course_id=d.course_id
        ) ORDER BY d.draft_id`, [courseId]);
      return rows.map(row => teacherDraftSchema.parse(row.snapshot));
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
    if (input.action === 'publication') return readPreview(input.requestId);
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
      const resources: CourseImport['resources'] = [];
      const materials: CourseImport['release']['materials'] = [];
      const addMaterial = (material: CourseMaterialContent) => {
        const { contentBase64, ...meta } = material;
        const path = 'materials/' + material.materialId;
        materials.push({ ...meta, path, access: 'student' });
        resources.push({ path, contentBase64 });
      };
      for (const [index, item] of fields.publicMaterials.entries()) {
        if ('assetId' in item) await assertDraftFile(preview.draftId, item);
        const bytes = 'text' in item ? Buffer.from(item.text) : Buffer.from(await storage.readResource(item.assetId));
        addMaterial({ materialId: operationId('teacher-public-material:' + preview.candidateReleaseId + ':' + index),
          title: item.title, mediaType: 'text' in item ? 'text/plain' : item.mediaType, byteLength: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'), contentBase64: bytes.toString('base64') });
      }
      const template = fields.componentSource && await componentRelease(fields.componentSource);
      if (template) for (const material of template.materials)
        addMaterial(await deps.readMaterial(identity, courseId, template.releaseId, material.materialId));
      return deps.register({ formatVersion: 1, requestId: input.requestId, course: { courseId, name: String(course.name) },
        task: { taskId: preview.draftId, title: fields.title, summary: fields.summary },
        release: { releaseId: preview.candidateReleaseId, objectives: fields.objectives.filter(Boolean),
          requirements: [fields.requirements || fields.summary, fields.assessment && '评价依据\n' + fields.assessment].filter(Boolean).join('\n\n'),
          helpPolicy: fields.helpPolicy, materials, starterWorks: template?.starterWorks ?? [], capabilities: template?.capabilities ?? [],
          ...(template?.components ? { components: template.components } : {}),
          ...(template?.executionPlan ? { executionPlan: template.executionPlan } : {}) }, resources },
      async tx => {
        await assertRevision(tx, preview.draftId, preview.revision);
        if ((await blockedFields(tx, preview.draftId)).size) throw new StorageError('conflict');
        if (await isPublished(preview.draftId, tx)) throw new StorageError('conflict');
      });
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
    const receipt = await storage.request({ requestId, fingerprint }, async tx => {
      if (input.action === 'create') {
        const draftId = operationId('teacher-draft:' + requestId);
        await tx.query('INSERT INTO teacher_task_drafts(draft_id,course_id,revision) VALUES($1,$2,1)', [draftId, courseId]);
        return save(tx, draftId, 1, input.fields);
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
        return save(tx, input.draftId, input.revision + 1, (await readDraft(input.draftId, input.revision, tx)).fields);
      }
      if (input.action === 'save' || input.action === 'adopt') {
        const draft = await readDraft(input.draftId, input.revision, tx);
        const fields = input.action === 'save' ? input.fields : await selectedFields(tx, input, draft.fields);
        if (input.action === 'adopt') {
          const blocked = await blockedFields(tx, input.draftId);
          if (input.fields.some(field => blocked.has(field))) throw new StorageError('conflict');
        }
        await tx.query('UPDATE teacher_task_drafts SET revision=revision+1 WHERE draft_id=$1', [input.draftId]);
        return save(tx, input.draftId, input.revision + 1, fields);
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
      const blocking = [...preparation?.blocking ?? []];
      if ((await blockedFields(tx, draft.draftId)).size) blocking.push('请先裁定任务草稿的讲义冲突。');
      if (published) blocking.push('该任务已发布。');
      if (!fields.title) blocking.push('请填写任务标题。');
      if (!fields.requirements && !fields.summary) blocking.push('请填写任务要求。');
      if (!fields.objectives.some(Boolean)) blocking.push('请填写至少一个学习目标。');
      const preview = teacherReleasePreviewSchema.parse({ draftId: draft.draftId, revision: draft.revision, fields,
        blocking, scope: 'course', previewId: operationId('teacher-preview:' + requestId),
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
    async function prepare(draftId: string, revision: number) {
      const draft = await readDraft(draftId, revision);
      const titles = draft.fields.publicMaterials.map(item => item.title);
      const source = draft.fields.componentSource;
      if (!source) return { titles };
      try {
        const template = await componentRelease(source);
        const targets = await deps.prepare(identity, { requestId: operationId('teacher-deployment:' + requestId),
          courseId, taskId: draftId, releaseId: candidateReleaseId, components: template.components, executionPlan: template.executionPlan });
        const visible = [...titles, ...template.materials.map(item => item.title)];
        return { titles: visible, targets, blocking: [...targets.filter(item => item.state !== 'ready').map(item => item.detail),
          ...(visible.length > 100 ? ['公开资料超过单次发布上限。'] : [])] };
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
