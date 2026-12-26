import { z } from 'zod';
export const F62_FEATURE_CODE = 'R26-F62' as const;
export const F62_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/signal-based-buying-intent-trigger-feed' as const;
export const F62_ALIAS_ROUTE = 'api/v2/r26/f62/buying-intent-feed' as const;
export const F62_EVENT_TYPE =
  'com.meridian.r26.signal_based_buying_intent_trigger_feed.v1' as const;

export const BuyingIntentSignalTypeSchema = z.enum([
  'hiring_spike',
  'funding_round',
  'pricing_page_visit',
  'competitor_churn',
  'tech_install',
  'executive_change',
]);

export const BuyingIntentSignalSchema = z.object({
  signalId: z.string().min(2).max(120),
  signalType: BuyingIntentSignalTypeSchema,
  strength: z.number().min(0).max(100),
  icpScore: z.number().min(0).max(100),
  source: z.string().min(2).max(120),
  confidence: z.number().min(0).max(1).default(0.85),
  recencyHours: z.number().min(0).max(720).default(12),
  summary: z.string().min(2).max(500).optional(),
  occurredAt: z.iso.datetime().optional(),
});

const ReplySample = z
  .object({
    sent: z.number().int().positive(),
    replies: z.number().int().nonnegative(),
  })
  .refine((row) => row.replies <= row.sent);
export const CreateBuyingIntentFeedSchema = z.object({
  consentReceiptId: z.string().trim().min(8).max(128),
  replySample: z
    .object({ baseline: ReplySample, exposed: ReplySample })
    .optional(),
  accountId: z.string().min(2).max(120),
  companyDomain: z.string().min(3).max(160),
  minIcpScore: z.number().min(0).max(100).default(65),
  highIntentThreshold: z.number().min(0).max(100).default(75),
  signals: z.array(BuyingIntentSignalSchema).min(1).max(200),
  feedWindowHours: z.number().int().min(1).max(720).default(168),
});

export const UpdateBuyingIntentFeedSchema = z.object({
  consentReceiptId: z.string().optional(),
  expectedVersion: z.number().int().min(1),
  minIcpScore: z.number().min(0).max(100).optional(),
  highIntentThreshold: z.number().min(0).max(100).optional(),
  signals: z.array(BuyingIntentSignalSchema).min(1).max(200).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F62DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type BuyingIntentSignalType = z.infer<
  typeof BuyingIntentSignalTypeSchema
>;
export type BuyingIntentSignal = z.infer<typeof BuyingIntentSignalSchema>;
export type CreateBuyingIntentFeedInput = z.infer<
  typeof CreateBuyingIntentFeedSchema
>;
export type UpdateBuyingIntentFeedInput = z.infer<
  typeof UpdateBuyingIntentFeedSchema
>;
export type F62DegradedModeInput = z.infer<typeof F62DegradedModeSchema>;
