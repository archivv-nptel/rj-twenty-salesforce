import { z } from 'zod';

export const CreateRenewalCohortSchema = z.object({
  cohortPeriod: z
    .string()
    .regex(/^\d{4}-Q[1-4]$/, 'cohortPeriod must match YYYY-Q[1-4]'),
  termYears: z.number().int().min(1).max(10).default(3),
  startingArrUsd: z.number().positive('startingArrUsd must be positive'),
  expansionArrUsd: z.number().min(0).default(0),
  contractionArrUsd: z.number().min(0).default(0),
  churnArrUsd: z.number().min(0).default(0),
  r20LedgerArrUsd: z.number().min(0).optional(),
  reconcileToleranceUsd: z.number().min(0).default(0.01),
});

export type CreateRenewalCohortInput = z.infer<
  typeof CreateRenewalCohortSchema
>;

export const UpdateRenewalCohortSchema = z.object({
  expectedVersion: z.number().int().min(1),
  expansionArrUsd: z.number().min(0).optional(),
  contractionArrUsd: z.number().min(0).optional(),
  churnArrUsd: z.number().min(0).optional(),
  r20LedgerArrUsd: z.number().min(0).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export type UpdateRenewalCohortInput = z.infer<
  typeof UpdateRenewalCohortSchema
>;

export const F49DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type F49DegradedModeInput = z.infer<typeof F49DegradedModeSchema>;
