import { z } from 'zod';
export const F61_FEATURE_CODE = 'R26-F61' as const;
export const F61_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/multi-touch-attribution-ledger-r12-social-r05-web-r07';
export const F61_ALIAS_ROUTE = 'api/v2/r26/f61/multi-touch-attribution';
export const F61_EVENT_TYPE =
  'com.meridian.r26.multi_touch_attribution_ledger_r12_social_r05_web_r07.v1';

export const AttributionModelSchema = z.enum([
  'W_SHAPED',
  'LINEAR',
  'U_SHAPED',
  'FIRST_TOUCH',
  'LAST_TOUCH',
]);

export const TouchpointSourceSchema = z.enum([
  'R12_SOCIAL',
  'R05_WEB',
  'R07_PRODUCT_USAGE',
  'SELF_REPORTED_DARK_SOCIAL',
  'OUTBOUND_EMAIL',
]);

export const AttributionTouchpointSchema = z.object({
  touchId: z.string().min(2).max(128),
  source: TouchpointSourceSchema,
  channel: z.string().min(1).max(128),
  campaign: z.string().min(1).max(128).optional(),
  utmSource: z.string().min(1).max(128).optional(),
  utmMedium: z.string().min(1).max(128).optional(),
  firstPartyCookieHash: z.string().min(8).max(128).optional(),
  occurredAtIso: z.string().datetime(),
  milestone: z
    .enum(['FIRST_TOUCH', 'LEAD_CREATION', 'OPP_CREATION', 'NURTURE', 'CLOSED'])
    .default('NURTURE'),
  selfReportedText: z.string().max(500).optional(),
});

export const CreateMultiTouchAttributionSchema = z.object({
  consentReceiptId: z.string().trim().min(8).max(128),
  dealId: z.string().min(2).max(128),
  accountId: z.string().min(2).max(128),
  revenueCents: z.number().int().positive().max(1000000000000),
  currency: z.string().length(3).default('USD'),
  model: AttributionModelSchema.default('W_SHAPED'),
  touchpoints: z.array(AttributionTouchpointSchema).min(1).max(200),
});

export const UpdateMultiTouchAttributionSchema = z.object({
  dealId: z.string().optional(),
  accountId: z.string().optional(),
  consentReceiptId: z.string().trim().min(8).max(128).optional(),
  expectedVersion: z.number().int().min(1),
  model: AttributionModelSchema.optional(),
  revenueCents: z.number().int().positive().max(1000000000000).optional(),
  touchpoints: z.array(AttributionTouchpointSchema).min(1).max(200).optional(),
  status: z.enum(['ACTIVE', 'COMPLETED', 'FAILED', 'DEGRADED']).optional(),
});

export const F61DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type AttributionModel = z.infer<typeof AttributionModelSchema>;
export type AttributionTouchpoint = z.infer<typeof AttributionTouchpointSchema>;
export type CreateMultiTouchAttributionInput = z.infer<
  typeof CreateMultiTouchAttributionSchema
>;
export type UpdateMultiTouchAttributionInput = z.infer<
  typeof UpdateMultiTouchAttributionSchema
>;
