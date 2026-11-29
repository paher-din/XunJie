import type { ContextMaterial, Facts, ScenarioInput } from '@xunjie/agent-runtime';
import { canonicalDigest } from '@xunjie/storage/identity';

export function inputMaterials(input: ScenarioInput, author: 'student' | 'teacher' = 'student'): ContextMaterial[] {
  const materials = new Map<string, ContextMaterial>();
  for (const entry of input.inputs ?? []) {
    const context = entry.context;
    const attachments = Array.isArray(context.materials) ? context.materials : [];
    for (const raw of attachments) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const value = raw as Record<string, unknown>;
      if (typeof value.objectId !== 'string' || typeof value.kind !== 'string') continue;
      const sourceId = 'attachment:' + value.kind + ':' + value.objectId;
      materials.set(entry.inputId + ':' + sourceId, { materialId: 'M-' + canonicalDigest(sourceId).slice(0, 24), sourceId, inputId: entry.inputId,
        kind: 'private-material', author, label: value.kind === 'pdf' ? '本轮 PDF 附件' : '本轮文本附件',
        version: typeof value.version === 'string' || typeof value.version === 'number' ? String(value.version) : null,
        range: null, digest: canonicalDigest(value), content: null, readState: 'reference-only',
        readReason: '附件正文未自动装入上下文；请使用资料工具读取固定版本和范围。',
        source: value as Facts, citationAllowed: true });
    }
  }
  return [...materials.values()];
}
