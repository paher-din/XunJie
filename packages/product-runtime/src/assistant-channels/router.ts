import { randomUUID } from 'node:crypto';
import { registerApp } from '@larksuite/channel';
import { StorageError } from '@xunjie/storage';
import { assistantChannelBindingSchema, type AssistantChannelBinding, type AssistantChannelHome,
  type AssistantChannelKind, type AssistantChannelLogin } from '@xunjie/contracts/assistant-channels';
import type { AgentSessionPort } from '@xunjie/contracts/agent-service';
import type { AgentSession, CreateAgentSession, UpdateAgentSession } from '@xunjie/contracts/agent-sessions';
import { sameAgentSubject } from '@xunjie/contracts/agent-service';
import { modelMessageImageSchema } from '@xunjie/contracts/model-connections';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';
import { createLearningData } from '@xunjie/learning-space/learning-data';
import { WeChatClient } from 'wechat-ilink-client';
import { channelImageToPng } from './channel-image.js';
import { startFeishuAdapter } from './feishu.js';
import { matchQuestionOption } from './question.js';
import type { ChannelAdapter, ChannelAdapterBinding, ChannelAdapterContext, ChannelCredentials,
  ChannelInbound, ChannelOutboxEntry } from './types.js';
import { startWechatAdapter } from './wechat.js';
import { waitForChannelReply, waitForTurnReply } from './reply.js';

type ChannelsOwner = ReturnType<typeof createLearningData>['assistantChannels'];
type StoredBinding = Awaited<ReturnType<ChannelsOwner['read']>>;

export interface ChannelSessionDirectory {
  list(identity: SpaceIdentity): Promise<AgentSession[]>;
  create(identity: SpaceIdentity, input: CreateAgentSession): Promise<AgentSession>;
  read(identity: SpaceIdentity, sessionId: string): Promise<AgentSession>;
  update(identity: SpaceIdentity, input: UpdateAgentSession): Promise<AgentSession>;
}

interface LoginRecord {
  view: AssistantChannelLogin;
  identity: SpaceIdentity;
  rebind: 'continue' | 'archive' | 'delete' | null;
  controller: AbortController;
  expires: NodeJS.Timeout;
}

const TITLES: Record<AssistantChannelKind, string> = { wechat: '微信', feishu: '飞书' };

/** A channel subject is derived from who is logged in. It is not a stored column. */
export interface ChannelSubject {
  identity: SpaceIdentity;
  scenario: 'student-assistant' | 'teacher-home-assistant';
}

/** Who may run a channel right now. `unchecked` means the permission read failed, so leave those adapters alone. */
export interface ChannelRoster {
  active: readonly ChannelSubject[];
  unchecked: readonly SpaceIdentity[];
}

const identityKey = (identity: SpaceIdentity) =>
  [identity.environmentId, identity.spaceId, identity.principalId, identity.kind].join('.');

function publicBinding(binding: NonNullable<StoredBinding>): AssistantChannelBinding {
  const { credentials: _credentials, accountKey: _accountKey, ...rest } = binding;
  return assistantChannelBindingSchema.parse(rest);
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * The channel router is the only place a phone message becomes an Agent input.
 * A bound conversation is that identity's home session, `student-assistant` or
 * `teacher-home-assistant`, so the web page, the history and the inputs stay one story.
 */
export function createChannelRouter(options: {
  channels: ChannelsOwner;
  sessions: ChannelSessionDirectory;
  agent(identity: SpaceIdentity, sessionId: string): Promise<AgentSessionPort>;
  images: { upload(identity: SpaceIdentity, body: unknown): Promise<unknown> };
  subjects(): Promise<ChannelRoster>;
  authorize(identity: SpaceIdentity): Promise<void>;
  log(message: string, error?: unknown): void;
  /** Test seam: production opens the real WeChat or Feishu adapter. */
  createAdapter?(binding: ChannelAdapterBinding, context: ChannelAdapterContext): Promise<ChannelAdapter>;
}) {
  const adapters = new Map<string, ChannelAdapter>();
  const adapterOwner = new Map<string, SpaceIdentity>();
  const logins = new Map<string, LoginRecord>();
  const announcedQuestions = new Set<string>();
  const flushing = new Map<string, Promise<void>>();
  let syncing: Promise<void> = Promise.resolve();

  async function subjectFor(identity: SpaceIdentity): Promise<ChannelSubject> {
    const match = (await options.subjects()).active.find(subject => sameAgentSubject(subject.identity, identity));
    if (!match) throw new StorageError('forbidden');
    return match;
  }

  async function loadBinding(bindingId: string): Promise<NonNullable<StoredBinding> | null> {
    const known = adapterOwner.get(bindingId);
    if (known) {
      const stored = await options.channels.readById(known, bindingId);
      if (stored) return stored;
    }
    for (const subject of (await options.subjects()).active) {
      const stored = await options.channels.readById(subject.identity, bindingId);
      if (stored) return stored;
    }
    return null;
  }

  async function permit(identity: SpaceIdentity): Promise<boolean> {
    try {
      await options.authorize(identity);
      return true;
    } catch (error) {
      options.log('通道身份已失效', error);
      if (error instanceof StorageError && error.code === 'forbidden') await stopIdentity(identity);
      return false;
    }
  }

  async function home(identity: SpaceIdentity): Promise<AssistantChannelHome> {
    await sync();
    await options.authorize(identity);
    return { status: { available: true, reason: null }, bindings: await options.channels.list(identity) };
  }

  /** Bring running adapters in line with the current subjects. Safe to call again. */
  function sync(): Promise<void> {
    const run = syncing.then(reconcile);
    syncing = run.catch(() => {});
    return run;
  }

  async function reconcile(): Promise<void> {
    const roster = await options.subjects();
    const wanted = new Set(roster.active.map(subject => identityKey(subject.identity)));
    const held = new Set(roster.unchecked.map(identity => identityKey(identity)));
    for (const [bindingId, owner] of [...adapterOwner.entries()]) {
      const key = identityKey(owner);
      if (!wanted.has(key) && !held.has(key)) await stopAdapter(bindingId);
    }
    for (const subject of roster.active) {
      const bindings = await options.channels.list(subject.identity);
      for (const binding of bindings) {
        if (binding.state !== 'connected') {
          if (adapters.has(binding.bindingId)) await stopAdapter(binding.bindingId);
          continue;
        }
        if (adapters.has(binding.bindingId)) continue;
        const stored = await options.channels.readById(subject.identity, binding.bindingId);
        if (stored) await startAdapter(stored).catch(error => options.log('通道恢复连接失败', error));
      }
    }
  }

  async function stopIdentity(identity: SpaceIdentity): Promise<void> {
    const key = identityKey(identity);
    const ids = [...adapterOwner.entries()].filter(([, owner]) => identityKey(owner) === key).map(([id]) => id);
    await Promise.all(ids.map(id => stopAdapter(id)));
  }

  function credentialsOf(binding: NonNullable<StoredBinding>) {
    return binding.credentials as Record<string, unknown> & { kind: AssistantChannelKind };
  }

  async function startAdapter(binding: NonNullable<StoredBinding>): Promise<void> {
    await adapters.get(binding.bindingId)?.stop().catch(() => {});
    adapters.delete(binding.bindingId);
    const credentials = credentialsOf(binding);
    const identity = binding.identity;
    const context = {
      onMessage: (message: ChannelInbound) => receive(binding.bindingId, message),
      async save(patch: Record<string, string | null>) {
        const latest = await options.channels.readById(identity, binding.bindingId);
        if (!latest) return;
        await options.channels.update(identity, binding.bindingId, {
          credentials: { ...latest.credentials, ...patch } });
      },
      async onExpired(reason: string) {
        await options.channels.update(identity, binding.bindingId, { notice: reason }).catch(error =>
          options.log('通道失效状态保存失败', error));
      },
      log: options.log,
    };
    const adapter = options.createAdapter
      ? await options.createAdapter({ bindingId: binding.bindingId, kind: binding.kind,
        credentials: credentials as ChannelCredentials }, context)
      : credentials.kind === 'wechat'
        ? await startWechatAdapter(credentials as Parameters<typeof startWechatAdapter>[0], context)
        : await startFeishuAdapter(credentials as Parameters<typeof startFeishuAdapter>[0], context);
    adapterOwner.set(binding.bindingId, binding.identity);
    adapters.set(binding.bindingId, adapter);
    void flushOutbox(binding.bindingId).catch(error => options.log('待补发消息补发失败', error));
  }

  async function stopAdapter(bindingId: string) {
    const adapter = adapters.get(bindingId);
    adapters.delete(bindingId);
    adapterOwner.delete(bindingId);
    await adapter?.stop().catch(error => options.log('通道停止失败', error));
  }

  async function createChannelSession(identity: SpaceIdentity, kind: AssistantChannelKind): Promise<AgentSession> {
    const { scenario } = await subjectFor(identity);
    return options.sessions.create(identity, { requestId: randomUUID(), sessionId: randomUUID(),
      scenario, title: TITLES[kind] });
  }

  /** A different account may only take over after the previous conversation is put away. */
  /** The external account, not the bot/app registration that a fresh scan can replace. */
  function accountKeyOf(binding: NonNullable<StoredBinding>): string {
    const stable = binding.kind === 'wechat' ? binding.credentials.peerId : binding.credentials.openId;
    return typeof stable === 'string' && stable.trim() ? stable.trim() : binding.accountKey;
  }

  async function attachSession(identity: SpaceIdentity, kind: AssistantChannelKind, previous: NonNullable<StoredBinding> | null,
    accountKey: string, rebind: 'continue' | 'archive' | 'delete' | null): Promise<AgentSession> {
    if (!previous) return createChannelSession(identity, kind);
    const existing = await options.sessions.read(identity, previous.sessionId).catch(() => null);
    if (!existing || existing.deleted) return createChannelSession(identity, kind);
    const replacement = async (): Promise<AgentSession | null> => {
      // The session directory immediately gives a connected channel a fresh empty conversation when
      // its current one is archived or deleted, so reuse that row instead of creating a second orphan.
      const binding = await options.channels.read(identity, kind);
      if (!binding || binding.sessionId === previous.sessionId) return null;
      const session = await options.sessions.read(identity, binding.sessionId).catch(() => null);
      return session && !session.deleted && !session.archived ? session : null;
    };
    if (rebind === 'delete') {
      await options.sessions.update(identity, { requestId: randomUUID(), sessionId: existing.sessionId, deleted: true });
      return await replacement() ?? createChannelSession(identity, kind);
    }
    if (accountKeyOf(previous) !== accountKey) {
      if (existing.archived) return createChannelSession(identity, kind);
      if (rebind !== 'archive') throw new Error(kind === 'wechat'
        ? '这个微信号和原来绑定的不是同一个账号。请重新选择「归档原来的对话」或「删除原来的对话」再扫码。'
        : '这个飞书账号和原来绑定的不是同一个账号。请重新选择「归档原来的对话」或「删除原来的对话」再扫码。');
      await options.sessions.update(identity, { requestId: randomUUID(), sessionId: existing.sessionId, archived: true });
      return await replacement() ?? createChannelSession(identity, kind);
    }
    if (rebind !== 'archive') {
      if (existing.archived) {
        return options.sessions.update(identity, { requestId: randomUUID(), sessionId: existing.sessionId, archived: false });
      }
      return existing;
    }
    await options.sessions.update(identity, { requestId: randomUUID(), sessionId: existing.sessionId, archived: true });
    return await replacement() ?? createChannelSession(identity, kind);
  }

  async function attach(identity: SpaceIdentity, input: {
    kind: AssistantChannelKind; accountKey: string; accountName: string; credentials: ChannelCredentials;
    rebind: 'continue' | 'archive' | 'delete' | null;
  }): Promise<AssistantChannelBinding> {
    const previous = await options.channels.read(identity, input.kind);
    const accountChanged = previous ? accountKeyOf(previous) !== input.accountKey : false;
    options.log(`通道换绑准备 kind=${input.kind} rebind=${input.rebind ?? 'null'} accountChanged=${accountChanged}`);
    try {
      const session = await attachSession(identity, input.kind, previous, input.accountKey, input.rebind);
      const stored = await options.channels.attach(identity, {
        bindingId: previous?.bindingId ?? randomUUID(), kind: input.kind, accountKey: input.accountKey,
        accountName: input.accountName, sessionId: session.sessionId, credentials: input.credentials });
      if (accountChanged) await options.channels.failOutbox(identity, stored.bindingId,
        '绑定账号已更换，原待补发回复作废。').catch(error => options.log('换号清理待补发失败', error));
      await startAdapter(stored).catch(error => options.log('通道连接失败', error));
      return publicBinding(stored);
    } catch (error) {
      options.log(`通道换绑失败 kind=${input.kind} rebind=${input.rebind ?? 'null'} accountChanged=${accountChanged}`,
        error instanceof Error ? error.stack ?? error.message : error);
      throw error;
    }
  }

  function bindLogin(record: LoginRecord, binding: AssistantChannelBinding) {
    record.view = { ...record.view, state: 'confirmed', qrContent: null, binding, message: null };
  }

  function failLogin(record: LoginRecord, message: string) {
    record.view = { ...record.view, state: 'failed', qrContent: null, message: message.slice(0, 200) };
  }

  async function startWechatLogin(record: LoginRecord) {
    const client = new WeChatClient();
    const result = await client.login({
      timeoutMs: 8 * 60_000,
      onQRCode: url => { record.view = { ...record.view, qrContent: url }; },
      onStatus: status => {
        if (status === 'scaned')
          record.view = { ...record.view, state: 'scanned' };
      },
      signal: record.controller.signal,
    });
    if (!result.connected || !result.botToken || !result.accountId || !result.baseUrl) {
      failLogin(record, result.message || '微信没有完成绑定，请重新扫码。');
      return;
    }
    const binding = await attach(record.identity, { kind: 'wechat', accountKey: result.userId?.trim() || result.accountId,
      accountName: '微信', rebind: record.rebind, credentials: { kind: 'wechat', botToken: result.botToken,
        accountId: result.accountId, baseUrl: result.baseUrl, peerId: result.userId ?? '',
        contextToken: null, syncBuf: null } });
    bindLogin(record, binding);
  }

  async function startFeishuLogin(record: LoginRecord) {
    const { scenario } = await subjectFor(record.identity);
    const desc = scenario === 'teacher-home-assistant'
      ? '循阶教学助手，扫码后在飞书里直接和它说话。'
      : '循阶学习助手，扫码后在飞书里直接和它说话。';
    const result = await registerApp({
      signal: record.controller.signal,
      appPreset: { name: '循阶 · {user}', desc },
      addons: { scopes: { tenant: ['im:message', 'im:message:send_as_bot', 'im:resource'] },
        events: { items: { tenant: ['im.message.receive_v1'] } } },
      onQRCodeReady: info => {
        record.view = { ...record.view, qrContent: info.url, expiresAt: new Date(Date.now() + info.expireIn * 1000).toISOString() };
      },
      onStatusChange: info => {
        if (info.status === 'domain_switched') options.log('飞书扫码切换到备用域名');
      },
    });
    const openId = result.user_info?.open_id;
    if (!openId) {
      failLogin(record, '没有读到扫码人的飞书身份，请重新扫码。');
      return;
    }
    const binding = await attach(record.identity, { kind: 'feishu', accountKey: openId,
      accountName: '飞书', rebind: record.rebind,
      credentials: { kind: 'feishu', appId: result.client_id, appSecret: result.client_secret, openId, chatId: null } });
    bindLogin(record, binding);
  }

  async function startLogin(identity: SpaceIdentity, input: { kind: AssistantChannelKind;
    rebind: 'continue' | 'archive' | 'delete' | null }): Promise<AssistantChannelLogin> {
    for (const record of logins.values()) {
      if (sameAgentSubject(record.identity, identity) && record.view.kind === input.kind
        && !['confirmed', 'failed'].includes(record.view.state)) record.controller.abort();
    }
    const loginId = randomUUID();
    const expiresAt = new Date(Date.now() + 8 * 60_000).toISOString();
    const record: LoginRecord = {
      identity,
      rebind: input.rebind,
      controller: new AbortController(),
      expires: setTimeout(() => {
        record.controller.abort();
        if (!['confirmed', 'failed'].includes(record.view.state))
          record.view = { ...record.view, state: 'expired', qrContent: null, message: '二维码已过期，请重新添加。' };
      }, 8 * 60_000),
      view: { loginId, kind: input.kind, state: 'waiting', qrContent: null, expiresAt, binding: null, message: null },
    };
    logins.set(loginId, record);
    void (input.kind === 'wechat' ? startWechatLogin(record) : startFeishuLogin(record)).catch(error => {
      if (record.controller.signal.aborted) return;
      options.log('扫码绑定失败', error);
      failLogin(record, error instanceof Error ? error.message : '扫码绑定失败，请重试。');
    }).finally(() => {
      setTimeout(() => { if (!['waiting', 'scanned'].includes(record.view.state)) logins.delete(loginId); },
        10 * 60_000).unref?.();
    });
    return record.view;
  }

  function login(identity: SpaceIdentity, loginId: string): AssistantChannelLogin {
    const record = logins.get(loginId);
    if (!record || !sameAgentSubject(record.identity, identity)) throw new StorageError('missing');
    return record.view;
  }

  function cancelLogin(identity: SpaceIdentity, loginId: string): void {
    const record = logins.get(loginId);
    if (!record || !sameAgentSubject(record.identity, identity)) throw new StorageError('missing');
    record.controller.abort();
    clearTimeout(record.expires);
    logins.delete(loginId);
  }

  async function unbind(identity: SpaceIdentity, kind: AssistantChannelKind): Promise<AssistantChannelBinding> {
    const binding = await options.channels.read(identity, kind);
    if (!binding) throw new StorageError('missing');
    await stopAdapter(binding.bindingId);
    const stored = await options.channels.update(identity, binding.bindingId, { state: 'unbound', notice: null });
    await options.channels.failOutbox(identity, binding.bindingId, '通道已解绑，原待补发回复作废。')
      .catch(error => options.log('解绑清理待补发失败', error));
    return publicBinding(stored);
  }

  /** The bound conversation was archived or deleted; the channel immediately owns a fresh empty one. */
  async function sessionClosed(identity: SpaceIdentity, sessionId: string): Promise<void> {
    const bindings = await options.channels.list(identity);
    for (const binding of bindings) {
      if (binding.state !== 'connected' || binding.sessionId !== sessionId) continue;
      const fresh = await createChannelSession(identity, binding.kind);
      await options.channels.replaceSession(identity, binding.bindingId, fresh.sessionId);
      await options.channels.failOutbox(identity, binding.bindingId, '原会话已归档或删除，待补发回复作废。')
        .catch(error => options.log('换会话清理待补发失败', error));
    }
  }

  async function sessionOf(binding: NonNullable<StoredBinding>): Promise<AgentSession> {
    const existing = await options.sessions.read(binding.identity, binding.sessionId).catch(() => null);
    if (existing && !existing.deleted && !existing.archived) return existing;
    const fresh = await createChannelSession(binding.identity, binding.kind);
    await options.channels.replaceSession(binding.identity, binding.bindingId, fresh.sessionId);
    await options.channels.failOutbox(binding.identity, binding.bindingId, '原会话已归档或删除，待补发回复作废。')
      .catch(error => options.log('换会话清理待补发失败', error));
    return fresh;
  }

  async function receive(bindingId: string, message: ChannelInbound): Promise<void> {
    const binding = await loadBinding(bindingId);
    if (!binding || binding.state !== 'connected') return;
    const identity = binding.identity;
    if (!await permit(identity)) return;
    const session = await sessionOf(binding);
    // A new inbound message is the first moment WeChat has a fresh context token and
    // Feishu has a fresh chat id. Replay older queued replies before this turn answers.
    await flushOutbox(binding.bindingId).catch(error => options.log('入站前补发失败', error));
    const port = await options.agent(identity, session.sessionId);
    const image = message.image ? await uploadImage(identity, session.sessionId, message.image) : null;
    const text = message.text ?? (image ? '请看我发来的图片。' : '');
    if (!text) return;
    if (!image) {
      const conversation = await port.conversation(identity, session.sessionId).catch(() => null);
      const matched = conversation ? matchQuestionOption(conversation.questions, text) : null;
      if (matched) {
        try {
          const answer = await port.answerQuestion(identity, session.sessionId, {
            requestId: randomUUID(), questionId: matched.question.questionId,
            expectedVersion: matched.question.version, answer: { kind: 'choice', optionId: matched.optionId },
          });
          if (answer.status === 'accepted') {
            const reply = await waitForTurnReply(port, identity, session.sessionId, matched.question.turnId);
            if (reply) await deliver(binding, session.sessionId, reply);
            return;
          }
        } catch (error) {
          options.log('通道回答确认题失败，按普通消息继续', error);
        }
      }
    }
    const receipt = await port.submit(identity, {
      requestId: randomUUID(), sessionId: session.sessionId, text,
      context: image ? { messageImages: [image] } : {}, delivery: 'queue',
    });
    const event = await waitForChannelReply(port, identity, session.sessionId, receipt.inputId, announcedQuestions);
    if (!event) return;
    if (event.kind === 'question') announcedQuestions.add(event.question.questionId);
    await deliver(binding, session.sessionId, event.text);
  }

  async function uploadImage(identity: SpaceIdentity, sessionId: string, image: NonNullable<ChannelInbound['image']>) {
    const png = channelImageToPng(image.bytes, image.name);
    const result = await options.images.upload(identity, { requestId: randomUUID(), imageId: randomUUID(),
      mediaType: 'image/png', dataBase64: png.dataBase64, attachmentScope: { kind: 'session', sessionId } });
    const parsed = modelMessageImageSchema.parse({ imageId: (result as { imageId: string }).imageId,
      version: 1, sha256: png.sha256, name: png.name });
    return parsed;
  }

  async function deliver(binding: NonNullable<StoredBinding>, sessionId: string, text: string,
    runId?: string): Promise<'sent' | 'pending' | 'failed'> {
    let adapter = adapters.get(binding.bindingId);
    if (!adapter) {
      await startAdapter(binding).catch(error => options.log('通道发送前连接失败', error));
      adapter = adapters.get(binding.bindingId);
      // startAdapter schedules the same flush; awaiting it keeps older queued replies
      // ahead of the reply that just woke the channel.
      if (adapter) await flushOutbox(binding.bindingId).catch(error => options.log('发送前补发失败', error));
    }
    if (!adapter) return enqueue(binding, sessionId, text, runId);
    try {
      await adapter.send(text);
      if (binding.notice) {
        const pending = await options.channels.pendingOutbox(binding.identity, binding.bindingId).catch(() => []);
        if (!pending.length) await options.channels.update(binding.identity, binding.bindingId, { notice: null }).catch(() => {});
      }
      return 'sent';
    } catch (error) {
      options.log('通道发送失败', error);
      return enqueue(binding, sessionId, text, runId);
    }
  }

  async function enqueue(binding: NonNullable<StoredBinding>, sessionId: string, text: string,
    runId?: string): Promise<'pending'> {
    const outboxId = randomUUID();
    await options.channels.enqueue(binding.identity, { outboxId, bindingId: binding.bindingId, sessionId, body: text, runId });
    await options.channels.update(binding.identity, binding.bindingId, {
      notice: binding.kind === 'wechat'
        ? '微信暂时发不出去，回复已排队；下次在微信里说话会自动补发，若登录已失效请重新扫码。'
        : '飞书暂时发不出去，回复已排队；下次在飞书里说话会自动补发。',
    }).catch(() => {});
    return 'pending';
  }

  /** Serialize flushes per binding so two inbound messages cannot send the same queued reply twice. */
  function flushOutbox(bindingId: string): Promise<void> {
    const active = flushing.get(bindingId);
    if (active) return active;
    const work = flushPending(bindingId);
    const tracked = work.finally(() => {
      if (flushing.get(bindingId) === tracked) flushing.delete(bindingId);
    });
    flushing.set(bindingId, tracked);
    return tracked;
  }

  async function flushPending(bindingId: string): Promise<void> {
    const binding = await loadBinding(bindingId);
    const identity = binding?.identity;
    const adapter = adapters.get(bindingId);
    if (!binding || !identity || binding.state !== 'connected' || !adapter) return;
    let sentAny = false;
    for (let round = 0; round < 10; round++) {
      const pending: ChannelOutboxEntry[] = await options.channels.pendingOutbox(identity, bindingId);
      if (!pending.length) break;
      if (pending.some(entry => entry.sessionId !== binding.sessionId)) {
        await options.channels.failStaleOutbox(identity, bindingId, binding.sessionId,
          '原会话已更换，待补发回复作废。').catch(error => options.log('清理换会话待补发失败', error));
      }
      const current = pending.filter(entry => entry.sessionId === binding.sessionId);
      if (!current.length) {
        if (pending.length < 20) break;
        continue;
      }
      for (const entry of current) {
        try {
          await adapter.send(entry.body);
          await options.channels.markOutboxSent(identity, entry.outboxId);
          sentAny = true;
        } catch (error) {
          options.log('补发失败', error);
          return;
        }
      }
      if (current.length < 20) break;
    }
    if (sentAny) {
      const remaining = await options.channels.pendingOutbox(identity, bindingId);
      if (!remaining.length) await options.channels.update(identity, bindingId, { notice: null }).catch(() => {});
    }
  }

  /** A task run pushes into the conversation it wrote to, when that conversation is a connected channel. */
  async function push(identity: SpaceIdentity, sessionId: string, text: string,
    runId?: string): Promise<'none' | 'sent' | 'pending' | 'failed'> {
    const bindings = await options.channels.list(identity);
    const binding = bindings.find(item => item.state === 'connected' && item.sessionId === sessionId);
    if (!binding) return 'none';
    const stored = await options.channels.readById(identity, binding.bindingId);
    if (!stored) return 'none';
    return deliver(stored, sessionId, text, runId);
  }

  return { home, startLogin, login, cancelLogin, unbind, sessionClosed, push, receive, sync,
    /** Exposed for the scheduler: the adapter currently owns this binding. */
    adapterOf: (bindingId: string) => adapters.get(bindingId) };
}
