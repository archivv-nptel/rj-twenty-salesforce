import { z } from 'zod';

export const BillingProviderSchema = z.enum(['R20_BILLING', 'STRIPE']);
export type BillingProvider = z.infer<typeof BillingProviderSchema>;

export const SignProviderSchema = z.enum(['R33_ESIGN', 'DOCUSIGN']);
export type SignProvider = z.infer<typeof SignProviderSchema>;

export const DealToCashSyncStatusSchema = z.enum([
  'PENDING',
  'ACTIVE',
  'DEGRADED',
  'COMPLETED',
  'FAILED',
]);
export type DealToCashSyncStatus = z.infer<typeof DealToCashSyncStatusSchema>;

export const DealToCashLineItemSchema = z.object({
  sku: z.string().trim().min(1, 'sku is required').max(64),
  description: z.string().trim().min(1).max(256).optional(),
  quantity: z
    .number()
    .int()
    .min(1, 'quantity must be at least 1')
    .max(1_000_000),
  unitPriceCents: z
    .number()
    .int()
    .min(0, 'unitPriceCents must be non-negative')
    .max(1_000_000_000),
});
export type DealToCashLineItem = z.infer<typeof DealToCashLineItemSchema>;

export const CreateDealToCashSyncSchema = z.object({
  dealId: z.string().trim().min(1, 'dealId is required').max(128),
  billingProvider: BillingProviderSchema,
  signProvider: SignProviderSchema,
  lineItems: z
    .array(DealToCashLineItemSchema)
    .min(1, 'at least one line item is required')
    .max(5_000),
  currency: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/, 'currency must be a 3-character ISO-4217 code')
    .transform((value) => value.toUpperCase()),
  taxRateBps: z.number().int().min(0).max(5_000).default(825),
  backpressureBatchSize: z
    .number()
    .int()
    .min(1, 'backpressureBatchSize must be between 1 and 500')
    .max(500, 'backpressureBatchSize must be between 1 and 500')
    .default(50),
  idempotencyKey: z.string().trim().min(1).max(256).optional(),
  signerEmail: z.string().trim().email().max(254).optional(),
  stageNote: z.preprocess(
    (value) =>
      value === null || (typeof value === 'string' && !value.trim())
        ? undefined
        : value,
    z.string().trim().min(1).max(500).optional(),
  ),
});
export type CreateDealToCashSyncInput = z.infer<
  typeof CreateDealToCashSyncSchema
>;

export const UpdateDealToCashSyncSchema = z.object({
  expectedVersion: z
    .number()
    .int()
    .min(1, 'expectedVersion must be an integer >= 1'),
  status: DealToCashSyncStatusSchema.exclude(['COMPLETED']).optional(),
  lineItems: z.array(DealToCashLineItemSchema).min(1).max(5_000).optional(),
  taxRateBps: z.number().int().min(0).max(5_000).optional(),
  backpressureBatchSize: z.number().int().min(1).max(500).optional(),
  stageNote: z.preprocess(
    (value) =>
      value === null || (typeof value === 'string' && !value.trim())
        ? undefined
        : value,
    z.string().trim().min(1).max(500).optional(),
  ),
});
export type UpdateDealToCashSyncInput = z.infer<
  typeof UpdateDealToCashSyncSchema
>;

export const DegradedModeToggleSchema = z.object({
  degraded: z.boolean(),
});
export type DegradedModeToggleInput = z.infer<typeof DegradedModeToggleSchema>;
