import { WeChatClient, type DownloadedMedia, type MessageItem, type WeixinMessage } from 'wechat-ilink-client';
import type { ChannelAdapter, ChannelAdapterContext, WechatCredentials } from './types.js';

/**
 * The WeChat side speaks Tencent's iLink bot protocol. `wechat-ilink-client` is a
 * dependency-free implementation of the same wire format as Tencent/openclaw-weixin:
 * QR login, long-poll `getUpdates`, `sendMessage` with `context_token`.
 */
export async function startWechatAdapter(credentials: WechatCredentials,
  context: ChannelAdapterContext): Promise<ChannelAdapter> {
  let peerId = credentials.peerId;
  let contextToken = credentials.contextToken;
  const seen = new Set<string>();
  const client = new WeChatClient({ token: credentials.botToken, baseUrl: credentials.baseUrl,
    accountId: credentials.accountId, channelVersion: '3.0.1/xunjie-1.0.0' });

  const acceptSignals = async (message: { message_id?: number; from_user_id?: string;
    message_state?: number; context_token?: string }, externalId: string) => {
    // `message_type 2` is the bot's own reply; only finished user messages count.
    if (peerId && message.from_user_id !== peerId) return false;
    if (seen.has(externalId)) return false;
    seen.add(externalId);
    if (seen.size > 500) seen.delete(seen.values().next().value!);
    if (!peerId && message.from_user_id) {
      peerId = message.from_user_id;
      await context.save({ peerId });
    }
    if (message.context_token && message.context_token !== contextToken) {
      contextToken = message.context_token;
      await context.save({ contextToken });
    }
    return true;
  };

  const handle = async (message: WeixinMessage) => {
    if (message.message_type === 2) return;
    if (message.message_state !== undefined && message.message_state !== 2) return;
    if (!message.from_user_id) return;
    const externalId = message.message_id ? `wechat:${message.message_id}` : `wechat:${message.seq ?? ''}:${message.create_time_ms ?? ''}`;
    if (!(await acceptSignals(message, externalId))) return;
    const items = message.item_list ?? [];
    const text = WeChatClient.extractText(message)?.trim() || null;
    const imageItem = items.find(item => item.image_item);
    let image: { name: string; mediaType: string; bytes: Uint8Array } | null = null;
    if (imageItem) image = await readImage(imageItem);
    if (!text && !image) return;
    await context.onMessage({ peerId: peerId || message.from_user_id, peerName: null, text,
      image, externalMessageId: externalId, contextToken, at: new Date().toISOString() });
  };

  const readImage = async (item: MessageItem) => {
    const media = await client.downloadMedia(item).catch(error => {
      context.log('微信图片下载失败', error); return null;
    }) as DownloadedMedia | null;
    if (!media?.data?.length) return null;
    const extension = media.data[0] === 0x89 ? 'png' : 'jpg';
    return { name: `微信图片.${extension}`, mediaType: extension === 'png' ? 'image/png' : 'image/jpeg',
      bytes: new Uint8Array(media.data) };
  };

  client.on('message', message => { void handle(message).catch(error => context.log('微信入站处理失败', error)); });
  client.on('error', error => context.log('微信长轮询失败', error));
  client.on('sessionExpired', () => {
    void context.onExpired('微信登录已失效，请在手机上重新扫码。');
  });
  void client.start({ loadSyncBuf: () => credentials.syncBuf ?? undefined,
    saveSyncBuf: async buf => { await context.save({ syncBuf: buf }); } })
    .catch(error => { if (!(error instanceof Error && error.name === 'AbortError')) context.log('微信长轮询停止', error); });

  return {
    async send(text: string) {
      if (!peerId) throw new Error('微信还没有收到过这位同学的消息，无法主动发送。');
      await client.sendText(peerId, text, contextToken ?? undefined);
    },
    async stop() { client.stop(); },
  };
}
