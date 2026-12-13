import type { OwnedStorage } from '@xunjie/storage';
import { z } from 'zod';

const savedDraft = z.object({ componentId: z.uuid(), draftId: z.uuid(), updatedAt: z.iso.datetime() });

// Resolve immutable receipts, including those written before the replay fix.
// Compare only the authorized entries in replay order. Never infer identity from
// a component title, and keep the opening proof separate from the built preview.
export async function supersededComponentFrames(storage: OwnedStorage, sessionId: string,
  entries: readonly { id: string; toolName?: string }[]) {
  const ids = entries.filter(e => (e.toolName === 'design_course_component' || e.toolName === 'build_course_component')
    && z.uuid().safeParse(e.id).success).map(e => e.id);
  if (ids.length < 2) return new Set<string>();
  const { rows } = await storage.read(`
    WITH frames AS (
      SELECT c.tool_call_id, t.turn_id, c.name, h.position,
        CASE WHEN c.name='design_course_component' THEN c.result#>>'{data,planId}'
          ELSE COALESCE(c.result#>>'{data,libraryDraft,draftId}',c.result#>>'{data,designId}') END AS series
      FROM unnest($2::uuid[]) WITH ORDINALITY h(id,position)
      JOIN agent_tool_calls c ON c.tool_call_id=h.id
      JOIN agent_steps s USING(step_id) JOIN agent_turns t USING(turn_id)
      WHERE t.session_id=$1 AND c.name IN ('design_course_component','build_course_component')
        AND c.state='closed' AND c.result->>'kind'='completed' AND c.result->>'outcome'='success'
        AND jsonb_array_length(c.result->'images')>0
    )
    SELECT tool_call_id FROM (
      SELECT tool_call_id, row_number() OVER (PARTITION BY turn_id,name,series ORDER BY position DESC) AS revision
      FROM frames WHERE series IS NOT NULL
    ) ranked WHERE revision>1`, [sessionId, ids]);
  return new Set(rows.map(row => String(row.tool_call_id)));
}

export async function latestComponentDetail(storage: OwnedStorage, sessionId: string, turnId: string, planId: string,
  originId: string | null, baseId: string | null) {
  const { rows } = await storage.read(`
    SELECT c.tool_call_id FROM agent_tool_calls c
    JOIN agent_steps s USING(step_id) JOIN agent_turns t USING(turn_id)
    WHERE t.session_id=$1 AND t.turn_id=$2 AND c.name='design_course_component'
      AND c.state='closed' AND c.result->>'kind'='completed' AND c.result->>'outcome'='success'
      AND c.result#>>'{data,view,stage}'='detail' AND c.result#>>'{data,planId}'=$3
      AND c.result#>>'{data,originId}' IS NOT DISTINCT FROM $4::text
      AND c.result#>>'{data,baseId}' IS NOT DISTINCT FROM $5::text
    ORDER BY s.step_no DESC, c.call_index DESC LIMIT 1`, [sessionId, turnId, planId, originId, baseId]);
  return rows[0] ? String(rows[0].tool_call_id) : undefined;
}

// A workflow is reconstructed at each model step. Get the latest repairable
// source and the last successful library write independently: a failed review
// can sit between them. Never match a different request by component title.
export async function latestComponentBuild(storage: OwnedStorage, sessionId: string, turnId: string, designId: string, resumeOriginId?: string) {
  const { rows } = await storage.read(`
    WITH builds AS (
      SELECT c.tool_call_id, t.created_at, s.step_no, c.call_index, c.result#>'{data,libraryDraft}' AS saved
      FROM agent_tool_calls c JOIN agent_steps s USING(step_id) JOIN agent_turns t USING(turn_id)
      JOIN agent_tool_calls d ON d.tool_call_id::text=c.result#>>'{data,designId}'
      JOIN agent_tool_calls selected ON selected.tool_call_id=$3
      WHERE t.session_id=$1 AND (t.turn_id=$2 OR ($4::text IS NOT NULL
        AND d.result#>>'{data,originId}'=$4 AND selected.result#>>'{data,originId}'=$4))
        AND c.name='build_course_component'
        AND c.state='closed' AND c.result->>'kind'='completed'
        AND ((c.result->>'outcome'='success' AND c.result#>'{data,browserReview}' IS NOT NULL)
          OR (c.result->>'outcome'='error' AND c.result#>>'{data,componentDraft}'='true'))
        AND (d.tool_call_id=selected.tool_call_id OR
          (d.result#>>'{data,planId}'=selected.result#>>'{data,planId}' AND
           d.result#>>'{data,baseId}' IS NOT DISTINCT FROM selected.result#>>'{data,baseId}'))
    )
    SELECT tool_call_id,
      (SELECT saved FROM builds WHERE saved IS NOT NULL ORDER BY created_at DESC, step_no DESC, call_index DESC LIMIT 1) AS saved,
      (SELECT tool_call_id FROM builds WHERE saved IS NOT NULL ORDER BY created_at DESC, step_no DESC, call_index DESC LIMIT 1) AS source
    FROM builds ORDER BY created_at DESC, step_no DESC, call_index DESC LIMIT 1`, [sessionId, turnId, designId, resumeOriginId ?? null]);
  const current = rows[0];
  if (!current) return undefined;
  const previous = savedDraft.safeParse(current.saved);
  return { id: String(current.tool_call_id),
    ...(previous.success ? { saved: { ...previous.data, sourceToolCallId: String(current.source) } } : {}) };
}
