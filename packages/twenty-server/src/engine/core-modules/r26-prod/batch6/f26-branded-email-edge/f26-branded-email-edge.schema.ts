import { z } from 'zod';

export const F26_EVENT_TYPE =
  'com.meridian.r26.r25_branded_email_edge_inbound_reply_pipe.v1' as const;

export const F26_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/r25-branded-email-edge-inbound-reply-pipe' as const;

export const F26_ALIAS_ROUTE = 'api/v2/r26/f26/branded-email-edge' as const;

export const F26_ENQUEUE_SLA_MS = 120;

export const CreateBrandedEmailDispatchSchema = z.object({
  fromDomain: z
    .string()
    .min(3)
    .max(253)
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, 'Invalid sender domain'),
  fromAddress: z.string().email(),
  toAddress: z.string().email(),
  subject: z.string().min(1).max(250),
  bodyText: z.string().min(1).max(50_000),
  dkimSelector: z.string().min(1).max(64).default('meridian2026'),
  mtaStsMode: z.enum(['enforce', 'testing', 'none']).default('enforce'),
  threadId: z.string().min(1).max(128),
  inReplyToMessageId: z.string().max(256).optional(),
  references: z.array(z.string().max(256)).max(20).default([]),
  slaBudgetMs: z.number().positive().max(5000).default(F26_ENQUEUE_SLA_MS),
});

export const UpdateBrandedEmailDispatchSchema = z.object({
  expectedVersion: z.number().int().min(1),
  deliveryStatus: z
    .enum(['QUEUED', 'DISPATCHED', 'DELIVERED', 'BOUNCED', 'DEFERRED'])
    .optional(),
  mtaStsMode: z.enum(['enforce', 'testing', 'none']).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const VerifyInboundReplySchema = z.object({
  dispatchId: z.string().uuid(),
  replyToken: z.string().min(16).max(256),
  senderAddress: z.string().email(),
  inReplyTo: z.string().min(3).max(256),
  bodySnippet: z.string().min(1).max(4000),
});

export const F26DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type CreateBrandedEmailDispatchInput = z.infer<
  typeof CreateBrandedEmailDispatchSchema
>;
export type UpdateBrandedEmailDispatchInput = z.infer<
  typeof UpdateBrandedEmailDispatchSchema
>;
export type VerifyInboundReplyInput = z.infer<typeof VerifyInboundReplySchema>;
