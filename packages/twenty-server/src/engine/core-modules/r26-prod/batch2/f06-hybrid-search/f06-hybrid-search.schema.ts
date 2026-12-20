import { z } from 'zod';

export const F06FilterPredicateSchema = z.object({
  field: z.string().min(1).max(64),
  operator: z.enum(['eq', 'in', 'gte', 'lte', 'prefix']),
  value: z.union([
    z.string().max(256),
    z.number(),
    z.boolean(),
    z.array(z.string().max(128)).min(1).max(50),
  ]),
  estimatedSelectivity: z.number().min(0.001).max(1).default(0.25),
});

export const F06CandidateDocumentSchema = z.object({
  recordId: z.string().min(1).max(128),
  objectType: z.enum(['account', 'contact', 'opportunity', 'activity', 'note']),
  title: z.string().min(1).max(256),
  bm25Score: z.number().min(0).max(100),
  vectorScore: z.number().min(0).max(1),
  rebacBitIndex: z.number().int().min(0).max(1023),
  attributes: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .default({}),
});

export const CreateHybridSearchSchema = z.object({
  idempotencyKey: z.string().min(4).max(256).optional(),
  queryText: z.string().min(1).max(512),
  objectTypes: z
    .array(z.enum(['account', 'contact', 'opportunity', 'activity', 'note']))
    .min(1)
    .max(5),
  filters: z.array(F06FilterPredicateSchema).max(20).default([]),
  rrfK: z.number().int().min(1).max(200).default(60),
  topK: z.number().int().min(1).max(100).default(20),
  /**
   * R22 pre-filter authorization bitmap: sorted list of allowed bit positions
   * representing records the caller is permitted to read under ReBAC.
   */
  allowedRebacBits: z.array(z.number().int().min(0).max(1023)).max(1024),
  candidates: z.array(F06CandidateDocumentSchema).min(1).max(200),
  sloBudgetMs: z.number().int().min(50).max(5000).default(250),
});

export const UpdateHybridSearchSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
  queryText: z.string().min(1).max(512).optional(),
  rrfK: z.number().int().min(1).max(200).optional(),
  topK: z.number().int().min(1).max(100).optional(),
  filters: z.array(F06FilterPredicateSchema).max(20).optional(),
  allowedRebacBits: z
    .array(z.number().int().min(0).max(1023))
    .max(1024)
    .optional(),
  candidates: z.array(F06CandidateDocumentSchema).min(1).max(200).optional(),
});

export const F06DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type CreateHybridSearchInput = z.infer<typeof CreateHybridSearchSchema>;
export type UpdateHybridSearchInput = z.infer<typeof UpdateHybridSearchSchema>;
export type F06CandidateDocument = z.infer<typeof F06CandidateDocumentSchema>;
export type F06FilterPredicate = z.infer<typeof F06FilterPredicateSchema>;
