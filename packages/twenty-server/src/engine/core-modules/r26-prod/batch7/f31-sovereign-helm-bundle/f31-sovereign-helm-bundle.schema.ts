import { z } from 'zod';

export const F31_EVENT_TYPE =
  'com.meridian.r26.air_gapped_sovereign_docker_helm_bundle.v1' as const;

export const F31_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/air-gapped-sovereign-docker-helm-bundle' as const;

export const F31_ALIAS_ROUTE = 'api/v2/r26/f31/sovereign-helm-bundle' as const;

export const F31_COLD_BOOT_SLA_SECONDS = 90;

export const SovereignImageRefSchema = z.object({
  component: z.string().min(1).max(64),
  repository: z.string().min(3).max(256),
  digest: z.string().min(1).max(128),
});

export const CreateSovereignReleaseSchema = z.object({
  releaseVersion: z
    .string()
    .min(3)
    .max(64)
    .regex(/^v?\d+\.\d+\.\d+(-[a-z0-9.]+)?$/i, 'Invalid semantic version'),
  chartName: z
    .string()
    .min(2)
    .max(80)
    .default('rj-twenty-salesforce-sovereign'),
  internalRegistryHost: z
    .string()
    .min(3)
    .max(253)
    .regex(/^[a-z0-9.-]+(:\d+)?$/i, 'Invalid internal registry host'),
  airGappedEgressLocked: z.boolean().default(true),
  images: z.array(SovereignImageRefSchema).min(1).max(32),
  helmValuesOverrides: z.record(z.string(), z.unknown()).default({}),
  measuredColdBootSeconds: z.number().positive().max(600).default(42),
  slaColdBootSeconds: z
    .number()
    .positive()
    .max(600)
    .default(F31_COLD_BOOT_SLA_SECONDS),
});

export const UpdateSovereignReleaseSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reconciliationState: z
    .enum(['PENDING', 'RECONCILED', 'DRIFT_DETECTED', 'ROLLED_BACK'])
    .optional(),
  measuredColdBootSeconds: z.number().positive().max(600).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F31DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type SovereignImageRef = z.infer<typeof SovereignImageRefSchema>;
export type CreateSovereignReleaseInput = z.infer<
  typeof CreateSovereignReleaseSchema
>;
export type UpdateSovereignReleaseInput = z.infer<
  typeof UpdateSovereignReleaseSchema
>;
