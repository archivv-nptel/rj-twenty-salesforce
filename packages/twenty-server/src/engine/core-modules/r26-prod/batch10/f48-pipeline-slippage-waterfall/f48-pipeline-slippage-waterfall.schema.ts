import { z } from 'zod';

export const SlippageDealSchema = z.object({
  dealId: z.string().min(1).max(128),
  stageAgeDays: z.number().min(0),
  baselineStageDays: z.number().positive(),
  closeDatePushCount: z.number().int().min(0),
  amountUsd: z.number().min(0),
});

export const CreateSlippageWaterfallSchema = z.object({
  fiscalQuarter: z.string().regex(/^FY\d{2}-Q[1-4]$/i),
  startingPipelineUsd: z.number().min(0),
  createdUsd: z.number().min(0),
  expandedUsd: z.number().min(0),
  contractedUsd: z.number().min(0),
  slippedUsd: z.number().min(0),
  closedWonUsd: z.number().min(0),
  closedLostUsd: z.number().min(0),
  deals: z.array(SlippageDealSchema).min(1).max(200),
  measuredRecallPct: z.number().min(0).max(100).default(86),
  minRecallPct: z.number().min(0).max(100).default(80),
});

export const UpdateSlippageWaterfallSchema = z.object({
  expectedVersion: z.number().int().min(1),
  deals: z.array(SlippageDealSchema).min(1).max(200).optional(),
  slippedUsd: z.number().min(0).optional(),
  measuredRecallPct: z.number().min(0).max(100).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F48DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type SlippageDealInput = z.infer<typeof SlippageDealSchema>;
export type CreateSlippageWaterfallInput = z.infer<
  typeof CreateSlippageWaterfallSchema
>;
export type UpdateSlippageWaterfallInput = z.infer<
  typeof UpdateSlippageWaterfallSchema
>;
