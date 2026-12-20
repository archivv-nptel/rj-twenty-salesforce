import { z } from 'zod';

export const F57_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/one-click-quote-r33-esign-r20-invoice-pipeline';
export const F57_ALIAS_ROUTE = 'api/v2/r26/f57/quote-esign-invoice';
export const F57_EVENT_TYPE =
  'com.meridian.r26.one_click_quote_r33_esign_r20_invoice_pipeline.v1';

export const QuoteLineItemSchema = z.object({
  sku: z.string().min(1).max(80),
  description: z.string().min(1).max(240),
  quantity: z.number().int().min(1),
  unitPriceCents: z.number().int().min(0),
});

export const CreateQuoteEsignInvoiceSchema = z.object({
  quoteId: z.string().min(2).max(120),
  accountId: z.string().min(2).max(120),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter uppercase ISO code')
    .default('USD'),
  lineItems: z.array(QuoteLineItemSchema).min(1).max(100),
  r33EnvelopeId: z.string().min(2).max(120),
  signerEmail: z.string().email().max(254),
  signedAtIso: z.string().min(10).max(64),
  r20CustomerId: z.string().min(2).max(120),
  simulateOutboxFailure: z.boolean().optional().default(false),
  slaBudgetMs: z.number().int().min(100).max(30_000).default(10_000),
});

export const UpdateQuoteEsignInvoiceSchema = z.object({
  expectedVersion: z.number().int().min(1),
  retryDlq: z.boolean().optional(),
  r20InvoiceRef: z.string().min(1).max(120).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F57DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type QuoteLineItem = z.infer<typeof QuoteLineItemSchema>;
export type CreateQuoteEsignInvoiceInput = z.infer<
  typeof CreateQuoteEsignInvoiceSchema
>;
export type UpdateQuoteEsignInvoiceInput = z.infer<
  typeof UpdateQuoteEsignInvoiceSchema
>;
