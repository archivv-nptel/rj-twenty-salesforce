import { z } from 'zod';

export const RebacTupleSchema = z.object({
  objectType: z.string().min(1).max(64),
  objectId: z.string().min(1).max(128),
  relation: z.string().min(1).max(64),
  subjectType: z.string().min(1).max(64),
  subjectId: z.string().min(1).max(128),
  subjectRelation: z.string().min(1).max(64).optional(),
  tenantId: z.string().min(1).max(128),
  subjectTenantId: z.string().min(1).max(128).optional(),
});

export const RebacNamespaceRuleSchema = z.object({
  from: z.string().min(1).max(256),
  to: z.string().min(1).max(256),
  tenantId: z.string().min(1).max(128),
  description: z.string().max(256).optional(),
});

export const CheckRebacPermissionSchema = z.object({
  objectType: z.string().min(1).max(64),
  objectId: z.string().min(1).max(128),
  relation: z.string().min(1).max(64),
  subjectType: z.string().min(1).max(64),
  subjectId: z.string().min(1).max(128),
  subjectTenantId: z.string().min(1).max(128).optional(),
});

export const CreateRebacIsolationSchema = z.object({
  policyName: z.string().min(2).max(160),
  namespace: z.string().min(2).max(128),
  tuples: z.array(RebacTupleSchema).min(1).max(500),
  namespaceRules: z.array(RebacNamespaceRuleSchema).max(500).default([]),
  checkPermission: CheckRebacPermissionSchema.optional(),
  idempotencyKey: z.string().min(4).max(256).optional(),
});

export const UpdateRebacIsolationSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
  policyName: z.string().min(2).max(160).optional(),
  namespace: z.string().min(2).max(128).optional(),
  tuples: z.array(RebacTupleSchema).min(1).max(500).optional(),
  namespaceRules: z.array(RebacNamespaceRuleSchema).max(500).optional(),
  checkPermission: CheckRebacPermissionSchema.optional(),
});

export const F09DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type RebacTupleInput = z.infer<typeof RebacTupleSchema>;
export type RebacNamespaceRuleInput = z.infer<typeof RebacNamespaceRuleSchema>;
export type CheckRebacPermissionInput = z.infer<
  typeof CheckRebacPermissionSchema
>;
export type CreateRebacIsolationInput = z.infer<
  typeof CreateRebacIsolationSchema
>;
export type UpdateRebacIsolationInput = z.infer<
  typeof UpdateRebacIsolationSchema
>;
