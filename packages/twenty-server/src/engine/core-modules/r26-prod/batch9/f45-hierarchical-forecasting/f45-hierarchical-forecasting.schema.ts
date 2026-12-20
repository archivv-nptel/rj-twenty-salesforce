import { z } from 'zod';

export const F45_EVENT_TYPE =
  'com.meridian.r26.hierarchical_rollup_forecasting.v1' as const;

export const F45_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/hierarchical-rollup-forecasting' as const;

export const F45_ALIAS_ROUTE =
  'api/v2/r26/f45/hierarchical-forecasting' as const;

export const F45_MAX_VARIANCE_PCT = 5;

export const ForecastNodeEntrySchema = z.object({
  nodeId: z.string().min(2).max(64),
  parentNodeId: z.string().min(2).max(64).nullable().default(null),
  ownerRole: z.enum(['REP', 'MANAGER', 'VP', 'CRO']),
  commitUsd: z.number().min(0).max(1_000_000_000),
  bestCaseUsd: z.number().min(0).max(1_000_000_000),
  upsideUsd: z.number().min(0).max(1_000_000_000),
  repAccuracyScore: z.number().min(0.5).max(1.5).default(1),
  managerOverrideUsd: z.number().min(0).max(1_000_000_000).optional(),
});

export const CreateHierarchicalForecastSchema = z.object({
  fiscalQuarter: z
    .string()
    .regex(/^FY\d{2}-Q[1-4]$/i, 'Expected fiscal quarter like FY27-Q1'),
  currency: z.string().length(3).default('USD'),
  quotaTargetUsd: z.number().positive().max(10_000_000_000),
  nodes: z.array(ForecastNodeEntrySchema).min(1).max(200),
  applyBiasAdjustment: z.boolean().default(true),
  actualClosedUsd: z.number().min(0).max(10_000_000_000).optional(),
  maxVariancePct: z.number().positive().max(100).default(F45_MAX_VARIANCE_PCT),
});

export const UpdateHierarchicalForecastSchema = z.object({
  expectedVersion: z.number().int().min(1),
  nodes: z.array(ForecastNodeEntrySchema).min(1).max(200).optional(),
  actualClosedUsd: z.number().min(0).max(10_000_000_000).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F45DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type ForecastNodeEntry = z.infer<typeof ForecastNodeEntrySchema>;
export type CreateHierarchicalForecastInput = z.infer<
  typeof CreateHierarchicalForecastSchema
>;
export type UpdateHierarchicalForecastInput = z.infer<
  typeof UpdateHierarchicalForecastSchema
>;
