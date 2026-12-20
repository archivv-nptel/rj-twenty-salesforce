import { z } from 'zod';

export const F21_EVENT_TYPE =
  'com.meridian.r26.edge_caching_streaming_latency_optimization.v1';

export const F21_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/edge-caching-streaming-latency-optimization';

export const F21_ALIAS_ROUTE = 'api/v2/r26/f21/edge-caching';

export const F21_CACHE_POLICY_ENUM = z.enum([
  'STALE_WHILE_REVALIDATE',
  'SINGLEFLIGHT_COALESCE',
  'EDGE_BYPASS',
]);

export const CreatePerfBenchmarkRunSchema = z.object({
  idempotencyKey: z.string().min(4).max(256).optional(),
  routePattern: z.string().min(2).max(160),
  cachePolicy: F21_CACHE_POLICY_ENUM.default('SINGLEFLIGHT_COALESCE'),
  ttlSeconds: z.number().int().min(1).max(86_400).default(60),
  coalesceKey: z.string().min(2).max(128),
  baselineLatenciesMs: z
    .array(z.number().positive().max(60_000))
    .min(2)
    .max(500),
  optimizedLatenciesMs: z
    .array(z.number().positive().max(60_000))
    .min(2)
    .max(500),
  concurrentRequests: z.number().int().min(1).max(10_000).default(50),
  originCallsExecuted: z.number().int().min(1).max(10_000).default(1),
  targetReductionPercent: z.number().min(1).max(99).default(40),
});

export type CreatePerfBenchmarkRunInput = z.infer<
  typeof CreatePerfBenchmarkRunSchema
>;

export const UpdatePerfBenchmarkRunSchema = z.object({
  expectedVersion: z.number().int().min(1),
  cachePolicy: F21_CACHE_POLICY_ENUM.optional(),
  ttlSeconds: z.number().int().min(1).max(86_400).optional(),
  optimizedLatenciesMs: z
    .array(z.number().positive().max(60_000))
    .min(2)
    .max(500)
    .optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export type UpdatePerfBenchmarkRunInput = z.infer<
  typeof UpdatePerfBenchmarkRunSchema
>;

export const F21DegradedModeSchema = z.object({
  degraded: z.boolean(),
});
