import { z } from 'zod';

export const F36_EVENT_TYPE =
  'com.meridian.r26.active_active_multi_region_geo_replication.v1' as const;

export const F36_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/active-active-multi-region-geo-replication' as const;

export const F36_ALIAS_ROUTE =
  'api/v2/r26/f36/multi-region-geo-replication' as const;

export const F36_GLOBAL_TTFB_SLA_MS = 80;

export const RegionalShardNodeSchema = z.object({
  region: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-z0-9-]+$/i, 'Invalid region code'),
  role: z.enum(['PRIMARY', 'ACTIVE_REPLICA', 'STANDBY']),
  weight: z.number().int().min(0).max(100),
  replicationLagMs: z.number().min(0).max(60000).default(12),
  healthy: z.boolean().default(true),
});

export const CreateGeoReplicationSchema = z.object({
  homeRegion: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-z0-9-]+$/i, 'Invalid home region code'),
  geoDnsHost: z
    .string()
    .min(4)
    .max(253)
    .regex(/^[a-z0-9.-]+$/i, 'Invalid Geo-DNS hostname'),
  replicationMode: z
    .enum(['ACTIVE_ACTIVE', 'ACTIVE_PASSIVE', 'SOVEREIGN_PINNED'])
    .default('ACTIVE_ACTIVE'),
  consistencyLevel: z
    .enum(['STRONG', 'BOUNDED_STALENESS', 'EVENTUAL'])
    .default('BOUNDED_STALENESS'),
  shards: z.array(RegionalShardNodeSchema).min(1).max(16),
  measuredEdgeTtfbMs: z.number().positive().max(10000).default(44),
  slaEdgeTtfbMs: z
    .number()
    .positive()
    .max(5000)
    .default(F36_GLOBAL_TTFB_SLA_MS),
});

export const UpdateGeoReplicationSchema = z.object({
  expectedVersion: z.number().int().min(1),
  homeRegion: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-z0-9-]+$/i)
    .optional(),
  shards: z.array(RegionalShardNodeSchema).min(1).max(16).optional(),
  measuredEdgeTtfbMs: z.number().positive().max(10000).optional(),
  failoverActive: z.boolean().optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F36DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type RegionalShardNode = z.infer<typeof RegionalShardNodeSchema>;
export type CreateGeoReplicationInput = z.infer<
  typeof CreateGeoReplicationSchema
>;
export type UpdateGeoReplicationInput = z.infer<
  typeof UpdateGeoReplicationSchema
>;
