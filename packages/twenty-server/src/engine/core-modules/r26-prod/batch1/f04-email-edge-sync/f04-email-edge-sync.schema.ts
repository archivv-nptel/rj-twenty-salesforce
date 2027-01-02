import { z } from 'zod';

export const EmailEdgeSyncChannelSchema = z.enum([
  'IMAP_EDGE',
  'GMAIL_SYNC',
  'OUTLOOK_GRAPH',
  'WEBHOOK_INBOUND',
]);

export type EmailEdgeSyncChannel = z.infer<typeof EmailEdgeSyncChannelSchema>;

export const EmailReviewDispositionSchema = z.enum([
  'APPROVED',
  'FLAGGED',
  'ARCHIVED',
]);

export type EmailReviewDisposition = z.infer<
  typeof EmailReviewDispositionSchema
>;

export const EmailSyncStateStatusSchema = z.enum([
  'PENDING',
  'ACTIVE',
  'DEGRADED',
  'COMPLETED',
  'FAILED',
]);

export type EmailSyncStateStatus = z.infer<typeof EmailSyncStateStatusSchema>;

export const ExtractedSourceSpanSchema = z.object({
  field: z.enum(['subject', 'bodyText']),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  text: z.string().min(1),
});

export type ExtractedSourceSpan = z.infer<typeof ExtractedSourceSpanSchema>;

export const ExtractedEntitiesSchema = z.object({
  intent: z.string().min(1).max(64),
  confidence: z.number().min(0).max(1),
  dealSignals: z.array(z.string().min(1).max(200)).max(25),
  actionItems: z.array(z.string().min(1).max(300)).max(25),
  sourceSpans: z.array(ExtractedSourceSpanSchema).max(50),
});

export type ExtractedEmailEntities = z.infer<typeof ExtractedEntitiesSchema>;

export const CreateEmailEdgeSyncSchema = z.object({
  channel: EmailEdgeSyncChannelSchema,
  messageId: z.string().trim().min(1).max(256),
  senderEmail: z.string().trim().email(),
  recipients: z.array(z.string().trim().email()).min(1).max(100),
  subject: z.string().trim().min(1).max(512),
  bodyText: z.string().min(1).max(65_536),
  webhookSignatureHex: z.string().trim().min(1).max(256).optional(),
  idempotencyKey: z.string().trim().min(1).max(256).optional(),
});

export type CreateEmailEdgeSyncInput = z.infer<
  typeof CreateEmailEdgeSyncSchema
>;

export const UpdateEmailEdgeSyncSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: EmailSyncStateStatusSchema.optional(),
  extractedEntities: ExtractedEntitiesSchema.partial().optional(),
  reviewDisposition: EmailReviewDispositionSchema.optional(),
});

export type UpdateEmailEdgeSyncInput = z.infer<
  typeof UpdateEmailEdgeSyncSchema
>;

export const DegradedModeToggleSchema = z.object({
  degraded: z.boolean(),
});

export type DegradedModeToggleInput = z.infer<typeof DegradedModeToggleSchema>;

export const ListEmailEdgeSyncQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export type ListEmailEdgeSyncQuery = z.infer<
  typeof ListEmailEdgeSyncQuerySchema
>;
