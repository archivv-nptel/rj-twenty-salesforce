import { z } from 'zod';
export const F55_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/native-cpq-quote-builder-product-catalog-pricer';
export const F55_ALIAS_ROUTE = 'api/v2/r26/f55/cpq-quote-pricer';
export const F55_EVENT_TYPE =
  'com.meridian.r26.native_cpq_quote_builder_product_catalog_pricer.v1';
export const F55_MAX_SELF_SERVE_DISCOUNT_PCT = 20;

export const PriceTierSchema = z.object({
  upToUnits: z.number().int().min(1).nullable(),
  unitPriceCents: z.number().int().min(0),
});

export const QuoteLineItemSchema = z.object({
  sku: z.string().trim().toUpperCase().min(2).max(64),
  productName: z.string().min(1).max(160),
  pricingModel: z.enum(['FLAT', 'VOLUME', 'GRADUATED']),
  quantity: z.number().int().min(1).max(1_000_000),
  termMonths: z.number().int().min(1).max(60),
  discountPct: z.number().multipleOf(0.01).min(0).max(50).default(0),
  tiers: z.array(PriceTierSchema).min(1).max(10),
});

export const CreateCpqQuoteSchema = z.object({
  opportunityId: z.string().min(2).max(120),
  pricebookVersion: z.string().trim().min(2).max(64),
  currency: z.enum(['USD', 'EUR', 'GBP', 'INR']).default('USD'),
  lineItems: z.array(QuoteLineItemSchema).min(1).max(50),
});

export const UpdateCpqQuoteSchema = z.object({
  approvalDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  pricebookVersion: z.string().trim().min(2).max(64).optional(),
  expectedVersion: z.number().int().min(1),
  lineItems: z.array(QuoteLineItemSchema).min(1).max(50).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F55DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type PriceTier = z.infer<typeof PriceTierSchema>;
export type QuoteLineItem = z.infer<typeof QuoteLineItemSchema>;
export type CreateCpqQuoteInput = z.infer<typeof CreateCpqQuoteSchema>;
export type UpdateCpqQuoteInput = z.infer<typeof UpdateCpqQuoteSchema>;

export const PricebookKeySchema = CreateCpqQuoteSchema.pick({
  pricebookVersion: true,
  currency: true,
});
export const ProductSchema = QuoteLineItemSchema.pick({
  sku: true,
  productName: true,
  pricingModel: true,
  tiers: true,
});
export const PricebookSchema = PricebookKeySchema.extend({
  products: z.array(ProductSchema).min(1).max(500),
});
export type Pricebook = z.infer<typeof PricebookSchema>;
