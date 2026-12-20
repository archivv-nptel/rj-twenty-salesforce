import { z } from 'zod';

export const F23_EVENT_TYPE =
  'com.meridian.r26.r37_embedded_analytics_executive_dashboards.v1';

export const F23_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/r37-embedded-analytics-executive-dashboards';

export const F23_ALIAS_ROUTE = 'api/v2/r26/f23/embedded-analytics';

export const F23_EMBED_MAX_TTL_SECONDS = 900;

export const F23_P95_RENDER_SLA_MS = 250;

export const KpiPipelineSliceSchema = z.object({
  stageName: z.string().min(1).max(64),
  dealCount: z.number().int().min(0),
  convertedCount: z.number().int().min(0),
  arrAmount: z.number().min(0),
  probabilityWeight: z.number().min(0).max(1),
});

export type KpiPipelineSlice = z.infer<typeof KpiPipelineSliceSchema>;

export const RlsFilterSchema = z
  .record(
    z.string().min(1).max(64),
    z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
  )
  .default({});

export type RlsFilter = z.infer<typeof RlsFilterSchema>;

export const CreateDashboardScheduleSchema = z.object({
  idempotencyKey: z.string().min(4).max(256).optional(),
  dashboardName: z.string().min(2).max(120),
  cronExpression: z.string().min(9).max(64).default('0 8 * * 1-5'),
  timezone: z.string().min(2).max(64).default('UTC'),
  allowedWidgetIds: z.array(z.string().min(1).max(64)).min(1).max(64),
  rlsFilter: RlsFilterSchema.optional(),
  embedTtlSeconds: z.number().int().min(1).max(86400).default(900),
  metrics: z.array(KpiPipelineSliceSchema).min(1).max(50),
  slaBudgetMs: z.number().positive().max(2500).default(F23_P95_RENDER_SLA_MS),
});

export type CreateDashboardScheduleInput = z.infer<
  typeof CreateDashboardScheduleSchema
>;

export const UpdateDashboardScheduleSchema = z.object({
  expectedVersion: z.number().int().min(1),
  dashboardName: z.string().min(2).max(120).optional(),
  cronExpression: z.string().min(9).max(64).optional(),
  timezone: z.string().min(2).max(64).optional(),
  allowedWidgetIds: z
    .array(z.string().min(1).max(64))
    .min(1)
    .max(64)
    .optional(),
  rlsFilter: RlsFilterSchema.optional(),
  embedTtlSeconds: z.number().int().min(1).max(86400).optional(),
  metrics: z.array(KpiPipelineSliceSchema).min(1).max(50).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export type UpdateDashboardScheduleInput = z.infer<
  typeof UpdateDashboardScheduleSchema
>;

export const MintEmbedTokenSchema = z.object({
  dashboardId: z.string().min(1).max(128),
  allowedWidgetIds: z.array(z.string().min(1).max(64)).min(1).max(64),
  rlsFilter: RlsFilterSchema.optional(),
  ttlSeconds: z.number().int().min(1).max(86400).default(900),
});

export type MintEmbedTokenInput = z.infer<typeof MintEmbedTokenSchema>;

export const VerifyEmbedTokenSchema = z.object({
  token: z.string().min(16).max(4096),
  expectedDashboardId: z.string().min(1).max(128).optional(),
});

export type VerifyEmbedTokenInput = z.infer<typeof VerifyEmbedTokenSchema>;

export const F23DegradedModeSchema = z.object({
  degraded: z.boolean(),
});
