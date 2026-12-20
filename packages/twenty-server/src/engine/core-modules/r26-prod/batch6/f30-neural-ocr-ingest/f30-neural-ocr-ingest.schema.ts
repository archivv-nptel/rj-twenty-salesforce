import { z } from 'zod';

export const F30_EVENT_TYPE =
  'com.meridian.r26.r34_neural_ocr_r43_attachment_ingestion.v1' as const;

export const F30_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/r34-neural-ocr-r43-attachment-ingestion' as const;

export const F30_ALIAS_ROUTE = 'api/v2/r26/f30/neural-ocr-ingest' as const;

export const F30_CPU_FAST_PATH_SLA_MS_PER_PAGE = 180;

export const WordBoundingBoxSchema = z.object({
  page: z.number().int().min(1).max(2000),
  text: z.string().min(1).max(256),
  confidence: z.number().min(0).max(1),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().positive().max(1),
  height: z.number().positive().max(1),
});

export const ExtractedTableSchema = z.object({
  page: z.number().int().min(1).max(2000),
  title: z.string().max(120).optional(),
  headers: z.array(z.string().min(1).max(120)).min(1).max(30),
  rows: z.array(z.array(z.string().max(500)).min(1).max(30)).max(200),
});

export const CreateOcrExtractionJobSchema = z.object({
  attachmentName: z.string().min(1).max(255),
  mimeType: z.enum([
    'application/pdf',
    'image/png',
    'image/jpeg',
    'image/tiff',
    'image/webp',
  ]),
  pageCount: z.number().int().min(1).max(500),
  attachmentContentBase64: z.string().min(4).max(200_000),
  words: z.array(WordBoundingBoxSchema).min(1).max(2000),
  tables: z.array(ExtractedTableSchema).max(50).default([]),
  slaBudgetMsPerPage: z
    .number()
    .positive()
    .max(5000)
    .default(F30_CPU_FAST_PATH_SLA_MS_PER_PAGE),
});

export const UpdateOcrExtractionJobSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reviewStatus: z
    .enum(['AUTO_ACCEPTED', 'NEEDS_REVIEW', 'VERIFIED', 'REJECTED'])
    .optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F30DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type WordBoundingBox = z.infer<typeof WordBoundingBoxSchema>;
export type ExtractedTable = z.infer<typeof ExtractedTableSchema>;
export type CreateOcrExtractionJobInput = z.infer<
  typeof CreateOcrExtractionJobSchema
>;
export type UpdateOcrExtractionJobInput = z.infer<
  typeof UpdateOcrExtractionJobSchema
>;
