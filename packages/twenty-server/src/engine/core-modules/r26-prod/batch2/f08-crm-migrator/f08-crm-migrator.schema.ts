import { z } from 'zod';

export const SourceCrmProviderSchema = z.enum(['salesforce', 'hubspot']);

export const AbiLensVersionSchema = z.enum([
  'sf-v58-to-twenty-v2',
  'hs-v3-to-twenty-v2',
]);

export const FieldCoercionTypeSchema = z.enum([
  'string',
  'number',
  'boolean',
  'iso_date',
  'currency_micros',
  'email',
  'enum',
]);

export const IsolateCapabilitySchema = z.enum([
  'crm:read',
  'abi:transform',
  'checksum:verify',
  'twenty:write',
]);

export const MigrationObjectNodeSchema = z.object({
  id: z.string().min(1).max(128),
  sourceObject: z.string().min(1).max(128),
  targetObject: z.string().min(1).max(128),
});

export const MigrationDependencyEdgeSchema = z.object({
  from: z.string().min(1).max(128),
  to: z.string().min(1).max(128),
});

export const FieldMappingRuleSchema = z.object({
  sourceField: z.string().min(1).max(128),
  targetField: z.string().min(1).max(128),
  coercion: FieldCoercionTypeSchema.default('string'),
  required: z.boolean().default(false),
  maxLength: z.number().int().min(1).max(65535).optional(),
  allowedValues: z.array(z.string().min(1).max(128)).optional(),
});

export const SourceCrmRecordSchema = z.object({
  externalId: z.string().min(1).max(128),
  objectType: z.string().min(1).max(128),
  fields: z.record(z.string(), z.unknown()),
});

export const CreateCrmMigrationSchema = z.object({
  migrationName: z.string().min(2).max(160),
  sourceProvider: SourceCrmProviderSchema,
  abiLens: AbiLensVersionSchema,
  isolateCapabilities: z
    .array(IsolateCapabilitySchema)
    .min(1)
    .default(['crm:read', 'abi:transform', 'checksum:verify', 'twenty:write']),
  objects: z.array(MigrationObjectNodeSchema).min(1).max(100),
  dependencies: z.array(MigrationDependencyEdgeSchema).default([]),
  fieldMappings: z.array(FieldMappingRuleSchema).default([]),
  records: z.array(SourceCrmRecordSchema).min(1).max(500),
  idempotencyKey: z.string().min(4).max(256).optional(),
});

export const UpdateCrmMigrationSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
  migrationName: z.string().min(2).max(160).optional(),
  objects: z.array(MigrationObjectNodeSchema).min(1).max(100).optional(),
  dependencies: z.array(MigrationDependencyEdgeSchema).optional(),
  fieldMappings: z.array(FieldMappingRuleSchema).optional(),
  records: z.array(SourceCrmRecordSchema).min(1).max(500).optional(),
});

export const F08DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type SourceCrmProvider = z.infer<typeof SourceCrmProviderSchema>;
export type AbiLensVersion = z.infer<typeof AbiLensVersionSchema>;
export type FieldCoercionType = z.infer<typeof FieldCoercionTypeSchema>;
export type IsolateCapability = z.infer<typeof IsolateCapabilitySchema>;
export type MigrationObjectNode = z.infer<typeof MigrationObjectNodeSchema>;
export type MigrationDependencyEdge = z.infer<
  typeof MigrationDependencyEdgeSchema
>;
export type FieldMappingRule = z.infer<typeof FieldMappingRuleSchema>;
export type SourceCrmRecord = z.infer<typeof SourceCrmRecordSchema>;
export type CreateCrmMigrationInput = z.infer<typeof CreateCrmMigrationSchema>;
export type UpdateCrmMigrationInput = z.infer<typeof UpdateCrmMigrationSchema>;
