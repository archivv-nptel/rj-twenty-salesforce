import { z } from 'zod';

export const F40_EVENT_TYPE =
  'com.meridian.r26.final_platform_integration_p1_meridian_revenue_o.v1' as const;

export const F40_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/final-platform-integration' as const;

export const F40_ALIAS_ROUTE =
  'api/v2/r26/f40/final-platform-integration' as const;

export const F40_HOP_OVERHEAD_SLA_MS = 25;
export const F40_STANDALONE_FALLBACK_SLA_MS = 500;

export const F40_PARTICIPATING_REPOS = [
  'R12',
  'R18',
  'R20',
  'R21',
  'R22',
  'R26',
  'R29',
] as const;

export const WorkflowStageEdgeSchema = z.object({
  from: z.string().min(2).max(32),
  to: z.string().min(2).max(32),
  eventTopic: z.string().min(3).max(128).optional(),
});

export const CreatePlatformBindingSchema = z.object({
  platformId: z.string().min(2).max(64).default('P1_MERIDIAN_REVENUE_OS'),
  bindingStatus: z
    .enum(['ACTIVE', 'STANDALONE_FALLBACK', 'PENDING', 'SUSPENDED'])
    .default('ACTIVE'),
  zedToken: z.string().min(4).max(256),
  participatingRepos: z
    .array(z.enum(F40_PARTICIPATING_REPOS))
    .min(1)
    .max(F40_PARTICIPATING_REPOS.length)
    .default([...F40_PARTICIPATING_REPOS]),
  workflowEdges: z
    .array(WorkflowStageEdgeSchema)
    .max(64)
    .default([
      { from: 'R12', to: 'R29' },
      { from: 'R29', to: 'R26' },
      { from: 'R26', to: 'R18' },
      { from: 'R18', to: 'R20' },
    ]),
  standaloneGuaranteeVerified: z.boolean().default(true),
  measuredHopOverheadMs: z.number().positive().max(5000).default(11),
  slaHopOverheadMs: z
    .number()
    .positive()
    .max(5000)
    .default(F40_HOP_OVERHEAD_SLA_MS),
});

export const UpdatePlatformBindingSchema = z.object({
  expectedVersion: z.number().int().min(1),
  bindingStatus: z
    .enum(['ACTIVE', 'STANDALONE_FALLBACK', 'PENDING', 'SUSPENDED'])
    .optional(),
  zedToken: z.string().min(4).max(256).optional(),
  workflowEdges: z.array(WorkflowStageEdgeSchema).max(64).optional(),
  measuredHopOverheadMs: z.number().positive().max(5000).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F40DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type WorkflowStageEdge = z.infer<typeof WorkflowStageEdgeSchema>;
export type CreatePlatformBindingInput = z.infer<
  typeof CreatePlatformBindingSchema
>;
export type UpdatePlatformBindingInput = z.infer<
  typeof UpdatePlatformBindingSchema
>;
