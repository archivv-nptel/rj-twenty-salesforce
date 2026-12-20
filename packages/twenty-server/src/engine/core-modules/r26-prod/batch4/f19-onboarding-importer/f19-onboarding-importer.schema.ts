import { z } from 'zod';

export const OnboardingStateSchema = z.enum([
  'TEMPLATE_SELECTED',
  'FIELD_MAPPING',
  'DRY_RUN_VALIDATED',
  'IMPORTED',
  'FAILED',
]);

export const TemplateIdSchema = z.enum([
  'b2b-saas-crm',
  'real-estate-pipeline',
  'recruiting-ats',
  'agency-client-ops',
]);

export const ImportCellValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

export const ImportRowSchema = z.record(z.string(), ImportCellValueSchema);

export const CreateOnboardingImportSchema = z.object({
  templateId: TemplateIdSchema,
  importName: z.string().min(2).max(160),
  sourceColumns: z.array(z.string().min(1).max(128)).min(1).max(128),
  fieldMappings: z
    .record(z.string().min(1).max(128), z.string().min(1).max(128))
    .default({}),
  sampleRows: z.array(ImportRowSchema).max(500).default([]),
  dedupeKeyField: z.string().min(1).max(64).default('email'),
  correlationId: z.string().min(2).max(128).optional(),
  idempotencyKey: z.string().min(4).max(256).optional(),
});

export const UpdateOnboardingImportSchema = z.object({
  expectedVersion: z.number().int().min(1),
  importName: z.string().min(2).max(160).optional(),
  onboardingState: OnboardingStateSchema.optional(),
  sourceColumns: z.array(z.string().min(1).max(128)).min(1).max(128).optional(),
  fieldMappings: z
    .record(z.string().min(1).max(128), z.string().min(1).max(128))
    .optional(),
  sampleRows: z.array(ImportRowSchema).max(500).optional(),
  dedupeKeyField: z.string().min(1).max(64).optional(),
  failureReason: z.string().min(1).max(256).optional(),
});

export const F19DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type OnboardingState = z.infer<typeof OnboardingStateSchema>;
export type TemplateId = z.infer<typeof TemplateIdSchema>;
export type ImportCellValue = z.infer<typeof ImportCellValueSchema>;
export type ImportRow = z.infer<typeof ImportRowSchema>;
export type CreateOnboardingImportInput = z.infer<
  typeof CreateOnboardingImportSchema
>;
export type UpdateOnboardingImportInput = z.infer<
  typeof UpdateOnboardingImportSchema
>;
