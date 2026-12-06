import type { AssistantChannelKind } from '@xunjie/contracts/assistant-channels';

export interface ChannelImage {
  name: string;
  mediaType: string;
  bytes: Uint8Array;
}

/** One message the phone sent. Text and one image is everything v1 accepts. */
export interface ChannelInbound {
  peerId: string;
  peerName: string | null;
  text: string | null;
  image: ChannelImage | null;
  externalMessageId: string;
  contextToken: string | null;
  at: string;
}

export interface ChannelAdapter {
  send(text: string): Promise<void>;
  stop(): Promise<void>;
}

export interface ChannelAdapterContext {
  onMessage(message: ChannelInbound): Promise<void>;
  /** Persist a token or cursor the adapter learned from traffic. */
  save(patch: Record<string, string | null>): Promise<void>;
  /** The platform ended the session; the binding stays and asks for a rescan. */
  onExpired(reason: string): Promise<void>;
  log(message: string, error?: unknown): void;
}

/** The stable facts an adapter needs; tests use this seam instead of opening a live channel. */
export interface ChannelAdapterBinding {
  bindingId: string;
  kind: AssistantChannelKind;
  credentials: ChannelCredentials;
}

export type ChannelCredentials = Record<string, string | number | boolean | null> & { kind: AssistantChannelKind };

export interface WechatCredentials extends ChannelCredentials {
  kind: 'wechat';
  botToken: string;
  accountId: string;
  baseUrl: string;
  peerId: string;
  contextToken: string | null;
  syncBuf: string | null;
}

export interface FeishuCredentials extends ChannelCredentials {
  kind: 'feishu';
  appId: string;
  appSecret: string;
  openId: string;
  chatId: string | null;
}

/** A reply held locally because its channel could not take it yet. */
export interface ChannelOutboxEntry {
  outboxId: string;
  bindingId: string;
  sessionId: string;
  body: string;
  /** Set when this body is the final reply of one scheduled-task run. */
  runId: string | null;
}
