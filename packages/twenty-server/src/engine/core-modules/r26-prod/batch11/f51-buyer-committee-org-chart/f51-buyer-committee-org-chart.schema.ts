import { z } from 'zod';

export const F51_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/buyer-committee-org-chart-champion-risk-detector';
export const F51_ALIAS_ROUTE = 'api/v2/r26/f51/buyer-committee-org-chart';
export const F51_EVENT_TYPE =
  'com.meridian.r26.buyer_committee_org_chart_champion_risk_detector.v1';

export const StakeholderNodeSchema = z.object({
  stakeholderId: z.string().min(2).max(120),
  name: z.string().min(1).max(160),
  title: z.string().min(1).max(160),
  buyingRole: z.enum([
    'ECONOMIC_BUYER',
    'CHAMPION',
    'TECHNICAL_EVALUATOR',
    'BLOCKER',
    'LEGAL_PROCUREMENT',
  ]),
  engagementScore: z.number().min(0).max(100),
  emailBounced: z.boolean().default(false),
  titleStaleDays: z.number().int().min(0).default(0),
});

export const ReportingEdgeSchema = z.object({
  managerStakeholderId: z.string().min(2).max(120),
  directReportStakeholderId: z.string().min(2).max(120),
});

export const CreateBuyerCommitteeSchema = z.object({
  accountId: z.string().min(2).max(120),
  opportunityId: z.string().min(2).max(120),
  stakeholders: z.array(StakeholderNodeSchema).min(1).max(100),
  reportingEdges: z.array(ReportingEdgeSchema).default([]),
});

export const UpdateBuyerCommitteeSchema = z.object({
  expectedVersion: z.number().int().min(1),
  stakeholders: z.array(StakeholderNodeSchema).min(1).max(100).optional(),
  reportingEdges: z.array(ReportingEdgeSchema).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F51DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type StakeholderNode = z.infer<typeof StakeholderNodeSchema>;
export type ReportingEdge = z.infer<typeof ReportingEdgeSchema>;
export type CreateBuyerCommitteeInput = z.infer<
  typeof CreateBuyerCommitteeSchema
>;
export type UpdateBuyerCommitteeInput = z.infer<
  typeof UpdateBuyerCommitteeSchema
>;
