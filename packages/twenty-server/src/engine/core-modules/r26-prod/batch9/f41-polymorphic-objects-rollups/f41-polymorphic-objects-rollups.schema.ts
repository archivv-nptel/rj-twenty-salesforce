import { z } from 'zod';

export const F41_EVENT_TYPE =
  'com.meridian.r26.polymorphic_custom_objects_computed_rollup_fields.v1' as const;

export const F41_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/polymorphic-custom-objects-computed-rollup-fields' as const;

export const F41_ALIAS_ROUTE =
  'api/v2/r26/f41/polymorphic-objects-rollups' as const;

export const F41_ROLLUP_SLA_MS = 80;

export const RollupFieldDefinitionSchema = z.object({
  fieldApiName: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z][a-zA-Z0-9_]*$/, 'Invalid field API name'),
  sourceRelation: z.string().min(2).max(64),
  aggregation: z.enum(['SUM', 'AVG', 'MIN', 'MAX', 'COUNT']),
  sampleValues: z.array(z.number().finite()).max(500).default([]),
});

export const CreatePolymorphicObjectSchema = z.object({
  objectApiName: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z][a-zA-Z0-9_]*$/, 'Invalid object API name'),
  polymorphicTargets: z.array(z.string().min(2).max(64)).min(1).max(16),
  rollups: z.array(RollupFieldDefinitionSchema).min(1).max(24),
  onlineTriggerMode: z.boolean().default(true),
  measuredRollupMs: z.number().positive().max(10000).default(24),
  slaRollupMs: z.number().positive().max(5000).default(F41_ROLLUP_SLA_MS),
});

export const UpdatePolymorphicObjectSchema = z.object({
  expectedVersion: z.number().int().min(1),
  polymorphicTargets: z
    .array(z.string().min(2).max(64))
    .min(1)
    .max(16)
    .optional(),
  rollups: z.array(RollupFieldDefinitionSchema).min(1).max(24).optional(),
  measuredRollupMs: z.number().positive().max(10000).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F41DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type RollupFieldDefinition = z.infer<typeof RollupFieldDefinitionSchema>;
export type CreatePolymorphicObjectInput = z.infer<
  typeof CreatePolymorphicObjectSchema
>;
export type UpdatePolymorphicObjectInput = z.infer<
  typeof UpdatePolymorphicObjectSchema
>;
