import { z } from 'zod';

export const FISCAL_QUARTER_REGEX = /^Q[1-4]-20\d{2}$/;

export const PipelineDealSchema = z.object({
  dealId: z.string().trim().min(1).max(128),
  amountCents: z.number().int().nonnegative(),
  winProbability: z.number().min(0).max(1),
  stage: z.string().trim().min(1).max(64),
});

export const RuleEdgeSchema = z.object({
  from: z.string().trim().min(1).max(128),
  to: z.string().trim().min(1).max(128),
});

export const ForecastStateStatusSchema = z.enum([
  'PENDING',
  'ACTIVE',
  'DEGRADED',
  'COMPLETED',
  'FAILED',
]);

export const CreateRevenueForecastSchema = z.object({
  fiscalQuarter: z
    .string()
    .trim()
    .regex(
      FISCAL_QUARTER_REGEX,
      'fiscalQuarter must match format Q[1-4]-20YY (e.g. Q4-2026)',
    ),
  pipelineDeals: z.array(PipelineDealSchema).min(1),
  ruleNodes: z.array(z.string().trim().min(1).max(128)).default([]),
  ruleEdges: z.array(RuleEdgeSchema).default([]),
  governanceCeilingCents: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(1).max(256).optional(),
});

export const UpdateRevenueForecastSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: ForecastStateStatusSchema.optional(),
  pipelineDeals: z.array(PipelineDealSchema).min(1).optional(),
  ruleNodes: z.array(z.string().trim().min(1).max(128)).optional(),
  ruleEdges: z.array(RuleEdgeSchema).optional(),
  governanceCeilingCents: z.number().int().positive().optional(),
});

export const DegradedModeToggleSchema = z.object({
  degraded: z.boolean(),
});

export type PipelineDealInput = z.infer<typeof PipelineDealSchema>;
export type RuleEdgeInput = z.infer<typeof RuleEdgeSchema>;
export type CreateRevenueForecastInput = z.infer<
  typeof CreateRevenueForecastSchema
>;
export type UpdateRevenueForecastInput = z.infer<
  typeof UpdateRevenueForecastSchema
>;
export type DegradedModeToggleInput = z.infer<typeof DegradedModeToggleSchema>;
