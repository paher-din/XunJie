import type { AgentTool, Facts, HistoryEntry, ScenarioInput } from '@xunjie/agent-runtime';
import { teacherAttachmentSchema, teacherCourseChatInputContextSchema, teacherSkillSelections, type TeacherAttachment } from '@xunjie/contracts/teacher-agent';
import { canonicalDigest } from '@xunjie/storage/identity';
import { documentToolNames, searchReceiptSchema } from '../capabilities/documents/index.js';

const documentTools = new Set(documentToolNames);
const skillTools = new Set(['skill_load', 'skill_read']);
const object = (value: unknown): Facts | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Facts : undefined;

export function scopeAttachmentTools(tools: readonly AgentTool[], inputId: string): AgentTool[] {
  return tools.map(tool => ({ ...tool, async execute(...args) {
    const result = await tool.execute(...args);
    if (result.kind !== 'completed') return result;
    const data = object(result.data);
    const source = object(data?.source);
    return source ? { ...result, data: { ...data, source: { ...source, teacherAttachmentInputId: inputId } } } : result;
  } }));
}

type SkillVersion = { skillId: string; version: number; digest?: string };

export async function authorizeTeacherHistory(input: ScenarioInput, history: readonly HistoryEntry[],
  availableSkills: () => Promise<readonly SkillVersion[]>,
  verifyAttachment?: (attachment: TeacherAttachment) => Promise<void>): Promise<HistoryEntry[]> {
  const origin = input.originInput ?? input.resumedInput;
  const context = teacherCourseChatInputContextSchema.parse(origin?.context ?? {});
  const attachments = await authorizedTeacherAttachments(input.sessionId, context.materials ?? [], verifyAttachment);
  const selections = teacherSkillSelections(context);
  let resolvedSkills: Promise<readonly SkillVersion[]> | undefined;

  function fixedAttachment(source: Facts) {
    const scope = object(source.scope);
    if (scope?.kind !== 'session' || scope.sessionId !== input.sessionId) return false;
    const id = source.objectId ?? source.materialId ?? source.documentId;
    const digest = source.sha256 ?? source.documentSha256;
    return attachments.some(ref => ref.kind === source.kind && ref.objectId === id && ref.sha256 === digest
      && (ref.kind === 'pdf' ? ref.version === (source.version ?? digest) : String(ref.version) === String(source.version)));
  }

  async function permitted(source: Facts): Promise<boolean> {
    if (source.kind === 'tool-call') {
      const nested = object(source.source);
      if (skillTools.has(String(source.toolName))) return nested?.kind === 'teacher-skill' && permitted(nested);
      if (documentTools.has(String(source.toolName))) return !!nested && attachmentSource(nested);
      return nested ? permitted(nested) : true;
    }
    if (source.kind === 'teacher-skill') {
      if (!origin || source.inputId !== origin.inputId || !selections.some(ref =>
        ref.skillId === source.skillId && ref.version === source.version)) return false;
      resolvedSkills ??= availableSkills().catch(() => []);
      return typeof source.packageDigest === 'string' && (await resolvedSkills).some(ref =>
        ref.skillId === source.skillId && ref.version === source.version && ref.digest === source.packageDigest);
    }
    if (source.kind === 'teacher-image') return !!origin && source.inputId === origin.inputId
      && !!context.messageImages?.some(image => image.imageId === source.imageId
        && image.version === source.version && image.sha256 === source.sha256);
    if (source.teacherAttachmentInputId !== undefined || teacherAttachmentSchema.safeParse(source).success)
      return attachmentSource(source);
    return true;
  }

  function attachmentSource(source: Facts): boolean {
    if (!origin || !attachments.length) return false;
    const { teacherAttachmentInputId, ...fixed } = source;
    if (teacherAttachmentInputId !== undefined && teacherAttachmentInputId !== origin.inputId) return false;
    const submitted = teacherAttachmentSchema.safeParse(fixed).data;
    if (submitted) return attachments.some(item => canonicalDigest(item) === canonicalDigest(submitted));
    if (fixed.kind === 'pdf' || fixed.kind === 'personal-material') return fixedAttachment(fixed);
    if (fixed.kind === 'material-list') return Array.isArray(fixed.references)
      && fixed.references.every(ref => { const item = object(ref); return !!item && fixedAttachment(item); });
    if (fixed.kind === 'material-search') {
      const receipt = searchReceiptSchema.safeParse(fixed).data;
      if (!receipt || receipt.turnId !== input.turnId || receipt.scope.kind !== 'session'
        || receipt.scope.sessionId !== input.sessionId || !receipt.selection) return false;
      const { personalReferences, pdfReferences, pdfDocuments } = receipt.selection;
      return [...personalReferences, ...pdfReferences].every(ref => fixedAttachment(ref.source))
        && (pdfDocuments ?? []).every(doc => fixedAttachment({ kind: 'pdf', scope: receipt.scope, ...doc }));
    }
    return false;
  }

  const checks = new Map<string, Promise<boolean>>();
  function checked(source: Facts) {
    const key = canonicalDigest(source);
    let pending = checks.get(key);
    if (!pending) {
      pending = permitted(source).catch(() => false);
      checks.set(key, pending);
    }
    return pending;
  }
  const allowed = await Promise.all(history.map(async entry => {
    const sources = entry.sources ?? [];
    const name = entry.toolName ?? '';
    if (skillTools.has(name) || documentTools.has(name)) {
      if (entry.turnId !== input.turnId) return false;
      if (entry.toolOutcome === 'error') {
        if (!origin) return false;
        if (skillTools.has(name) ? !selections.length : !attachments.length) return false;
      } else if (!sources.some(({ source }) => source.kind === 'tool-call' && source.toolName === name)) return false;
    }
    // A reply or summary may reuse any of its sources. Removing the receipt alone leaves its content visible.
    return (await Promise.all(sources.map(({ source }) => checked(source)))).every(Boolean);
  }));
  return history.filter((_entry, index) => allowed[index]);
}

export async function authorizedTeacherAttachments(sessionId: string, attachments: readonly TeacherAttachment[],
  verify?: (attachment: TeacherAttachment) => Promise<void>): Promise<TeacherAttachment[]> {
  const scoped = attachments.filter(item => item.scope.sessionId === sessionId);
  if (!verify) return scoped;
  const checked = await Promise.allSettled(scoped.map(item => verify(item)));
  return scoped.filter((_item, index) => checked[index]?.status === 'fulfilled');
}
