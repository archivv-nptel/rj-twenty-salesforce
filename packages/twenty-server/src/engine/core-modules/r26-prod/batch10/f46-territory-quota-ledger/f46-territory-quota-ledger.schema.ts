import { z } from 'zod';

export const F46_EVENT_TYPE =
  'com.meridian.r26.dynamic_territory_assignment_quota_attainment_ledger.v1' as const;

export const F46_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/dynamic-territory-assignment-quota-attainment-ledger' as const;

export const F46_ALIAS_ROUTE = 'api/v2/r26/f46/territory-quota-ledger' as const;

export const TerritoryRuleSchema = z.object({
  ruleId: z.string().min(2).max(64),
  territoryCode: z.string().min(2).max(64),
  geoMatch: z.string().min(2).max(32),
  segment: z.enum(['SMB', 'MID_MARKET', 'ENTERPRISE', 'STRATEGIC']),
  ownerRepId: z.string().min(2).max(64),
  quotaUsd: z.number().positive().max(1_000_000_000).multipleOf(0.01),
  attainedUsd: z.number().min(0).max(1_000_000_000).multipleOf(0.01).default(0),
});

export const RulePrecedenceEdgeSchema = z.object({
  higherPriorityRuleId: z.string().min(2).max(64),
  lowerPriorityRuleId: z.string().min(2).max(64),
});

export const CreateTerritoryQuotaSchema = z.object({
  fiscalQuarter: z
    .string()
    .regex(/^FY\d{2}-Q[1-4]$/i, 'Expected fiscal quarter like FY27-Q2'),
  rules: z.array(TerritoryRuleSchema).min(1).max(100),
  precedenceEdges: z.array(RulePrecedenceEdgeSchema).max(200).default([]),
  sampleLeadGeo: z.string().min(2).max(32).default('US-WEST'),
  sampleLeadSegment: z
    .enum(['SMB', 'MID_MARKET', 'ENTERPRISE', 'STRATEGIC'])
    .default('ENTERPRISE'),
});

const entryId = z.string().trim().min(1).max(100);
const PostingSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('CREDIT'),
      entryId,
      sourceId: entryId,
      cents: z.number().int().positive().max(100000000000),
      leadGeo: z.string().trim().min(2).max(32),
      leadSegment: TerritoryRuleSchema.shape.segment,
    })
    .strict(),
  z.object({ kind: z.literal('REVERSE'), entryId, reverses: entryId }).strict(),
]);
export type QuotaPosting = z.infer<typeof PostingSchema>;
export const UpdateTerritoryQuotaSchema = z.object({
  lead: z
    .object({
      leadId: entryId,
      leadGeo: z.string().trim().min(2).max(32),
      leadSegment: TerritoryRuleSchema.shape.segment,
    })
    .strict()
    .optional(),
  closedDeal: z
    .object({
      entryId,
      allocationId: z.uuid(),
      allocationVersion: z.number().int().positive(),
      leadGeo: z.string().trim().min(2).max(32),
      leadSegment: TerritoryRuleSchema.shape.segment,
    })
    .strict()
    .optional(),
  posting: PostingSchema.optional(),
  expectedVersion: z.number().int().min(1),
  rules: z.array(TerritoryRuleSchema).min(1).max(100).optional(),
  precedenceEdges: z.array(RulePrecedenceEdgeSchema).max(200).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F46DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type TerritoryRule = z.infer<typeof TerritoryRuleSchema>;
export type RulePrecedenceEdge = z.infer<typeof RulePrecedenceEdgeSchema>;
export type CreateTerritoryQuotaInput = z.infer<
  typeof CreateTerritoryQuotaSchema
>;
export type UpdateTerritoryQuotaInput = z.infer<
  typeof UpdateTerritoryQuotaSchema
>;
