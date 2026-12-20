import { z } from 'zod';

export const F65_FEATURE_CODE = 'R26-F65' as const;
export const F65_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/live-r21-support-health-churn-risk-account-sidebar';
export const F65_ALIAS_ROUTE = 'api/v2/r26/f65/support-health-sidebar';
export const F65_EVENT_TYPE =
  'com.meridian.r26.live_r21_support_health_churn_risk_account_sidebar.v1';

export const SupportTicketSnapshotSchema = z.object({
  ticketId: z.string().min(2).max(128),
  severity: z.enum(['P0', 'P1', 'P2', 'P3']),
  status: z.enum(['OPEN', 'ESCALATED', 'PENDING_CUSTOMER', 'RESOLVED']),
  ageHours: z.number().min(0).max(8760),
  slaBreached: z.boolean().default(false),
});

export const CreateSupportHealthSidebarSchema = z.object({
  accountId: z.string().min(2).max(128),
  r21OrgId: z.string().min(2).max(128),
  renewalDateIso: z.string().datetime().optional(),
  arrCents: z.number().int().nonnegative(),
  csatScore: z.number().min(1).max(5).default(4.2),
  slaBudgetMs: z.number().int().positive().max(5000).default(150),
  tickets: z.array(SupportTicketSnapshotSchema).max(200),
});

export const UpdateSupportHealthSidebarSchema = z.object({
  expectedVersion: z.number().int().min(1),
  csatScore: z.number().min(1).max(5).optional(),
  tickets: z.array(SupportTicketSnapshotSchema).max(200).optional(),
  status: z.enum(['ACTIVE', 'COMPLETED', 'FAILED', 'DEGRADED']).optional(),
});

export const F65DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type SupportTicketSnapshot = z.infer<typeof SupportTicketSnapshotSchema>;
export type CreateSupportHealthSidebarInput = z.infer<
  typeof CreateSupportHealthSidebarSchema
>;
export type UpdateSupportHealthSidebarInput = z.infer<
  typeof UpdateSupportHealthSidebarSchema
>;
