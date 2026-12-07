import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { StorageError, type OwnedStorage } from '@xunjie/storage';
import { operationId } from '@xunjie/storage/identity';
import {
  componentAgentInterfaceSchema,
  componentImportSchema,
  type ComponentAgentInterface,
  type ComponentImport,
  type ComponentSemanticReference,
  type StateShape,
} from '@xunjie/contracts/components';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import {
  extractableArtifactSummarySchema,
  teacherComponentAuthoredSourceSchema,
  type ExtractableArtifactSummary,
  type TeacherComponentAuthoredSource,
} from '@xunjie/contracts/teacher-component-library';
import {
  teachingArtifactPayloadSchema,
  teachingArtifactRevisionSchema,
  teachingArtifactSchema,
  type TeachingArtifactPayload,
} from '@xunjie/contracts/teaching-artifacts';
import { renderAuthoredComponent } from '@xunjie/ui/course-component';

const WP09_ONLY_CAPABILITIES = [
  'student.respond',
  'materials.read',
  'observations.read',
  'reference.select',
  'execution.submit',
] as const;

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function deriveSemanticReferences(payload: TeachingArtifactPayload): ComponentSemanticReference[] {
  const refs: ComponentSemanticReference[] = [];
  if (payload.stateShape.type === 'object') {
    for (const [propName, propShape] of Object.entries(payload.stateShape.properties)) {
      if (propShape.type === 'array' && propShape.items.type === 'object') {
        const itemProps = propShape.items.properties;
        const propKeys = Object.keys(itemProps);
        const idField = propKeys.find(k => k === 'id' || k.endsWith('Id')) ?? propKeys[0];
        const titleField = propKeys.find(k => ['title', 'name', 'quote', 'label'].includes(k))
          ?? propKeys.find(k => k !== idField && itemProps[k]?.type === 'string')
          ?? idField;
        if (idField && titleField) {
          const summaryFields = propKeys.filter(k => k !== idField && k !== titleField).slice(0, 4);
          refs.push({
            kind: 'state-objects',
            typeId: 'component-state-objects',
            version: 1,
            origin: 'state',
            listPath: propName,
            idField,
            titleField,
            summaryFields,
          });
        }
      }
    }
  }
  if (refs.length === 0) {
    refs.push({
      kind: 'text-excerpt',
      typeId: 'component-text-excerpt',
      version: 1,
      origin: 'state',
      maxChars: 600,
    });
  }
  return refs;
}

function buildCompatibilityScript(rawJs: string): string {
  new Script(rawJs);
  const shim = [
    '(() => {',
    '  let restoredState = null;',
    '  let waiters = [];',
    '  const ensureRestored = () => restoredState !== null ? Promise.resolve(restoredState) : new Promise(resolve => waiters.push(resolve));',
    '  window.courseWork.onRestore(saved => {',
    '    restoredState = saved === undefined ? {} : saved;',
    '    const q = waiters.splice(0);',
    '    for (const fn of q) fn(restoredState);',
    '  });',
    '  const caps = ["workspace.read", "workspace.change"];',
    '  window.xunjie = {',
    '    async read() { const content = await ensureRestored(); return { contentId: "component-state", content }; },',
    '    async change(next) { restoredState = next; window.courseWork.save(next); return { contentId: "component-state", content: next }; },',
    '    async capabilities() { return { capabilities: [...caps], readOnly: false }; },',
    '    materials: { async read() { return window.courseWork.materials; } },',
    '    observations: { async read() { return null; } },',
    '    reference: {',
    '      async select(input) {',
    '        if (input && typeof input.text === "string") {',
    '          return window.courseWork.selectReference({ typeId: "component-text-excerpt", version: 1, target: { text: input.text } });',
    '        }',
    '        if (input && typeof input.objectId === "string") {',
    '          return window.courseWork.selectReference({ typeId: "component-state-objects", version: 1, target: { objectIds: [input.objectId] } });',
    '        }',
    '        throw new Error("invalid-reference");',
    '      },',
    '    },',
    '    respond() { return Promise.reject(new Error("respond-not-supported-in-component")); },',
    '    execution: {',
    '      submit() { return Promise.reject(new Error("execution-not-supported-in-extracted-c1")); },',
    '      query() { return Promise.resolve(null); },',
    '    },',
    '  };',
    '})();',
  ].join('\n');
  return `${shim}\n${rawJs}`;
}

function buildSelfTestChecks(shape: StateShape, initialState: unknown) {
  const badState: unknown = shape.type === 'object' ? 'invalid-state-primitive' : { __invalid: true };
  return {
    selfTestVersion: 1,
    kind: 'state-roundtrip' as const,
    checks: [
      {
        checkId: 'extracted-initial-state',
        description: '接受提取后的合法初始状态结构',
        sampleState: initialState,
        expectValid: true,
      },
      {
        checkId: 'extracted-invalid-state',
        description: '拒绝不符合声明结构的非法状态',
        sampleState: badState,
        expectValid: false,
      },
    ],
  };
}

export function extractComponentFromTeachingArtifact(options: {
  payload: unknown;
  title?: string;
  summary?: string;
  tags?: string[];
  componentId?: string;
}): {
  title: string;
  summary: string;
  tags: string[];
  authoredSource: TeacherComponentAuthoredSource;
  bundle: ComponentImport;
  strippedCapabilities: string[];
} {
  const payload = teachingArtifactPayloadSchema.parse(options.payload);
  const title = (options.title?.trim() || payload.title).slice(0, 100);
  const strippedCapabilities = payload.requiredCapabilities.filter(cap =>
    (WP09_ONLY_CAPABILITIES as readonly string[]).includes(cap),
  );
  const sanitizedJs = buildCompatibilityScript(payload.javascript);
  const authoredSource = teacherComponentAuthoredSourceSchema.parse({
    markup: payload.html,
    css: payload.css,
    script: sanitizedJs,
    work: {
      shape: payload.stateShape,
      initial: payload.initialState,
    },
  });
  const html = renderAuthoredComponent({
    title,
    markup: authoredSource.markup,
    css: authoredSource.css,
    script: authoredSource.script,
    work: authoredSource.work,
  });
  const bytes = Buffer.from(html, 'utf8');
  const componentId = options.componentId ?? operationId(`extracted-component:${sha256Hex(bytes)}:${title}`);
  const summaryParts = [
    options.summary?.trim(),
    payload.semanticObjects.map(obj => `${obj.meaning}：${obj.summary}`).join('；'),
  ].filter(Boolean);
  const summary = (summaryParts[0] || `从教学产物「${payload.title}」提取的可复用课程组件。`).slice(0, 500);
  const tags = (options.tags?.length ? options.tags : ['产物提取', payload.display === 'page' ? '全页组件' : '交互卡片']).slice(0, 8);

  const semanticReferences = deriveSemanticReferences(payload);
  const stateViews: NonNullable<ComponentAgentInterface['stateViews']> = payload.semanticFields.length > 0
    ? [{
      viewId: 'artifact-state',
      description: `读取组件「${title}」的结构化学习状态字段`,
      fields: payload.semanticFields.slice(0, 16).map(field => ({
        path: field.key,
        meaning: field.meaning,
        maxChars: 500,
      })),
    }]
    : [];

  const objectHints = payload.semanticObjects.map(item => `${item.id}（${item.meaning}）`).join('、');
  const guidanceSummary = [
    `由课堂教学产物「${payload.title}」清洗提取，仅保留通用品态结构，不含原活动与具体学生记录。`,
    objectHints ? `主要可引用对象：${objectHints}。` : '',
  ].filter(Boolean).join(' ').slice(0, 1000);

  const agentInterface = componentAgentInterfaceSchema.parse({
    version: 1,
    ...(stateViews.length ? { stateViews } : {}),
    agentGuidance: {
      summary: guidanceSummary,
      nonClaims: [
        '组件提取自单个教学产物并已剥离实例数据，不代表原课堂结论或学生评分。',
      ],
    },
  });

  const bundle = componentImportSchema.parse({
    requestId: operationId(`extract-req:${componentId}`),
    manifest: {
      formatVersion: 4,
      componentId,
      version: 1,
      hostApiVersion: 1,
      preparationProtocolVersion: 2,
      title,
      entry: {
        resourceId: operationId(`extract-entry:${componentId}`),
        sha256: sha256Hex(bytes),
        byteLength: bytes.byteLength,
        mediaType: 'text/html',
      },
      stateVersion: payload.stateVersion,
      stateShape: payload.stateShape,
      initialState: payload.initialState,
      requiredCapabilities: ['workspace.read', 'workspace.change'],
      meta: {
        summary,
        tags,
      },
      semanticReferences,
      agentInterface,
      selfTest: buildSelfTestChecks(payload.stateShape, payload.initialState),
    },
    contentBase64: bytes.toString('base64'),
  });

  return {
    title,
    summary,
    tags,
    authoredSource,
    bundle,
    strippedCapabilities,
  };
}

export async function listExtractableArtifacts(
  storage: OwnedStorage,
  identity: SpaceIdentity,
): Promise<ExtractableArtifactSummary[]> {
  if (identity.kind !== 'school') throw new StorageError('forbidden');
  const { rows } = await storage.read(`
    SELECT a.id AS activity_id, ta.body AS artifact_body, tr.body AS revision_body, tr.version
    FROM teaching_artifacts ta
    JOIN activities a ON a.id = ta.activity_id
    JOIN teaching_artifact_revisions tr ON tr.artifact_id = ta.artifact_id
    WHERE a.space_environment_id = $1 AND a.space_id = $2 AND a.principal_id = $3
    ORDER BY tr.version DESC, ta.artifact_id
    LIMIT 60
  `, [identity.environmentId, identity.spaceId, identity.principalId]);

  const seen = new Set<string>();
  const results: ExtractableArtifactSummary[] = [];
  for (const row of rows) {
    const artifact = teachingArtifactSchema.safeParse(row.artifact_body);
    const rev = teachingArtifactRevisionSchema.safeParse(row.revision_body);
    if (!artifact.success || !rev.success || artifact.data.shelved) continue;
    if (seen.has(artifact.data.artifactId)) continue;
    const targetRev = artifact.data.activeRevisionId ?? artifact.data.latestRevisionId;
    if (rev.data.revisionId !== targetRev && Number(row.version) !== rev.data.version) continue;
    seen.add(artifact.data.artifactId);
    results.push(extractableArtifactSummarySchema.parse({
      artifactId: artifact.data.artifactId,
      activityId: String(row.activity_id),
      revisionId: rev.data.revisionId,
      version: rev.data.version,
      title: rev.data.payload.title,
      display: rev.data.payload.display,
      createdAt: rev.data.createdAt,
      payload: rev.data.payload,
    }));
  }
  return results;
}

export async function readExtractableArtifactPayload(
  storage: OwnedStorage,
  identity: SpaceIdentity,
  artifactId: string,
  revisionId?: string,
): Promise<TeachingArtifactPayload> {
  if (identity.kind !== 'school') throw new StorageError('forbidden');
  const { rows } = await storage.read(`
    SELECT ta.body AS artifact_body, tr.body AS revision_body, tr.version
    FROM teaching_artifacts ta
    JOIN activities a ON a.id = ta.activity_id
    JOIN teaching_artifact_revisions tr ON tr.artifact_id = ta.artifact_id
    WHERE ta.artifact_id = $1 AND a.space_environment_id = $2 AND a.space_id = $3 AND a.principal_id = $4
    ORDER BY tr.version DESC
  `, [artifactId, identity.environmentId, identity.spaceId, identity.principalId]);

  if (!rows.length) throw new StorageError('missing');
  const artifact = teachingArtifactSchema.parse(rows[0]!.artifact_body);
  if (artifact.shelved) throw new StorageError('conflict');
  const targetRevId = revisionId ?? artifact.activeRevisionId ?? artifact.latestRevisionId;
  for (const row of rows) {
    const rev = teachingArtifactRevisionSchema.parse(row.revision_body);
    if (rev.revisionId === targetRevId) {
      return rev.payload;
    }
  }
  if (!revisionId) {
    return teachingArtifactRevisionSchema.parse(rows[0]!.revision_body).payload;
  }
  throw new StorageError('missing');
}
