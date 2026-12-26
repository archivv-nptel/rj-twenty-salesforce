import { z } from 'zod';

export const F79_FEATURE_CODE = 'R26-F79' as const;
export const F79_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/open-weight-ai-model-research-deal-risk-enrichment-forecasting';
export const F79_ALIAS_ROUTE = 'api/v2/r26/f79/open-weight-ai-model-research';
export const F79_EVENT_TYPE =
  'com.meridian.r26.f79.open_weight_model_research.updated';

export const F79_WORKLOAD_TYPE_ENUM = z.enum([
  'CALL_EMAIL_ENRICHMENT',
  'DEAL_RISK_SCORING',
  'REVENUE_FORECASTING',
  'SEMANTIC_RAG_RERANKING',
  'SAFETY_GUARDRAIL',
]);

export const F79_HARDWARE_TIER_ENUM = z.enum([
  'BUDGET_A40',
  'BALANCED_L40S',
  'ENTERPRISE_H100_PCIE',
]);

export const CREATE_MODEL_BENCHMARK_SCHEMA = z.object({
  workloadType: F79_WORKLOAD_TYPE_ENUM,
  modelId: z.string().min(2).max(128),
  licenseId: z.string().min(2).max(64),
  hardwareTier: F79_HARDWARE_TIER_ENUM,
  seatCount: z.number().int().min(1).max(1_000_000).default(100),
  proprietarySeatCostUsd: z.number().min(1).max(1_000).default(35),
  dutyCyclePct: z.number().min(1).max(100).default(100),
  brierScore: z.number().min(0).max(1).optional(),
  rocAuc: z.number().min(0).max(1).optional(),
  weeklyCalibrationGateEnabled: z.boolean().default(true),
  notes: z.string().max(1_000).optional(),
});

export const UPDATE_MODEL_BENCHMARK_SCHEMA = z.object({
  expectedVersion: z.number().int().positive(),
  status: z.enum(['ACTIVE', 'COMPLETED', 'DEGRADED', 'FAILED']).optional(),
  workloadType: F79_WORKLOAD_TYPE_ENUM.optional(),
  modelId: z.string().min(2).max(128).optional(),
  licenseId: z.string().min(2).max(64).optional(),
  hardwareTier: F79_HARDWARE_TIER_ENUM.optional(),
  seatCount: z.number().int().min(1).max(1_000_000).optional(),
  proprietarySeatCostUsd: z.number().min(1).max(1_000).optional(),
  dutyCyclePct: z.number().min(1).max(100).optional(),
  brierScore: z.number().min(0).max(1).optional(),
  rocAuc: z.number().min(0).max(1).optional(),
  weeklyCalibrationGateEnabled: z.boolean().optional(),
  notes: z.string().max(1_000).optional(),
});

export const DEGRADED_TOGGLE_SCHEMA = z.object({
  degraded: z.boolean(),
});

export type F79WorkloadType = z.infer<typeof F79_WORKLOAD_TYPE_ENUM>;
export type F79HardwareTier = z.infer<typeof F79_HARDWARE_TIER_ENUM>;
export type CreateModelBenchmarkInput = z.infer<
  typeof CREATE_MODEL_BENCHMARK_SCHEMA
>;
export type UpdateModelBenchmarkInput = z.infer<
  typeof UPDATE_MODEL_BENCHMARK_SCHEMA
>;
