import { z } from 'zod';

export const F60_FEATURE_CODE = 'R26-F60' as const;
export const F60_EVENT_TYPE =
  'com.meridian.r26.r18_instant_lead_to_rep_speed_to_lead_router.v1' as const;
export const F60_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/r18-instant-lead-to-rep-speed-to-lead-router' as const;
export const F60_ALIAS_ROUTE = 'api/v2/r26/f60/speed-to-lead-router' as const;
export const F60_RESOLVE_SLA_MS = 120 as const;

export const RepPoolCandidateSchema = z.object({
  repId: z.string().min(2).max(120),
  region: z.string().min(2).max(40),
  weight: z.number().int().min(1).max(100).default(1),
  activeLeadCount: z.number().int().min(0).max(10000).default(0),
  maxDailyCap: z.number().int().min(1).max(10000).default(50),
  available: z.boolean().default(true),
});

export const CreateSpeedToLeadRouterSchema = z.object({
  leadId: z.string().min(2).max(120),
  leadEmail: z.string().email(),
  companyDomain: z.string().min(3).max(160),
  region: z.string().min(2).max(40),
  icpFitScore: z.number().min(0).max(100),
  matchedAccountOwnerId: z.string().min(2).max(120).optional(),
  cacheFresh: z.boolean().default(true),
  repPool: z.array(RepPoolCandidateSchema).min(1).max(100),
  slaBudgetMs: z.number().int().min(10).max(5000).default(F60_RESOLVE_SLA_MS),
});

export const UpdateSpeedToLeadRouterSchema = z.object({
  expectedVersion: z.number().int().min(1),
  matchedAccountOwnerId: z.string().min(2).max(120).optional(),
  icpFitScore: z.number().min(0).max(100).optional(),
  repPool: z.array(RepPoolCandidateSchema).min(1).max(100).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F60DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type RepPoolCandidate = z.infer<typeof RepPoolCandidateSchema>;
export type CreateSpeedToLeadRouterInput = z.infer<
  typeof CreateSpeedToLeadRouterSchema
>;
export type UpdateSpeedToLeadRouterInput = z.infer<
  typeof UpdateSpeedToLeadRouterSchema
>;
export type F60DegradedModeInput = z.infer<typeof F60DegradedModeSchema>;
