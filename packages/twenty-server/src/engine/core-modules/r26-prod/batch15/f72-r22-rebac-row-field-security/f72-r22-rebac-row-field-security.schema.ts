import { z } from 'zod';

export const F72_FEATURE_CODE = 'R26-F72' as const;
export const F72_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/granular-r22-rebac-row-field-territory-security';
export const F72_ALIAS_ROUTE = 'api/v2/r26/f72/r22-rebac-row-field-security';
export const F72_EVENT_TYPE =
  'com.meridian.r26.granular_r22_rebac_row_field_territory_security.v1';

export const SENSITIVE_SOC2_HIPAA_FIELDS = [
  'ssn',
  'compensation',
  'salary',
  'taxId',
  'medicalNotes',
  'bankAccount',
] as const;

export const R22RelationSchema = z.enum([
  'viewer',
  'editor',
  'owner',
  'admin',
  'territory_admin',
  'field_unmask',
  'compliance_auditor',
]);

export const SecurityRowInputSchema = z.object({
  rowId: z.string().min(1).max(128),
  territoryPath: z
    .string()
    .min(1)
    .max(256)
    .regex(
      /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/,
      'territoryPath must be slash-delimited segments (e.g. NA/US/WEST)',
    ),
  fields: z.record(
    z.string().min(1).max(64),
    z.union([z.string(), z.number(), z.boolean(), z.null()]),
  ),
});

const edges = z
  .array(
    z.object({
      parent: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
      child: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    }),
  )
  .max(256)
  .optional();

export const CreateR22RebacPolicySchema = z.object({
  policyName: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-zA-Z0-9_]+$/, 'policyName must be alphanumeric/underscore'),
  tableName: z
    .string()
    .min(2)
    .max(64)
    .regex(
      /^[a-zA-Z_][a-zA-Z0-9_]*$/,
      'tableName must be a valid SQL identifier',
    ),
  territoryEdges: edges,
  actorRelations: z.array(R22RelationSchema).min(1).max(16),
  actorTerritories: z
    .array(
      z
        .string()
        .min(1)
        .max(256)
        .regex(/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/),
    )
    .min(1)
    .max(32),
  rows: z.array(SecurityRowInputSchema).min(1).max(100),
  enforceStrictMasking: z.boolean().default(true),
  requireTerritoryScope: z.boolean().default(true),
});

export const UpdateR22RebacPolicySchema = z.object({
  expectedVersion: z.number().int().min(1),
  policyName: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-zA-Z0-9_]+$/)
    .optional(),
  tableName: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/)
    .optional(),
  territoryEdges: edges,
  actorRelations: z.array(R22RelationSchema).min(1).max(16).optional(),
  actorTerritories: z
    .array(
      z
        .string()
        .min(1)
        .max(256)
        .regex(/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/),
    )
    .min(1)
    .max(32)
    .optional(),
  rows: z.array(SecurityRowInputSchema).min(1).max(100).optional(),
  enforceStrictMasking: z.boolean().optional(),
  requireTerritoryScope: z.boolean().optional(),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
});

export const F72DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type R22Relation = z.infer<typeof R22RelationSchema>;
export type SecurityRowInput = z.infer<typeof SecurityRowInputSchema>;
export type CreateR22RebacPolicyInput = z.infer<
  typeof CreateR22RebacPolicySchema
>;
export type UpdateR22RebacPolicyInput = z.infer<
  typeof UpdateR22RebacPolicySchema
>;
