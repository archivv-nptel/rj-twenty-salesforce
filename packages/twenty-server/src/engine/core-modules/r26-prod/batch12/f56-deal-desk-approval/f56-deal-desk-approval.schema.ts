import { z } from 'zod';

export const F56_FEATURE_CODE = 'R26-F56' as const;
export const F56_EVENT_TYPE =
  'com.meridian.r26.multi_stage_discount_deal_desk_approval_gate.v1' as const;
export const F56_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/multi-stage-discount-deal-desk-approval-gate' as const;
export const F56_ALIAS_ROUTE = 'api/v2/r26/f56/deal-desk-approval' as const;
export const F56_AUTO_ESCALATE_HOURS = 24 as const;
export const F56_DISCOUNT_GATE_THRESHOLD_PCT = 20 as const;

export const ApprovalStageDecisionSchema = z.object({
  stageOrder: z.number().int().min(1).max(10),
  approverRole: z.enum(['SALES_MANAGER', 'VP_SALES', 'DEAL_DESK', 'CFO']),
  approverId: z.string().min(2).max(120),
  decision: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'ESCALATED']),
  decidedAtIso: z.string().min(10).max(64).optional(),
  justification: z.string().max(400).optional(),
});

export const CreateDealDeskApprovalSchema = z.object({
  quoteId: z.string().min(2).max(120),
  opportunityId: z.string().min(2).max(120),
  listPriceCents: z.number().int().min(1),
  requestedDiscountPct: z.number().min(0).max(95),
  grossMarginFloorPct: z.number().min(0).max(95).default(65),
  estimatedCogsPct: z.number().min(0).max(95).default(18),
  pendingHours: z.number().min(0).max(720).default(0),
  stages: z.array(ApprovalStageDecisionSchema).min(1).max(10),
});

export const UpdateDealDeskApprovalSchema = z.object({
  expectedVersion: z.number().int().min(1),
  requestedDiscountPct: z.number().min(0).max(95).optional(),
  pendingHours: z.number().min(0).max(720).optional(),
  stages: z.array(ApprovalStageDecisionSchema).min(1).max(10).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F56DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type ApprovalStageDecision = z.infer<typeof ApprovalStageDecisionSchema>;
export type CreateDealDeskApprovalInput = z.infer<
  typeof CreateDealDeskApprovalSchema
>;
export type UpdateDealDeskApprovalInput = z.infer<
  typeof UpdateDealDeskApprovalSchema
>;
export type F56DegradedModeInput = z.infer<typeof F56DegradedModeSchema>;
