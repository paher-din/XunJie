import { z } from 'zod';
import { spaceIdentitySchema } from './spaces.js';

/** Each local identity carries at most one WeChat binding and one Feishu binding. */
export const assistantChannelKindSchema = z.enum(['wechat', 'feishu']);
export type AssistantChannelKind = z.infer<typeof assistantChannelKindSchema>;

export const assistantChannelKindLabels: Record<AssistantChannelKind, string> = { wechat: '微信', feishu: '飞书' };

/**
 * A binding is the rail row. It survives unbinding so the conversation stays readable;
 * credentials never leave the local learning data, so they are not part of this wire shape.
 */
export const assistantChannelBindingSchema = z.object({
  bindingId: z.uuid(),
  identity: spaceIdentitySchema,
  kind: assistantChannelKindSchema,
  /** The external account this computer is bound to, shown under the channel name. */
  accountName: z.string().trim().min(1).max(120),
  state: z.enum(['connected', 'unbound']),
  /** The home session that receives this channel's messages and owns its replies. */
  sessionId: z.uuid(),
  connectedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  unboundAt: z.iso.datetime().nullable(),
  /** Why delivery stopped, e.g. the WeChat session expired. Cleared by the next successful round. */
  notice: z.string().max(200).nullable(),
}).strict();
export type AssistantChannelBinding = z.infer<typeof assistantChannelBindingSchema>;

export const assistantChannelBindingListSchema = z.object({
  bindings: z.array(assistantChannelBindingSchema).max(2),
}).strict();

/**
 * A scan login is process-local: it exists while a QR code is on screen and disappears with it.
 * `qrContent` is the value the phone encodes; it is withdrawn once the code is no longer usable.
 */
export const assistantChannelLoginStateSchema = z.enum(['waiting', 'scanned', 'confirmed', 'expired', 'failed']);
export const assistantChannelLoginSchema = z.object({
  loginId: z.uuid(),
  kind: assistantChannelKindSchema,
  state: assistantChannelLoginStateSchema,
  qrContent: z.string().min(1).max(4000).nullable(),
  expiresAt: z.iso.datetime(),
  binding: assistantChannelBindingSchema.nullable(),
  message: z.string().max(200).nullable(),
}).strict();
export type AssistantChannelLogin = z.infer<typeof assistantChannelLoginSchema>;

export const assistantChannelBindSchema = z.object({
  requestId: z.uuid(),
  kind: assistantChannelKindSchema,
  /** With a previous binding of the same kind: resume it, archive it, or delete it and start fresh. */
  rebind: z.enum(['continue', 'archive', 'delete']).nullable(),
}).strict();
export type AssistantChannelBind = z.infer<typeof assistantChannelBindSchema>;

export const assistantChannelUnbindSchema = z.object({ requestId: z.uuid() }).strict();
export type AssistantChannelUnbind = z.infer<typeof assistantChannelUnbindSchema>;

/** What the rail needs beyond the binding list: whether this computer can run channels at all. */
export const assistantChannelStatusSchema = z.object({
  available: z.boolean(),
  reason: z.string().max(200).nullable(),
}).strict();
export type AssistantChannelStatus = z.infer<typeof assistantChannelStatusSchema>;

export const assistantChannelHomeSchema = z.object({
  status: assistantChannelStatusSchema,
  bindings: z.array(assistantChannelBindingSchema).max(2),
}).strict();
export type AssistantChannelHome = z.infer<typeof assistantChannelHomeSchema>;
