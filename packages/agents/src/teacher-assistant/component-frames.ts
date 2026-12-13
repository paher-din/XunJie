import { createHash } from 'node:crypto';
import type { ToolContext } from '@xunjie/agent-runtime';
import type { ModelImageRef } from '@xunjie/contracts/model-connections';
import { operationId } from '@xunjie/storage/identity';
import { imageRoute, type TeachingImageModels } from '../capabilities/documents/tools-images.js';
import type { RenderedFrame } from './component-browser.js';

export async function componentFrameFeedback(frames: RenderedFrame[], ctx: ToolContext, models?: TeachingImageModels) {
  const route = await imageRoute(ctx, models);
  const labels = frames.map(frame => frame.label).join('、');
  if (!route.available || !models) return { images: [], note: labels + '已实屏渲染。当前模型未取得图片，仅可依据布局数据和操作断言审查；交付时注明视觉观感待复核。' };
  const images: ModelImageRef[] = [];
  for (const { label, png } of frames) {
    await ctx.assertActive();
    const key = ctx.toolCallId + ':' + label + ':' + createHash('sha256').update(png).digest('hex');
    const imageId = operationId('component-frame:' + key);
    await models.images.upload(ctx.identity, { imageId, requestId: operationId('component-frame-upload:' + key),
      attachmentScope: { kind: 'session', sessionId: ctx.sessionId }, mediaType: 'image/png', dataBase64: png.toString('base64') }, route.segmentId);
    images.push({ imageId, version: 1 });
  }
  return { images, note: '请逐图审稿（' + labels + '），核对构图、学科图形辨识、文字避让及操作后的视觉反馈。' };
}
