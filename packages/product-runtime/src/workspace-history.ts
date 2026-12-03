import type { createWorkspaceHistoryIndex } from '@xunjie/learning-space/learning-data';
import type { AgentConversation } from '@xunjie/contracts/agent-service';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import type { LearningReference, WorkspaceHistoryMatches, WorkspaceHistorySearch } from '@xunjie/contracts/student-learning';
import { canonicalDigest } from '@xunjie/storage/identity';
import { StorageError } from '@xunjie/storage';
import type { WorkspaceHistoryModel } from './workspace-history-model.js';

export interface HistoryWorkspace {
  scope: string; sessionId: string; identity: SpaceIdentity; sourceId: string;
}
export interface HistorySnapshot {
  conversation: AgentConversation; reference: LearningReference; activityId: string; title: string;
  helpPolicy?: WorkspaceHistoryMatches['items'][number]['helpPolicy'];
}
interface HistoryHost {
  model(): Promise<WorkspaceHistoryModel | null>;
  catalog(): Promise<{ sessions: HistoryWorkspace[]; partial: boolean }>;
  read(workspace: HistoryWorkspace): Promise<HistorySnapshot | null>;
}

/** Split only visible chat bubbles. Record UTF-16 offsets so an excerpt can be located in the original. */
function passages(conversation: AgentConversation) {
  type Occurrence = { message: AgentConversation['messages'][number]; offset: number };
  const chunks = new Map<string, { text: string; occurrences: Occurrence[] }>();
  for (const message of conversation.messages) {
    if (message.state === 'streaming') continue;
    for (let offset = 0; offset < message.text.length;) {
      let end = Math.min(offset + 400, message.text.length);
      if (end < message.text.length) {
        const boundary = message.text.slice(offset + 200, end).match(/[。！？\n.!?]\s*[^。！？\n.!?]*$/u);
        if (boundary?.index !== undefined) end = offset + 200 + boundary.index + 1;
        if (/[\uD800-\uDBFF]/.test(message.text[end - 1]!)) end--;
      }
      const text = message.text.slice(offset, end);
      if (text.trim()) {
        const digest = canonicalDigest(text), group = chunks.get(digest);
        if (group) group.occurrences.push({ message, offset });
        else chunks.set(digest, { text, occurrences: [{ message, offset }] });
      }
      offset = end;
    }
  }
  return chunks;
}

export function createWorkspaceHistory(index: ReturnType<typeof createWorkspaceHistoryIndex>, host: HistoryHost) {
  let controller = new AbortController(), worker: Promise<void> | undefined;
  let nextPoll = 0, retrying = false;
  async function build(workspace: HistoryWorkspace, model: WorkspaceHistoryModel, head: number | undefined, signal: AbortSignal) {
    const snapshot = await host.read(workspace);
    if (!snapshot) return 'gone';
    const { conversation } = snapshot;
    const settled = !conversation.turns.some(turn => turn.state === 'active');
    if (conversation.lastSeq === head) return settled;
    const chunks = passages(conversation), known = await index.digests(workspace.scope, model.key);
    const added = new Map<string, number[]>();
    for (const [digest, chunk] of chunks) {
      signal.throwIfAborted();
      if (!known.has(digest)) added.set(digest, await model.embed(chunk.text, signal));
    }
    signal.throwIfAborted();
    if (added.size) {
      const current = await host.read(workspace);
      if (!current) return 'gone';
      if (current.conversation.lastSeq !== conversation.lastSeq) return false;
    }
    await index.replace(workspace.scope, model.key, conversation.lastSeq, [...chunks.keys()], added);
    return settled;
  }
  async function sweep() {
    const signal = controller.signal;
    const model = await host.model();
    const exits = await index.pending(model?.key);
    if (!exits.size) return;
    if (!model) { nextPoll = Math.min(nextPoll, Date.now() + 5000); return; }
    const { sessions, partial } = await host.catalog();
    const heads = await index.heads(sessions.map(session => session.scope), model.key);
    sessions.sort((a, b) => Number(exits.has(b.scope)) - Number(exits.has(a.scope)));
    const pending = new Set<string>(), available = new Set<string>();
    // Keep one durable reason to rediscover older sessions after a disconnected school returns.
    const retryCatalog = partial ? exits.keys().next().value : undefined;
    for (const workspace of sessions) {
      signal.throwIfAborted();
      if (!exits.has(workspace.scope) && heads.has(workspace.scope)) continue;
      try {
        const built = await build(workspace, model, heads.get(workspace.scope), signal);
        if (built === 'gone') continue;
        available.add(workspace.scope);
        if (built) continue;
      } catch { retrying = true; }
      pending.add(workspace.scope);
      if (!exits.has(workspace.scope)) await index.leave(workspace.scope);
    }
    // Compare the ticket so another tab's later exit survives this sweep.
    for (const [scope, ticket] of exits) {
      if (scope !== retryCatalog && !pending.has(scope) && (available.has(scope) || !partial)) {
        await index.finish(scope, ticket, available.has(scope) ? model.key : null);
      }
    }
    if (pending.size || partial) nextPoll = Math.min(nextPoll, Date.now() + (retrying || partial ? 15000 : 1500));
  }
  function poll() {
    if (controller.signal.aborted || worker || Date.now() < nextPoll) return;
    nextPoll = Infinity;
    retrying = false;
    worker = sweep().catch(() => { retrying = true; nextPoll = Math.min(nextPoll, Date.now() + 15000); })
      .finally(() => { worker = undefined; if (nextPoll === 0) poll(); });
  }
  async function leave(scope: string) {
    if (!controller.signal.aborted) {
      await index.leave(scope);
      nextPoll = 0;
      poll();
    }
  }
  async function search(input: WorkspaceHistorySearch, signal: AbortSignal): Promise<WorkspaceHistoryMatches> {
    const model = await host.model();
    if (!model) return { status: 'model-not-configured', items: [] };
    const { sessions, partial } = await host.catalog();
    const allowed = new Map(sessions.map(session => [session.scope, session]));
    const heads = await index.heads([...allowed.keys()], model.key);
    const items: WorkspaceHistoryMatches['items'] = [];
    let incomplete = partial || heads.size < sessions.length;
    if (heads.size < sessions.length) {
      const pending = await index.pending(model.key);
      const due = [...allowed.keys()].some(scope => pending.has(scope));
      if (due && !worker && !retrying) { nextPoll = 0; poll(); }
      if (!due && !worker && heads.size) await leave(heads.keys().next().value!);
      if (!heads.size && due) return { status: retrying ? 'model-unavailable' : 'indexing', items };
    }
    if (!heads.size) {
      return { status: partial ? 'partial' : 'not-indexed', items };
    }
    let vector: number[];
    try { vector = await model.embed(input.query, AbortSignal.any([signal, controller.signal])); }
    catch { return { status: 'model-unavailable', items }; }
    const loaded = new Map<string, { snapshot: HistorySnapshot; chunks: ReturnType<typeof passages> } | null>();
    const batch = 24;
    for (let offset = 0; items.length < input.limit; offset += batch) {
      signal.throwIfAborted();
      const rows = await index.rank([...heads.keys()], model.key, vector, offset, batch);
      for (const row of rows) {
        if (row.score <= 0) break;
        const workspace = allowed.get(row.scope)!;
        if (!loaded.has(row.scope)) {
          let snapshot: HistorySnapshot | null = null;
          try { snapshot = await host.read(workspace); }
          catch (error) {
            if (!(error instanceof StorageError && ['missing', 'forbidden'].includes(error.code))) incomplete = true;
          }
          loaded.set(row.scope, snapshot && { snapshot, chunks: passages(snapshot.conversation) });
          if (snapshot && snapshot.conversation.lastSeq !== heads.get(row.scope)) {
            incomplete = true;
            await leave(workspace.scope);
          }
        }
        const current = loaded.get(row.scope), hit = current?.chunks.get(row.digest);
        if (!current || !hit) continue;
        const { reference, title, activityId, helpPolicy } = current.snapshot;
        for (const { message, offset } of hit.occurrences) {
          items.push({ reference, title, activityId, ...(helpPolicy ? { helpPolicy } : {}), messageId: message.messageId, role: message.role,
            createdAt: message.createdAt, offset, excerpt: hit.text, score: row.score });
          if (items.length === input.limit) break;
        }
        if (items.length === input.limit) break;
      }
      if (rows.length < batch || rows.at(-1)!.score <= 0) break;
    }
    return { status: retrying ? 'partial' : worker ? 'indexing' : incomplete ? 'partial' : 'ready', items };
  }
  return { leave, poll, search,
    async pause() {
      controller.abort();
      await worker;
    },
    resume() { if (controller.signal.aborted) { controller = new AbortController(); nextPoll = 0; } },
  };
}
