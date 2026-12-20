import { z } from 'zod';

export const F20_EVENT_TYPE =
  'com.meridian.r26.stripe_usage_metering_self_serve_billing.v1';

export const F20_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/stripe-usage-metering-self-serve-billing';

export const F20_ALIAS_ROUTE = 'api/v2/r26/f20/billing-entitlements';

export const F20_PLAN_TIER_ENUM = z.enum(['FREE', 'PRO', 'TEAM', 'ENTERPRISE']);

export const F20_ENTITLEMENT_DECISION_ENUM = z.enum([
  'ALLOWED',
  'WARN_OVERAGE',
  'BLOCKED_HARD_CAP',
]);

export const CreateBillingEntitlementSchema = z.object({
  idempotencyKey: z.string().min(4).max(256).optional(),
  planTier: F20_PLAN_TIER_ENUM.default('PRO'),
  meterName: z.string().min(2).max(96),
  billingPeriod: z
    .string()
    .regex(/^\d{4}-\d{2}$/, 'billingPeriod must be YYYY-MM'),
  includedUnits: z.number().int().min(0).max(1_000_000_000),
  consumedUnits: z.number().int().min(0).max(1_000_000_000),
  hardCapUnits: z.number().int().min(0).max(1_000_000_000).optional(),
  overageUnitPriceCents: z.number().int().min(0).max(100_000).default(5),
  basePriceCents: z.number().int().min(0).max(10_000_000).default(4900),
  stripeWebhookPayload: z.string().max(4096).optional(),
  stripeWebhookSignature: z.string().max(256).optional(),
  slaBudgetMs: z.number().positive().max(1000).default(10),
});

export type CreateBillingEntitlementInput = z.infer<
  typeof CreateBillingEntitlementSchema
>;

export const UpdateBillingEntitlementSchema = z.object({
  expectedVersion: z.number().int().min(1),
  planTier: F20_PLAN_TIER_ENUM.optional(),
  additionalUnits: z.number().int().min(0).max(1_000_000_000).optional(),
  includedUnits: z.number().int().min(0).max(1_000_000_000).optional(),
  hardCapUnits: z.number().int().min(0).max(1_000_000_000).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export type UpdateBillingEntitlementInput = z.infer<
  typeof UpdateBillingEntitlementSchema
>;

export const F20DegradedModeSchema = z.object({
  degraded: z.boolean(),
});
