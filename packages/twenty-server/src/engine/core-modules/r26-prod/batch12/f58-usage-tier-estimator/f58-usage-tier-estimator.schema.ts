import { z } from 'zod';

export const F58_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/usage-based-consumption-tier-deal-estimator';
export const F58_ALIAS_ROUTE = 'api/v2/r26/f58/usage-tier-estimator';
export const F58_EVENT_TYPE =
  'com.meridian.r26.usage_based_consumption_tier_deal_estimator.v1';

export const UsageTierSchema = z.object({
  upToUnits: z.number().int().min(1).nullable(),
  unitPriceCents: z.number().int().min(0),
});

export const CreateUsageTierEstimatorSchema = z.object({
  dealId: z.string().min(2).max(120),
  r07MeterId: z.string().min(2).max(120),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default('USD'),
  seatCount: z.number().int().min(0),
  seatUnitAnnualCents: z.number().int().min(0),
  committedMonthlyUnits: z.number().int().min(1),
  projectedMonthlyUnits: z.number().int().min(0),
  tiers: z.array(UsageTierSchema).min(1).max(20),
  overageMultiplier: z.number().min(1).max(5).default(1.25),
});

export const UpdateUsageTierEstimatorSchema = z.object({
  expectedVersion: z.number().int().min(1),
  seatCount: z.number().int().min(0).optional(),
  projectedMonthlyUnits: z.number().int().min(0).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F58DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type UsageTier = z.infer<typeof UsageTierSchema>;
export type CreateUsageTierEstimatorInput = z.infer<
  typeof CreateUsageTierEstimatorSchema
>;
export type UpdateUsageTierEstimatorInput = z.infer<
  typeof UpdateUsageTierEstimatorSchema
>;
