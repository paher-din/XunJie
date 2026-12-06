import { createLarkChannel, type LarkChannel, type NormalizedMessage } from '@larksuite/channel';
import type { ChannelAdapter, ChannelAdapterContext, FeishuCredentials } from './types.js';

/**
 * Feishu connects through the official Channel SDK: `registerApp` creates the app and
 * its bot, `createLarkChannel` forwards p2p messages over the WebSocket long connection.
 * The allowlist is the scanner's open_id, so a colleague writing to the bot is ignored.
 */
export async function startFeishuAdapter(credentials: FeishuCredentials,
  context: ChannelAdapterContext): Promise<ChannelAdapter> {
  let chatId = credentials.chatId;
  const seen = new Set<string>();
  const channel: LarkChannel = createLarkChannel({
    appId: credentials.appId, appSecret: credentials.appSecret, transport: 'websocket',
    policy: { dmMode: 'allowlist', dmAllowlist: [credentials.openId] },
    source: 'xunjie',
  });

  channel.on('message', message => {
    void handle(message).catch(error => context.log('飞书入站处理失败', error));
  });

  const handle = async (message: NormalizedMessage) => {
    if (message.chatType !== 'p2p' || message.senderId !== credentials.openId) return;
    if (seen.has(message.messageId)) return;
    seen.add(message.messageId);
    if (seen.size > 500) seen.delete(seen.values().next().value!);
    if (message.chatId !== chatId) { chatId = message.chatId; await context.save({ chatId }); }
    const imageResource = message.resources.find(resource => resource.type === 'image');
    let image: { name: string; mediaType: string; bytes: Uint8Array } | null = null;
    if (imageResource) {
      const downloaded = await channel.downloadResourceWithMeta(message.messageId, imageResource.fileKey, 'image')
        .catch(error => { context.log('飞书图片下载失败', error); return null; });
      if (downloaded?.buffer.length) {
        const mediaType = downloaded.contentType?.startsWith('image/') ? downloaded.contentType : 'image/jpeg';
        image = { name: imageResource.fileName || `飞书图片.${mediaType === 'image/png' ? 'png' : 'jpg'}`,
          mediaType, bytes: new Uint8Array(downloaded.buffer) };
      }
    }
    const text = message.content.trim() || null;
    if (!text && !image) return;
    await context.onMessage({ peerId: credentials.openId, peerName: message.senderName ?? null, text, image,
      externalMessageId: `feishu:${message.messageId}`, contextToken: null, at: new Date().toISOString() });
  };

  // A freshly registered app can take a moment to accept its first connection.
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try { await channel.connect(); lastError = undefined; break; }
    catch (error) { lastError = error; await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1))); }
  }
  if (lastError) throw lastError;

  return {
    async send(text: string) {
      if (!chatId) throw new Error('飞书还没有收到过这位同学的消息，无法主动发送。');
      await channel.send(chatId, { text });
    },
    async stop() { await channel.disconnect(); },
  };
}
