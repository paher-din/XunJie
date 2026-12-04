import { z } from 'zod';
import type { AgentConversation } from '@xunjie/contracts/agent-service';
import { parseCitationText } from '@xunjie/contracts/agent-citations';
import { workspaceMessageSourceSchema, type WorkspaceMessageSource } from '@xunjie/contracts/student-learning';
import { canonicalDigest, operationId } from '@xunjie/storage/identity';

const hitSchema = workspaceMessageSourceSchema.omit({ kind: true, quote: true }).extend({
  excerpt: z.string().min(1).max(400), title: z.string().min(1).max(200),
}).strip();
const searchEvidenceSchema = z.object({ citationAllowed: z.literal(true), readState: z.string(), visibleInHistory: z.boolean().optional(),
  source: z.object({ kind: z.literal('tool-call'), toolName: z.literal('search_workspace_history'), toolCallId: z.string() }),
});
type Hit = z.infer<typeof hitSchema>;
type Answer = AgentConversation['messages'][number];
// Chinese nested quotations often change glyphs when another pair of quotes surrounds them.
// This comparison preserves UTF-16 offsets. The displayed claim always comes from the original.
const singleQuoted = /(?<![\p{Script=Latin}\p{N}])'([^\r\n]{1,400}?)'(?![\p{Script=Latin}\p{N}])/gu;
const punctuation = (text: string) => text.replace(singleQuoted, '"$1"').replace(/[“”‘’「」『』]/gu, '"');

/** Only search results visible in this exact model attempt can supply a clickable source. */
export function workspaceMessageCitations(answer: Answer, raw: string, materials: unknown[],
  searches: ReadonlyMap<string, unknown>) {
  const hits: Hit[] = [];
  for (const material of materials) {
    const evidence = searchEvidenceSchema.safeParse(material).data;
    if (!evidence || evidence.readState !== 'included' && !evidence.visibleInHistory) continue;
    const items = searches.get(evidence.source.toolCallId);
    if (Array.isArray(items)) for (const item of items) {
      const hit = hitSchema.safeParse(item);
      if (hit.success) hits.push(hit.data);
    }
  }
  const citations: NonNullable<AgentConversation['citations']> = [];
  if (!hits.length) return { text: answer.text, citations };
  const { text, hints } = parseCitationText(raw), normalized = punctuation(text);
  let citedText = text;
  const spans = new Map<string, { start: number; end: number }>();
  function span(start: number, end: number) {
    if (end > start && end - start <= 400) spans.set(start + ':' + end, { start, end });
  }
  // Whole returned passages can be cited verbatim even without Markdown or quote delimiters.
  for (const hit of hits) {
    const excerpt = punctuation(hit.excerpt.trim());
    if (!excerpt) continue;
    for (let start = normalized.indexOf(excerpt); start >= 0; start = normalized.indexOf(excerpt, start + excerpt.length))
      span(start, start + excerpt.length);
  }
  // A precise provider marker also works after a bare quotation with no typographic delimiters.
  for (const hint of hints) {
    const excerpts = hits.filter(hit => hit.messageId === hint.id).map(hit => punctuation(hit.excerpt));
    if (!excerpts.length) continue;
    const preceding = text.slice(0, hint.at).trimEnd(), end = preceding.length;
    if (/[”’」』"'*_\x60]$/u.test(preceding)) continue;
    for (let start = Math.max(0, end - 400); start <= end - 4; start++) {
      const suffix = normalized.slice(start, end);
      if (!/[\p{L}\p{N}]/u.test(suffix) || !excerpts.some(excerpt => excerpt.includes(suffix))) continue;
      span(start, end);
      break;
    }
  }
  // Keep delimiters out of the claim. Separate patterns also find quotes inside quotes.
  for (const pattern of [/“([^”\n]{1,400})”/gu, /‘([^’\n]{1,400})’/gu, /「([^」\n]{1,400})」/gu, /『([^』\n]{1,400})』/gu,
    /"([^"\n]{1,400})"/gu, singleQuoted, /(?:^|\n)\s*>\s*([^\n]+)/gu]) {
    for (const match of text.matchAll(pattern)) {
      const quote = match[1]!.trim(), start = match.index + match[0].indexOf(quote);
      span(start, start + quote.length);
    }
  }
  let until = -1;
  for (const { start, end } of [...spans.values()].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (start < until) continue;
    const claim = text.slice(start, end), needle = normalized.slice(start, end);
    const hint = hints.find(h => h.at >= end && h.at <= end + 12
      && /^[\s”’"'」』*_。.!！?？)]*$/u.test(text.slice(end, h.at)));
    // Old providers sometimes put free-form commentary inside the marker. It grants no authority.
    const id = hint && (hits.some(hit => hit.messageId === hint.id) || /^(?:input|assistant):/u.test(hint.id)) ? hint.id : undefined;
    if (!id && claim.length < 4) continue;
    const matches = new Map<string, { source: WorkspaceMessageSource; label: string }>();
    for (const hit of hits) {
      if (id && hit.messageId !== id) continue;
      const at = punctuation(hit.excerpt).indexOf(needle);
      if (at < 0) continue;
      const { reference, activityId, messageId, role } = hit;
      const source = { kind: 'workspace-message' as const, reference, activityId, messageId, role,
        offset: hit.offset + at, quote: hit.excerpt.slice(at, at + claim.length) };
      matches.set(JSON.stringify([reference.sourceId, reference.objectId, messageId]), {
        source, label: hit.title + (role === 'user' ? ' · 你的发言' : ' · Agent 回复'),
      });
    }
    if (matches.size !== 1) continue;
    const { source, label } = [...matches.values()][0]!;
    const digest = canonicalDigest(source);
    if (claim !== source.quote) citedText = citedText.slice(0, start) + source.quote + citedText.slice(end);
    citations.push({ turnId: answer.turnId, stepId: answer.stepId!, ...(answer.attemptId ? { attemptId: answer.attemptId } : {}),
      ...(answer.inputId ? { inputId: answer.inputId } : {}),
      citation: { citationId: operationId('workspace-message:' + answer.messageId + ':' + start + ':' + digest),
        claim: source.quote, label, source, range: { answerOffset: start }, version: null, digest } });
    until = end;
  }
  return { text: citedText, citations };
}
