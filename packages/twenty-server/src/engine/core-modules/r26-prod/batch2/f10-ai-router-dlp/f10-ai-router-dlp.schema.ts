import { z } from 'zod';

export const F10ModelCandidateSchema = z.object({
  provider: z.enum(['google', 'anthropic', 'openai', 'local-vllm']),
  modelId: z.string().min(2).max(128),
  costPer1kTokensUsd: z.number().min(0).max(10),
  p95LatencyMs: z.number().int().min(10).max(60000),
  qualityScore: z.number().min(0).max(1),
  supportsStructuredOutput: z.boolean().default(true),
  maxContextTokens: z.number().int().min(1024).max(2_000_000).default(128_000),
});

export const CreateAiRouterDlpSchema = z.object({
  idempotencyKey: z.string().min(4).max(256).optional(),
  workflowName: z.string().min(2).max(128),
  promptText: z.string().min(1).max(16_000),
  estimatedTokens: z.number().int().min(1).max(500_000).default(1200),
  maxCostUsd: z.number().min(0.0001).max(50).default(0.25),
  maxLatencyMs: z.number().int().min(50).max(60_000).default(2500),
  minQualityScore: z.number().min(0).max(1).default(0.75),
  dlpMode: z.enum(['REDACT', 'BLOCK_ON_HIGH_SEVERITY']).default('REDACT'),
  candidates: z.array(F10ModelCandidateSchema).min(1).max(20),
});

export const UpdateAiRouterDlpSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
  maxCostUsd: z.number().min(0.0001).max(50).optional(),
  maxLatencyMs: z.number().int().min(50).max(60_000).optional(),
  minQualityScore: z.number().min(0).max(1).optional(),
  dlpMode: z.enum(['REDACT', 'BLOCK_ON_HIGH_SEVERITY']).optional(),
  candidates: z.array(F10ModelCandidateSchema).min(1).max(20).optional(),
});

export const F10DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type CreateAiRouterDlpInput = z.infer<typeof CreateAiRouterDlpSchema>;
export type UpdateAiRouterDlpInput = z.infer<typeof UpdateAiRouterDlpSchema>;
export type F10ModelCandidate = z.infer<typeof F10ModelCandidateSchema>;
