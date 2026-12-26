import { z } from 'zod';
export const FxSplitRoleSchema = z.enum(['AE', 'SE', 'SDR', 'OVERLAY']);

export const FxRateSourceSchema = z.enum(['ECB', 'FED', 'LOCKED_CLOSE_DATE']);

export const FxSplitStatusSchema = z.enum([
  'ACTIVE',
  'DEGRADED',
  'COMPLETED',
  'FAILED',
]);

export const FxSplitItemSchema = z.object({
  repId: z.string().trim().min(1).max(128),
  role: FxSplitRoleSchema,
  creditPct: z.number().min(0.01).max(100),
});

export const CreateFxSplitCreditSchema = z.object({
  dealId: z.string().trim().min(1).max(128),
  sourceCurrency: z
    .string()
    .trim()
    .regex(/^[a-zA-Z]{3}$/),
  baseCurrency: z
    .string()
    .trim()
    .regex(/^[a-zA-Z]{3}$/)
    .default('USD'),
  amountSource: z.number().positive(),
  lockedFxRate: z.number().positive(),
  fxRateDate: z.iso.date(),
  fxRateSource: FxRateSourceSchema.default('LOCKED_CLOSE_DATE'),
  splits: z.array(FxSplitItemSchema).min(1).max(20),
});

export const UpdateFxSplitCreditSchema = z.object({
  reopen: z.boolean().optional(),
  fxRateDate: z.iso.date().optional(),
  fxRateSource: FxRateSourceSchema.optional(),
  expectedVersion: z.number().int().min(1),
  splits: z.array(FxSplitItemSchema).min(1).max(20).optional(),
  lockedFxRate: z.number().positive().optional(),
  status: FxSplitStatusSchema.optional(),
});

export const F47DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type FxSplitRole = z.infer<typeof FxSplitRoleSchema>;
export type FxRateSource = z.infer<typeof FxRateSourceSchema>;
export type FxSplitStatus = z.infer<typeof FxSplitStatusSchema>;
export type FxSplitItemInput = z.infer<typeof FxSplitItemSchema>;
export type CreateFxSplitCreditInput = z.infer<
  typeof CreateFxSplitCreditSchema
>;
export type UpdateFxSplitCreditInput = z.infer<
  typeof UpdateFxSplitCreditSchema
>;
export type F47DegradedModeInput = z.infer<typeof F47DegradedModeSchema>;
