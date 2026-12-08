import type { ContextMaterial, ScenarioInput } from '@xunjie/agent-runtime';
import { sessionMessageAttachmentNamesSchema, sessionMessageMaterialSchema } from '@xunjie/contracts/session-materials';
import { canonicalDigest } from '@xunjie/storage/identity';

export function inputMaterials(input: ScenarioInput, author: 'student' | 'teacher' = 'student'): ContextMaterial[] {
  const materials = new Map<string, ContextMaterial>();
  for (const entry of input.inputs ?? []) {
    const context = entry.context;
    const attachments = Array.isArray(context.materials) ? context.materials : [];
    const names = new Map(sessionMessageAttachmentNamesSchema.safeParse(context.attachmentNames).data
      ?.map(item => [item.requestId, item.name]));
    for (const raw of attachments) {
      const value = sessionMessageMaterialSchema.safeParse(raw).data;
      if (!value || value.scope.sessionId !== input.sessionId) continue;
      // Summary/native source sets key by sourceId. Different fixed versions or input grants
      // must not overwrite each other, even when they refer to the same attachment object.
      const sourceId = 'attachment:' + canonicalDigest({ inputId: entry.inputId, source: value });
      materials.set(entry.inputId + ':' + sourceId, { materialId: 'M-' + canonicalDigest(sourceId).slice(0, 24), sourceId, inputId: entry.inputId,
        kind: 'private-material', author, label: names.get(value.requestId) ?? (value.kind === 'pdf' ? '本轮 PDF 附件' : '本轮文本附件'),
        version: String(value.version),
        range: null, digest: canonicalDigest(value), content: null, readState: 'reference-only',
        readReason: '附件正文未自动装入上下文；请使用资料工具读取固定版本和范围。',
        reader: value.kind === 'pdf' ? { tool: 'read_pdf', fixedArguments: { documentId: value.objectId, sha256: value.sha256 } }
          : { tool: 'read_personal_material', fixedArguments: { materialId: value.objectId, version: value.version, sha256: value.sha256 } },
        source: value, citationAllowed: false });
    }
  }
  return [...materials.values()];
}
