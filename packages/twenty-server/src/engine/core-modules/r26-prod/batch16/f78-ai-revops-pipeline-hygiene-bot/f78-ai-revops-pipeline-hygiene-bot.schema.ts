import { z } from 'zod';

export const F78_FEATURE_CODE = 'R26-F78' as const;
export const F78_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/autonomous-ai-revenue-ops-copilot-pipeline-hygiene-bot';
export const F78_ALIAS_ROUTE = 'api/v2/r26/f78/ai-revops-pipeline-hygiene-bot';
export const F78_EVENT_TYPE =
  'com.meridian.r26.f78.pipeline_hygiene_bot.updated';

export const F78_IMPACT_LEVEL_ENUM = z.enum(['LOW', 'MEDIUM', 'HIGH']);
export const F78_APPLY_MODE_ENUM = z.enum([
  'DIGEST_PROPOSAL_ONLY',
  'HITL_APPROVED_APPLY',
  'AUTO_APPLY_ALL',
]);

export const F78_PROPOSED_UPDATE_SCHEMA = z.object({
  dealId: z.string().min(1).max(128),
  fieldName: z.string().min(1).max(128),
  currentValue: z.string().max(512),
  proposedValue: z.string().min(1).max(512),
  confidencePct: z.number().min(0).max(100),
  impactLevel: F78_IMPACT_LEVEL_ENUM,
  rationale: z.string().min(1).max(1024),
});

export const CREATE_HYGIENE_RUN_SCHEMA = z.object({
  cronSchedule: z.string().min(5).max(64).default('0 7 * * 1-5'),
  pipelineSegment: z.string().min(1).max(128),
  targetHygieneScorePct: z.number().min(50).max(100).default(95),
  totalDealsAudited: z.number().int().min(1).max(10_000_000),
  staleDealsDetected: z.number().int().min(0).max(10_000_000),
  proposedUpdates: z.array(F78_PROPOSED_UPDATE_SCHEMA).min(1).max(100),
  applyMode: F78_APPLY_MODE_ENUM.default('DIGEST_PROPOSAL_ONLY'),
  repDigestApprovedBy: z.string().min(1).max(128).optional(),
  repDigestApprovalSignature: z.string().min(1).max(512).optional(),
  r38RulePackVersion: z.string().min(1).max(64).default('r38-hygiene-v2'),
});

export const UPDATE_HYGIENE_RUN_SCHEMA = z.object({
  expectedVersion: z.number().int().positive(),
  status: z.enum(['ACTIVE', 'COMPLETED', 'DEGRADED', 'FAILED']).optional(),
  cronSchedule: z.string().min(5).max(64).optional(),
  targetHygieneScorePct: z.number().min(50).max(100).optional(),
  totalDealsAudited: z.number().int().min(1).max(10_000_000).optional(),
  staleDealsDetected: z.number().int().min(0).max(10_000_000).optional(),
  proposedUpdates: z
    .array(F78_PROPOSED_UPDATE_SCHEMA)
    .min(1)
    .max(100)
    .optional(),
  applyMode: F78_APPLY_MODE_ENUM.optional(),
  repDigestApprovedBy: z.string().min(1).max(128).optional(),
  repDigestApprovalSignature: z.string().min(1).max(512).optional(),
  r38RulePackVersion: z.string().min(1).max(64).optional(),
});

export const DEGRADED_TOGGLE_SCHEMA = z.object({
  degraded: z.boolean(),
});

export type F78ImpactLevel = z.infer<typeof F78_IMPACT_LEVEL_ENUM>;
export type F78ApplyMode = z.infer<typeof F78_APPLY_MODE_ENUM>;
export type F78ProposedUpdate = z.infer<typeof F78_PROPOSED_UPDATE_SCHEMA>;
export type CreateHygieneRunInput = z.infer<typeof CREATE_HYGIENE_RUN_SCHEMA>;
export type UpdateHygieneRunInput = z.infer<typeof UPDATE_HYGIENE_RUN_SCHEMA>;
