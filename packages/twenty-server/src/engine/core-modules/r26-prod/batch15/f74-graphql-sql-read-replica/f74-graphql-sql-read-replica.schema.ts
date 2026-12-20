import { z } from 'zod';

export const F74_FEATURE_CODE = 'R26-F74' as const;
export const F74_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/graphql-sql-over-api-read-replica-revops-r37';
export const F74_ALIAS_ROUTE = 'api/v2/r26/f74/graphql-sql-read-replica';
export const F74_EVENT_TYPE =
  'com.meridian.r26.graphql_sql_over_api_read_replica_revops_r37.v1';

export const F74_MAX_STATEMENT_TIMEOUT_MS = 10_000;
export const F74_TARGET_BI_JOIN_LATENCY_MS = 200;

export const QueryModeSchema = z.enum(['SQL', 'GRAPHQL']);

export const ReplicaPoolSchema = z.enum([
  'PRIMARY_RO_REPLICA',
  'ANALYTICS_RO_REPLICA',
  'REVOPS_R37_DEDICATED',
]);

export const ExecuteReadReplicaQuerySchema = z.object({
  queryName: z.string().min(2).max(128),
  mode: QueryModeSchema,
  queryText: z.string().min(5).max(32_000),
  rlsView: z.string().min(2).max(128).default('revops_r37_analytics_v'),
  statementTimeoutMs: z.number().int().min(100).max(60_000).default(10_000),
  estimatedJoinCount: z.number().int().min(0).max(20).default(2),
  expectedRowLimit: z.number().int().min(1).max(100_000).default(1000),
  replicaPool: ReplicaPoolSchema.default('ANALYTICS_RO_REPLICA'),
  variables: z.record(z.string(), z.unknown()).optional(),
});

export const UpdateReadReplicaQuerySchema = z.object({
  expectedVersion: z.number().int().min(1),
  queryText: z.string().min(5).max(32_000).optional(),
  rlsView: z.string().min(2).max(128).optional(),
  statementTimeoutMs: z.number().int().min(100).max(60_000).optional(),
  estimatedJoinCount: z.number().int().min(0).max(20).optional(),
  expectedRowLimit: z.number().int().min(1).max(100_000).optional(),
  replicaPool: ReplicaPoolSchema.optional(),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
});

export const F74DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type QueryMode = z.infer<typeof QueryModeSchema>;
export type ReplicaPool = z.infer<typeof ReplicaPoolSchema>;
export type ExecuteReadReplicaQueryInput = z.infer<
  typeof ExecuteReadReplicaQuerySchema
>;
export type UpdateReadReplicaQueryInput = z.infer<
  typeof UpdateReadReplicaQuerySchema
>;
