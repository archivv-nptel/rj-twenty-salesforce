import { z } from 'zod';

export const F14IndexedDocumentSchema = z.object({
  recordId: z.string().min(1).max(128),
  objectType: z.enum(['account', 'contact', 'opportunity', 'activity', 'note']),
  title: z.string().min(1).max(256),
  bm25Score: z.number().min(0).max(1000),
  embedding: z.array(z.number().finite()).min(2).max(1536),
  deleted: z.boolean().default(false),
});

export const CreateSearchAdapterRunSchema = z.object({
  idempotencyKey: z.string().min(4).max(256).optional(),
  queryText: z.string().min(1).max(512),
  queryEmbedding: z.array(z.number().finite()).min(2).max(1536),
  documents: z.array(F14IndexedDocumentSchema).min(1).max(500),
  syncCursor: z.string().min(1).max(256),
  deletedCount: z.number().int().min(0).default(0),
  rrfK: z.number().int().min(1).max(200).default(60),
  topK: z.number().int().min(1).max(100).default(20),
  slaBudgetMs: z.number().min(1).max(5000).default(45),
});

export const UpdateSearchAdapterRunSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
  queryText: z.string().min(1).max(512).optional(),
  queryEmbedding: z.array(z.number().finite()).min(2).max(1536).optional(),
  documents: z.array(F14IndexedDocumentSchema).min(1).max(500).optional(),
  syncCursor: z.string().min(1).max(256).optional(),
  deletedCount: z.number().int().min(0).optional(),
  rrfK: z.number().int().min(1).max(200).optional(),
  topK: z.number().int().min(1).max(100).optional(),
  slaBudgetMs: z.number().min(1).max(5000).optional(),
});

export const F14DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type F14IndexedDocument = z.infer<typeof F14IndexedDocumentSchema>;
export type CreateSearchAdapterRunInput = z.infer<
  typeof CreateSearchAdapterRunSchema
>;
export type UpdateSearchAdapterRunInput = z.infer<
  typeof UpdateSearchAdapterRunSchema
>;
