import { z } from 'zod';

export const F44_SANDBOX_CLONE_SLA_SECONDS = 30;

export const SandboxSchemaChangeSchema = z.object({
  objectName: z.string().min(1).max(128),
  fieldName: z.string().min(1).max(128),
  operation: z.enum(['ADD', 'MODIFY', 'DROP']),
  breaking: z.boolean(),
});

export const SandboxPromotionStateSchema = z.enum([
  'DRAFT',
  'DRY_RUN_PASSED',
  'PROMOTED',
  'ROLLED_BACK',
]);

export const CreateSandboxPromotionSchema = z.object({
  sandboxName: z
    .string()
    .min(2)
    .max(128)
    .regex(
      /^[a-z0-9-]+$/i,
      'sandboxName must contain only alphanumeric characters and hyphens',
    ),
  sourceSchemaVersion: z.string().min(1).max(64),
  targetSchemaVersion: z.string().min(1).max(64),
  anonymizePii: z.boolean().default(true),
  schemaChanges: z.array(SandboxSchemaChangeSchema).min(1).max(100),
  allowBreakingChanges: z.boolean().default(false),
  measuredCloneSeconds: z.number().positive().max(300).default(14),
  slaCloneSeconds: z
    .number()
    .positive()
    .max(300)
    .default(F44_SANDBOX_CLONE_SLA_SECONDS),
});

export const UpdateSandboxPromotionSchema = z.object({
  expectedVersion: z.number().int().min(1),
  promotionState: SandboxPromotionStateSchema.optional(),
  measuredCloneSeconds: z.number().positive().max(300).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F44DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type SandboxSchemaChangeInput = z.infer<
  typeof SandboxSchemaChangeSchema
>;
export type SandboxPromotionState = z.infer<typeof SandboxPromotionStateSchema>;
export type CreateSandboxPromotionInput = z.infer<
  typeof CreateSandboxPromotionSchema
>;
export type UpdateSandboxPromotionInput = z.infer<
  typeof UpdateSandboxPromotionSchema
>;
export type F44DegradedModeInput = z.infer<typeof F44DegradedModeSchema>;
