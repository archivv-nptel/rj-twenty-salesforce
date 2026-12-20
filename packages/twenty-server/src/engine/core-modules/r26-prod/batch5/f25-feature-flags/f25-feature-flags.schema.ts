import { z } from 'zod';

export const F25_EVENT_TYPE =
  'com.meridian.r26.r16_feature_flags_controlled_rollout_sdk.v1' as const;

export const F25_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/r16-feature-flags-controlled-rollout-sdk' as const;

export const F25_ALIAS_ROUTE = 'api/v2/r26/f25/feature-flags' as const;

export const F25_LOCAL_EVAL_SLA_MS = 2;

export const FlagVariantSchema = z.object({
  key: z.string().min(1).max(64),
  weightBps: z.number().int().min(0).max(10_000),
  payload: z.record(z.string(), z.unknown()).default({}),
});

export const TargetingRuleSchema = z.object({
  id: z.string().min(1).max(64),
  attribute: z.string().min(1).max(64),
  operator: z.enum(['eq', 'in', 'startsWith']),
  value: z.union([
    z.string().min(1).max(128),
    z.array(z.string().min(1).max(128)).min(1),
  ]),
  variantKey: z.string().min(1).max(64),
});

export const CreateFeatureFlagRolloutSchema = z.object({
  flagKey: z
    .string()
    .min(2)
    .max(120)
    .regex(
      /^[a-z0-9][a-z0-9._-]*$/i,
      'flagKey must be alphanumeric with . _ -',
    ),
  environment: z
    .enum(['development', 'staging', 'production'])
    .default('production'),
  salt: z.string().min(4).max(64).default('r26-f25-salt-v1'),
  rolloutPercent: z.number().min(0).max(100),
  killSwitchActive: z.boolean().default(false),
  defaultVariant: z.string().min(1).max(64),
  variants: z.array(FlagVariantSchema).min(1).max(16),
  targetingRules: z.array(TargetingRuleSchema).max(32).default([]),
  sampleSubjectKey: z.string().min(1).max(128).optional(),
  sampleAttributes: z.record(z.string(), z.string()).default({}),
  slaBudgetMs: z.number().positive().max(100).default(F25_LOCAL_EVAL_SLA_MS),
});

export const UpdateFeatureFlagRolloutSchema = z.object({
  expectedVersion: z.number().int().min(1),
  rolloutPercent: z.number().min(0).max(100).optional(),
  killSwitchActive: z.boolean().optional(),
  defaultVariant: z.string().min(1).max(64).optional(),
  variants: z.array(FlagVariantSchema).min(1).max(16).optional(),
  targetingRules: z.array(TargetingRuleSchema).max(32).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const EvaluateFeatureFlagSchema = z.object({
  flagId: z.string().uuid(),
  subjectKey: z.string().min(1).max(128),
  attributes: z.record(z.string(), z.string()).default({}),
});

export const F25DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type FlagVariant = z.infer<typeof FlagVariantSchema>;
export type TargetingRule = z.infer<typeof TargetingRuleSchema>;
export type CreateFeatureFlagRolloutInput = z.infer<
  typeof CreateFeatureFlagRolloutSchema
>;
export type UpdateFeatureFlagRolloutInput = z.infer<
  typeof UpdateFeatureFlagRolloutSchema
>;
export type EvaluateFeatureFlagInput = z.infer<
  typeof EvaluateFeatureFlagSchema
>;
