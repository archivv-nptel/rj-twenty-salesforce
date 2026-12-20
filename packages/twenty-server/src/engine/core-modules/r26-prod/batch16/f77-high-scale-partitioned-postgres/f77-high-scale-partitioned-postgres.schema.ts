import { z } from 'zod';

export const F77_FEATURE_CODE = 'R26-F77' as const;
export const F77_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/high-scale-partitioned-postgres-10m-record-indexing';
export const F77_ALIAS_ROUTE = 'api/v2/r26/f77/high-scale-partitioned-postgres';
export const F77_EVENT_TYPE =
  'com.meridian.r26.f77.partitioned_postgres.updated';

const SAFE_SQL_IDENTIFIER_REGEX = /^[a-z][a-z0-9_]{1,62}$/;

export const F77_PARTITION_STRATEGY_ENUM = z.enum([
  'RANGE_TIME',
  'HASH_TENANT',
  'COMPOSITE_TENANT_TIME',
]);

export const F77_INDEX_STRATEGY_ENUM = z.enum([
  'BTREE_COMPOSITE',
  'GIN_JSONB_PATH_OPS',
  'BRIN_TIMELINE',
  'COMPOSITE_PLUS_GIN',
]);

export const F77_STATE_STATUS_ENUM = z.enum([
  'ACTIVE',
  'COMPLETED',
  'DEGRADED',
  'FAILED',
]);

export const CREATE_PARTITION_PLAN_SCHEMA = z.object({
  tableName: z
    .string()
    .regex(
      SAFE_SQL_IDENTIFIER_REGEX,
      'tableName must be a valid lowercase SQL identifier matching /^[a-z][a-z0-9_]{1,62}$/',
    ),
  partitionStrategy: F77_PARTITION_STRATEGY_ENUM,
  partitionKeyColumn: z
    .string()
    .regex(
      SAFE_SQL_IDENTIFIER_REGEX,
      'partitionKeyColumn must be a valid lowercase SQL identifier matching /^[a-z][a-z0-9_]{1,62}$/',
    ),
  estimatedRowCount: z.number().int().min(1_000_000).default(10_000_000),
  partitionCount: z.number().int().min(2).max(128),
  targetP95Ms: z.number().positive().default(100),
  measuredP95Ms: z.number().min(0).optional(),
  indexStrategy: F77_INDEX_STRATEGY_ENUM,
  indexBloatPct: z.number().min(0).max(100).default(12),
  reindexConcurrently: z.boolean().default(true),
  r24SearchSyncEnabled: z.boolean().default(true),
});

export const UPDATE_PARTITION_PLAN_SCHEMA = z.object({
  expectedVersion: z.number().int().positive(),
  status: F77_STATE_STATUS_ENUM.optional(),
  partitionStrategy: F77_PARTITION_STRATEGY_ENUM.optional(),
  partitionKeyColumn: z
    .string()
    .regex(
      SAFE_SQL_IDENTIFIER_REGEX,
      'partitionKeyColumn must be a valid lowercase SQL identifier matching /^[a-z][a-z0-9_]{1,62}$/',
    )
    .optional(),
  estimatedRowCount: z.number().int().min(1_000_000).optional(),
  partitionCount: z.number().int().min(2).max(128).optional(),
  targetP95Ms: z.number().positive().optional(),
  measuredP95Ms: z.number().min(0).optional(),
  indexStrategy: F77_INDEX_STRATEGY_ENUM.optional(),
  indexBloatPct: z.number().min(0).max(100).optional(),
  reindexConcurrently: z.boolean().optional(),
  r24SearchSyncEnabled: z.boolean().optional(),
});

export const DEGRADED_TOGGLE_SCHEMA = z.object({
  degraded: z.boolean(),
});

export type F77PartitionStrategy = z.infer<typeof F77_PARTITION_STRATEGY_ENUM>;
export type F77IndexStrategy = z.infer<typeof F77_INDEX_STRATEGY_ENUM>;
export type CreatePartitionPlanInput = z.infer<
  typeof CREATE_PARTITION_PLAN_SCHEMA
>;
export type UpdatePartitionPlanInput = z.infer<
  typeof UPDATE_PARTITION_PLAN_SCHEMA
>;
