import { z } from 'zod';

export const F67_FEATURE_CODE = 'R26-F67' as const;
export const F67_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/customer-success-renewal-playbooks-health-timeline';
export const F67_ALIAS_ROUTE = 'api/v2/r26/f67/cs-renewal-playbooks';
export const F67_EVENT_TYPE =
  'com.meridian.r26.customer_success_renewal_playbooks_health_timeline.v1';

export const HealthBandSchema = z.enum([
  'HEALTHY',
  'WATCH',
  'AT_RISK',
  'CRITICAL',
]);

export const PlaybookTypeSchema = z.enum([
  'EXEC_SPONSOR_OUTREACH',
  'QBR_RISK_BRIEF',
  'EXPANSION_WORKSHOP',
  'CHURN_SAVE_WAR_ROOM',
  'HEALTHY_RENEWAL_TRACK',
]);

export const CreateCsRenewalPlaybookSchema = z.object({
  accountId: z.string().min(2).max(128),
  accountName: z.string().min(1).max(200).optional(),
  contractId: z.string().min(2).max(128),
  renewalDateIso: z.string().datetime().optional(),
  daysToRenewal: z.number().int().min(0).max(730),
  renewalArrUsd: z.number().positive(),
  r21SupportHealthScore: z.number().min(0).max(100),
  r07ProductUsageScore: z.number().min(0).max(100),
  featureAdoptionPct: z.number().min(0).max(100),
  execSponsorEngagementScore: z.number().min(0).max(100),
  npsScore: z.number().min(-100).max(100),
  sharedAclRoles: z
    .array(z.string().min(2).max(64))
    .min(1)
    .max(20)
    .default(['CSM', 'ACCOUNT_EXECUTIVE']),
  playbooksEngaged: z.boolean().default(true),
  timelineNotes: z.array(z.string().max(500)).max(50).optional().default([]),
});

export const UpdateCsRenewalPlaybookSchema = z.object({
  expectedVersion: z.number().int().min(1),
  accountName: z.string().min(1).max(200).optional(),
  renewalDateIso: z.string().datetime().optional(),
  daysToRenewal: z.number().int().min(0).max(730).optional(),
  renewalArrUsd: z.number().positive().optional(),
  r21SupportHealthScore: z.number().min(0).max(100).optional(),
  r07ProductUsageScore: z.number().min(0).max(100).optional(),
  featureAdoptionPct: z.number().min(0).max(100).optional(),
  execSponsorEngagementScore: z.number().min(0).max(100).optional(),
  npsScore: z.number().min(-100).max(100).optional(),
  sharedAclRoles: z.array(z.string().min(2).max(64)).min(1).max(20).optional(),
  playbooksEngaged: z.boolean().optional(),
  timelineNotes: z.array(z.string().max(500)).max(50).optional(),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
});

export const F67DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type HealthBand = z.infer<typeof HealthBandSchema>;
export type PlaybookType = z.infer<typeof PlaybookTypeSchema>;
export type CreateCsRenewalPlaybookInput = z.infer<
  typeof CreateCsRenewalPlaybookSchema
>;
export type UpdateCsRenewalPlaybookInput = z.infer<
  typeof UpdateCsRenewalPlaybookSchema
>;
