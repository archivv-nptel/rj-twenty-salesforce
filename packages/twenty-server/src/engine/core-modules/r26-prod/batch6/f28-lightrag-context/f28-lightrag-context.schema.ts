import { z } from 'zod';

export const F28_EVENT_TYPE =
  'com.meridian.r26.r42_lightrag_multi_hop_context_enrichment.v1' as const;

export const F28_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/r42-lightrag-multi-hop-context-enrichment' as const;

export const F28_ALIAS_ROUTE = 'api/v2/r26/f28/lightrag-context' as const;

export const F28_TWO_HOP_SLA_MS = 200;

export const F28_HOP_DECAY = {
  0: 1.0,
  1: 0.65,
  2: 0.35,
} as const;

export const LightRagEntitySchema = z.object({
  id: z.string().min(1).max(128),
  label: z.string().min(1).max(200),
  entityType: z.string().min(1).max(64).default('concept'),
  description: z.string().max(4000).default(''),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

export const LightRagEdgeSchema = z.object({
  from: z.string().min(1).max(128),
  to: z.string().min(1).max(128),
  relation: z.string().min(1).max(64).default('related_to'),
  weight: z.number().min(0).max(1).default(1),
});

export const CreateLightRagGraphSchema = z.object({
  graphKey: z
    .string()
    .min(2)
    .max(120)
    .regex(
      /^[a-z0-9][a-z0-9._-]*$/i,
      'graphKey must be alphanumeric with . _ -',
    ),
  description: z.string().max(1000).default(''),
  entities: z.array(LightRagEntitySchema).min(1).max(500),
  edges: z.array(LightRagEdgeSchema).max(2000).default([]),
  slaBudgetMs: z.number().positive().max(5000).default(F28_TWO_HOP_SLA_MS),
});

export const UpdateLightRagGraphSchema = z.object({
  expectedVersion: z.number().int().min(1),
  description: z.string().max(1000).optional(),
  entities: z.array(LightRagEntitySchema).max(500).optional(),
  edges: z.array(LightRagEdgeSchema).max(2000).optional(),
  mergeMode: z.enum(['merge', 'replace']).default('merge'),
  slaBudgetMs: z.number().positive().max(5000).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const QueryLightRagContextSchema = z.object({
  graphId: z.string().uuid(),
  queryText: z.string().min(1).max(2000),
  seedEntityIds: z.array(z.string().min(1).max(128)).min(1).max(50),
  maxResults: z.number().int().min(1).max(100).default(10),
});

export const F28DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type LightRagEntity = z.infer<typeof LightRagEntitySchema>;
export type LightRagEdge = z.infer<typeof LightRagEdgeSchema>;
export type CreateLightRagGraphInput = z.infer<
  typeof CreateLightRagGraphSchema
>;
export type UpdateLightRagGraphInput = z.infer<
  typeof UpdateLightRagGraphSchema
>;
export type QueryLightRagContextInput = z.infer<
  typeof QueryLightRagContextSchema
>;
