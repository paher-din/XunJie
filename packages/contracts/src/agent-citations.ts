import { z } from 'zod';

/** A source the model actually cited in this Turn. Owner details stay in the fixed source ref. */
export const agentCitationSchema = z.object({
  citationId: z.uuid(),
  claim: z.string().min(1).max(1000),
  label: z.string().min(1).max(300),
  materialId: z.string().min(1).max(200).optional(),
  source: z.record(z.string(), z.json()),
  range: z.record(z.string(), z.json()).nullable(),
  version: z.string().max(300).nullable(),
  digest: z.string().min(1).max(300),
}).strict();
export type AgentCitation = z.infer<typeof agentCitationSchema>;

/** Keep provider annotations out of displayed, copied and streamed assistant prose. Positions use UTF-16. */
export function parseCitationText(raw: string, streaming = false) {
  const hints: { at: number; id: string }[] = [];
  let text = '', start = 0;
  for (const marker of raw.matchAll(/\[\s*citation\s*[:：]([^\]\n]*)(?:\]|(?=\n|$))|<\/?cite_source\b[^>]*(?:>|$)/giu)) {
    text += raw.slice(start, marker.index);
    if (marker[1] && marker[0].endsWith(']')) hints.push({ at: text.length, id: marker[1].trim() });
    start = marker.index + marker[0].length;
  }
  text += raw.slice(start);
  if (streaming) {
    const tail = text.match(/(?:\[\s*[a-z]*|<\/?[a-z_]*)\s*$/iu)?.[0];
    if (tail && ['[citation:', '<cite_source', '</cite_source'].some(prefix =>
      prefix.startsWith(tail.toLowerCase().replace(/\s/g, '')))) text = text.slice(0, -tail.length);
  }
  return { text, hints };
}
