import { createHash } from 'node:crypto';
import { applyAgentConversationDelta, conversationPageSize, type AgentConversation } from '@xunjie/contracts/agent-service';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { StorageError } from '@xunjie/storage';

function byTurn<T extends { turnId: string }>(records: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const record of records) {
    const group = groups.get(record.turnId);
    if (group) group.push(record);
    else groups.set(record.turnId, [record]);
  }
  return (turns: Set<string>) => [...turns].flatMap(id => groups.get(id) ?? []);
}

function indexHistory(value: AgentConversation) {
  const removed = new Set(value.inputs.filter(input => input.state === 'removed').map(input => input.inputId));
  const messages = value.messages.filter(m => m.role !== 'user' || !m.inputId || !removed.has(m.inputId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.messageId.localeCompare(b.messageId));
  if (messages.length <= conversationPageSize) return;
  const roles = messages.map(m => m.role === 'user' ? 'u' : 'a').join('');
  const represented = new Set(messages.map(m => m.turnId));
  // Pending controls and standalone traces have to remain usable even without a message in the tail.
  const standalone = new Set([...value.turns, ...value.tools, ...value.questions, ...value.workspaces, ...value.thinking ?? []]
    .filter(item => !represented.has(item.turnId)).map(item => item.turnId));
  for (const turn of value.turns) if (turn.state === 'active') standalone.add(turn.turnId);
  for (const question of value.questions) if (question.state === 'pending') standalone.add(question.turnId);
  for (const input of value.inputs) if (input.canEdit || input.state === 'pending' || input.state === 'deferred') standalone.add(input.turnId);
  const turns = byTurn(value.turns), inputs = byTurn(value.inputs), questions = byTurn(value.questions);
  const tools = byTurn(value.tools), workspaces = byTurn(value.workspaces);
  const thinking = byTurn(value.thinking ?? []), citations = byTurn(value.citations ?? []);
  function slice(start: number, recent = false) {
    const rows = messages.slice(start, start + conversationPageSize);
    const ids = new Set(rows.map(m => m.turnId));
    if (recent) for (const id of standalone) ids.add(id);
    const inputIds = new Set(rows.map(m => m.inputId));
    return { messages: rows, turns: turns(ids), questions: questions(ids), tools: tools(ids),
      inputs: inputs(ids).filter(input => inputIds.has(input.inputId) || recent && (input.canEdit
        || input.state === 'pending' || input.state === 'deferred' || input.state === 'removed')),
      workspaces: workspaces(ids), thinking: thinking(ids), citations: citations(ids) };
  }
  const tags: string[] = [];
  for (let start = 0; start < messages.length; start += conversationPageSize) {
    const digest = createHash('sha256').update(JSON.stringify(slice(start))).digest();
    tags.push(digest.subarray(0, 16).toString('base64url'));
  }
  const base = { sessionId: value.sessionId, lastSeq: value.lastSeq, reset: true };
  return { value, head: () => ({ roles, tags, conversation: { ...base,
    ...slice(messages.length - conversationPageSize, true), contextUsage: value.contextUsage } }),
    page(page: number, tag: string | null) {
      if (tags[page] !== tag || !tag) throw new StorageError('conflict');
      return { page, tag, conversation: { ...base, ...slice(page * conversationPageSize) } };
    } };
}

/** One short-lived projection per desktop host. Every hit still checks the authorized owner's event stream. */
export function createPersonalHistoryPages() {
  let cached: { scope: string; history: NonNullable<ReturnType<typeof indexHistory>> } | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  return async (identity: SpaceIdentity, sessionId: string, query: URLSearchParams,
    read: (after: number) => Promise<AgentConversation>, changed: (after: number) => Promise<boolean>) => {
    const mode = query.get('history');
    const page = Number(query.get('page'));
    if (mode !== 'recent' && (mode !== 'page' || !query.has('page') || !Number.isSafeInteger(page) || page < 0))
      throw new StorageError('invalid');
    const scope = JSON.stringify([identity.environmentId, identity.spaceId, identity.principalId, sessionId]);
    let history = cached?.scope === scope ? cached.history : undefined;
    if (!history || await changed(history.value.lastSeq)) {
      const previous = history?.value;
      const next = await read(previous?.lastSeq ?? 0);
      const value = previous ? applyAgentConversationDelta(previous, next) : next;
      history = indexHistory(value);
      if (!history) {
        if (cached?.scope === scope) cached = undefined;
        if (mode === 'page') throw new StorageError('conflict');
        return { ...value, reset: true };
      }
      cached = { scope, history };
      clearTimeout(expiry);
      expiry = setTimeout(() => { cached = undefined; }, 30_000);
      expiry.unref();
    }
    if (mode === 'page') return history.page(page, query.get('tag'));
    if (query.get('known') === String(history.value.lastSeq))
      return { unchanged: true, sessionId, lastSeq: history.value.lastSeq };
    return history.head();
  };
}
