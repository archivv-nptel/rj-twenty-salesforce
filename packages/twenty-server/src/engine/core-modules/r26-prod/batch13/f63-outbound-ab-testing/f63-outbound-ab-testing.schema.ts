import { z } from 'zod';
export const F63_FEATURE_CODE = 'R26-F63' as const;
export const F63_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/r16-outbound-sequence-pricing-offer-ab-testing';
export const F63_ALIAS_ROUTE = 'api/v2/r26/f63/outbound-ab-testing';
export const F63_EVENT_TYPE =
  'com.meridian.r26.r16_outbound_sequence_pricing_offer_ab_testing.v1';

export const AbVariantChannelSchema = z.enum([
  'email',
  'linkedin',
  'phone',
  'pricing_offer',
]);

export const AbVariantSchema = z.object({
  variantId: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(128),
  channel: AbVariantChannelSchema.default('email'),
  weight: z.number().finite().min(0).max(100),
  isControl: z.boolean().default(false),
  subjectLine: z.string().trim().max(200).optional(),
  offerPriceCents: z.number().int().min(0).optional(),
  discountPct: z.number().finite().min(0).max(100).optional(),
  sent: z.number().int().min(0).default(0),
  conversions: z.number().int().min(0).default(0),
});

export type AbVariantInput = z.infer<typeof AbVariantSchema>;

export const AbTestMetricSchema = z.enum(['reply_rate', 'win_rate']);

export const AbTestStatusSchema = z.enum([
  'PENDING',
  'ACTIVE',
  'DEGRADED',
  'COMPLETED',
  'FAILED',
]);

export const CreateOutboundAbTestSchema = z.object({
  sampleSizePerArm: z.number().int().min(30).max(10000000).default(500),
  experimentName: z.string().trim().min(1).max(200),
  metric: AbTestMetricSchema.default('reply_rate'),
  significanceLevel: z.number().finite().gt(0).lt(1).default(0.05),
  targetAccountDomain: z.string().trim().min(3).max(255),
  targetSeatEmails: z.array(z.email().max(255)).max(100).optional(),
  variants: z.array(AbVariantSchema).min(2).max(10),
});

export type CreateOutboundAbTestInput = z.infer<
  typeof CreateOutboundAbTestSchema
>;

export const UpdateOutboundAbTestSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: AbTestStatusSchema.optional(),
  experimentName: z.string().trim().min(1).max(200).optional(),
  metric: AbTestMetricSchema.optional(),
  significanceLevel: z.number().finite().gt(0).lt(1).optional(),
  targetAccountDomain: z.string().trim().min(3).max(255).optional(),
  targetSeatEmails: z.array(z.email().max(255)).max(100).optional(),
  variants: z.array(AbVariantSchema).min(2).max(10).optional(),
});

export type UpdateOutboundAbTestInput = z.infer<
  typeof UpdateOutboundAbTestSchema
>;

export const F63DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type F63DegradedModeInput = z.infer<typeof F63DegradedModeSchema>;
