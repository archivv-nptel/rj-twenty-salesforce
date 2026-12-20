import { z } from 'zod';

export const TerritoryNodeSchema = z.object({
  id: z.string().min(1).max(128),
  region: z.string().min(1).max(64),
  parentId: z.string().min(1).max(128).nullable().optional(),
  allowedFields: z.array(z.string().min(1).max(128)).min(1),
  deniedFields: z.array(z.string().min(1).max(128)).default([]),
});

export const TerritoryEdgeSchema = z.object({
  from: z.string().min(1).max(128),
  to: z.string().min(1).max(128),
});

export const CreateTerritoryRebacSchema = z.object({
  policyName: z.string().min(2).max(160),
  objectName: z.string().min(2).max(128),
  zedToken: z.string().min(4).max(256).optional(),
  nodes: z.array(TerritoryNodeSchema).min(1).max(200),
  edges: z.array(TerritoryEdgeSchema).default([]),
  evaluateSubject: z
    .object({
      subjectId: z.string().min(1).max(128),
      territoryId: z.string().min(1).max(128),
      requestedFields: z.array(z.string().min(1).max(128)).min(1),
    })
    .optional(),
  idempotencyKey: z.string().min(4).max(256).optional(),
});

export const UpdateTerritoryRebacSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
  policyName: z.string().min(2).max(160).optional(),
  nodes: z.array(TerritoryNodeSchema).min(1).max(200).optional(),
  edges: z.array(TerritoryEdgeSchema).optional(),
});

export const F01DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type CreateTerritoryRebacInput = z.infer<
  typeof CreateTerritoryRebacSchema
>;
export type UpdateTerritoryRebacInput = z.infer<
  typeof UpdateTerritoryRebacSchema
>;
