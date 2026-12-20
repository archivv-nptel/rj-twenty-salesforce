import { z } from 'zod';

export const F75_FEATURE_CODE = 'R26-F75' as const;
export const F75_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/sovereign-air-gapped-regional-data-residency-shards';
export const F75_ALIAS_ROUTE = 'api/v2/r26/f75/sovereign-residency-shards';
export const F75_EVENT_TYPE =
  'com.meridian.r26.sovereign_air_gapped_regional_data_residency_shards.v1';

export const F75_REGION_ENUM = z.enum([
  'EU_FRANKFURT',
  'IN_MUMBAI',
  'US_GOV_IL4',
  'CH_ZURICH',
  'AIR_GAPPED_ON_PREM',
]);

export const F75_COMPLIANCE_PROFILE_ENUM = z.enum([
  'GDPR',
  'DPDP_INDIA',
  'DOD_IL4',
  'FINMA_SWISS',
  'SOVEREIGN_AIRGAP',
]);

export const F75_ROLLUP_FIELD_SCHEMA = z.object({
  fieldName: z.string().min(1).max(64),
  containsPii: z.boolean(),
  aggregationType: z.enum(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'RAW']),
  kAnonymityCohortSize: z.number().int().min(1).max(1_000_000).default(25),
});

export const CREATE_SOVEREIGN_SHARD_SCHEMA = z.object({
  shardName: z.string().min(2).max(128),
  primaryRegion: F75_REGION_ENUM,
  complianceProfile: F75_COMPLIANCE_PROFILE_ENUM,
  airGappedMode: z.boolean().default(false),
  r38LocalLlmEndpoint: z
    .string()
    .min(5)
    .max(256)
    .regex(
      /^https?:\/\/(localhost|127\.0\.0\.1|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|[a-z0-9.-]+\.internal|[a-z0-9.-]+\.svc\.cluster\.local)/i,
      'R38 local LLM endpoint must be an internal/on-prem/cluster-local address',
    ),
  pgShardDsnHost: z.string().min(3).max(128),
  helmChartVersion: z.string().min(3).max(32).default('2.15.0-sovereign'),
  egressAllowedRegions: z.array(F75_REGION_ENUM).min(1).max(5),
  globalRollupFields: z.array(F75_ROLLUP_FIELD_SCHEMA).min(1).max(40),
  minimumKAnonymity: z.number().int().min(5).max(1000).default(10),
});

export const UPDATE_SOVEREIGN_SHARD_SCHEMA = z.object({
  expectedVersion: z.number().int().positive(),
  status: z.enum(['ACTIVE', 'COMPLETED', 'DEGRADED', 'FAILED']).optional(),
  airGappedMode: z.boolean().optional(),
  helmChartVersion: z.string().min(3).max(32).optional(),
  globalRollupFields: z
    .array(F75_ROLLUP_FIELD_SCHEMA)
    .min(1)
    .max(40)
    .optional(),
  minimumKAnonymity: z.number().int().min(5).max(1000).optional(),
});

export const DEGRADED_TOGGLE_SCHEMA = z.object({
  degraded: z.boolean(),
});

export type CreateSovereignShardInput = z.infer<
  typeof CREATE_SOVEREIGN_SHARD_SCHEMA
>;
export type UpdateSovereignShardInput = z.infer<
  typeof UPDATE_SOVEREIGN_SHARD_SCHEMA
>;
