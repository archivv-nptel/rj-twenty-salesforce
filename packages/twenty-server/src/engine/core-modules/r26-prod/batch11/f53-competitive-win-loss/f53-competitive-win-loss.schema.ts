import { z } from 'zod';

export const F53_EVENT_TYPE =
  'com.meridian.r26.competitive_win_loss_objection_intelligence_miner.v1' as const;

export const F53_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/competitive-win-loss-objection-intelligence-miner' as const;

export const F53_ALIAS_ROUTE = 'api/v2/r26/f53/competitive-win-loss' as const;

export const ObjectionCategorySchema = z.enum([
  'PRICING',
  'SECURITY',
  'MIGRATION',
  'FEATURE_GAP',
  'INCUMBENT_LOCKIN',
]);

export const CompetitiveWinLossRecordSchema = z.object({
  opportunityId: z.string().min(2).max(128),
  competitorName: z.string().min(1).max(128),
  outcome: z.enum(['WON', 'LOST']),
  dealArrUsd: z.number().min(0).max(1_000_000_000),
  objectionCategory: ObjectionCategorySchema,
  r10TranscriptRef: z.string().min(2).max(256),
});

export const CreateCompetitiveWinLossSchema = z.object({
  fiscalQuarter: z
    .string()
    .regex(/^FY\d{2}-Q[1-4]$/, 'Expected fiscal quarter like FY27-Q2'),
  records: z.array(CompetitiveWinLossRecordSchema).min(1).max(200),
});

export const UpdateCompetitiveWinLossSchema = z.object({
  expectedVersion: z.number().int().min(1),
  records: z.array(CompetitiveWinLossRecordSchema).min(1).max(200).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F53DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type ObjectionCategory = z.infer<typeof ObjectionCategorySchema>;
export type CompetitiveWinLossRecord = z.infer<
  typeof CompetitiveWinLossRecordSchema
>;
export type CreateCompetitiveWinLossInput = z.infer<
  typeof CreateCompetitiveWinLossSchema
>;
export type UpdateCompetitiveWinLossInput = z.infer<
  typeof UpdateCompetitiveWinLossSchema
>;
