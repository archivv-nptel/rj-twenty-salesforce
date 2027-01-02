import { z } from 'zod';

export const F68_FEATURE_CODE = 'R26-F68' as const;
export const F68_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/real-time-fuzzy-deduplication-golden-record-merge';
export const F68_ALIAS_ROUTE = 'api/v2/r26/f68/fuzzy-dedupe-merge';
export const F68_EVENT_TYPE =
  'com.meridian.r26.real_time_fuzzy_deduplication_golden_record_merge.v1';

export const DedupeEntityTypeSchema = z.enum(['COMPANY', 'CONTACT']);

export const DedupeCandidateRecordSchema = z.object({
  recordId: z.string().trim().min(1).max(128),
  name: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .regex(/[\p{L}\p{N}]/u),
  domain: z.string().min(1).max(256).optional(),
  email: z.string().email().max(256).optional(),
  phone: z.string().min(3).max(64).optional(),
  title: z.string().max(128).optional(),
  industry: z.string().max(128).optional(),
  address: z.string().max(512).optional(),
  ownerId: z.string().max(128).optional(),
  updatedAtIso: z.string().datetime(),
  customFields: z
    .record(
      z
        .string()
        .trim()
        .min(1)
        .max(96)
        .refine(
          (key) => !['constructor', 'prototype', '__proto__'].includes(key),
        ),
      z.union([
        z.string().max(1024),
        z.number().finite(),
        z.boolean(),
        z.null(),
      ]),
    )
    .refine((fields) => Object.keys(fields).length <= 64)
    .optional(),
});

const relationships = z
  .array(
    z.object({
      relationshipId: z.string().trim().min(1).max(128),
      recordId: z.string().trim().min(1).max(128),
    }),
  )
  .max(1000);

export const CreateFuzzyDedupeMergeSchema = z.object({
  nativeCrm: z.boolean().optional(),
  relationships: relationships.optional(),
  entityType: DedupeEntityTypeSchema.default('COMPANY'),
  duplicateThreshold: z.number().min(0.1).max(1.0).default(0.55),
  domainMatchBoost: z.number().min(0).max(1.0).default(0.45),
  candidates: z.array(DedupeCandidateRecordSchema).min(2).max(200),
  survivorshipStrategy: z
    .enum(['COMPLETENESS_THEN_RECENCY', 'RECENCY_THEN_COMPLETENESS'])
    .default('COMPLETENESS_THEN_RECENCY'),
});

export const UpdateFuzzyDedupeMergeSchema = z.object({
  relationships: relationships.optional(),
  domainMatchBoost: z.number().min(0).max(1).optional(),
  expectedVersion: z.number().int().min(1),
  entityType: DedupeEntityTypeSchema.optional(),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
  duplicateThreshold: z.number().min(0.1).max(1.0).optional(),
  candidates: z.array(DedupeCandidateRecordSchema).min(2).max(200).optional(),
  survivorshipStrategy: z
    .enum(['COMPLETENESS_THEN_RECENCY', 'RECENCY_THEN_COMPLETENESS'])
    .optional(),
  revertMerge: z.boolean().optional(),
  unmergeTokenSha256: z.string().length(64).optional(),
});

export const F68DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type DedupeEntityType = z.infer<typeof DedupeEntityTypeSchema>;
export type DedupeCandidateRecord = z.infer<typeof DedupeCandidateRecordSchema>;
export type CreateFuzzyDedupeMergeInput = z.infer<
  typeof CreateFuzzyDedupeMergeSchema
>;
export type UpdateFuzzyDedupeMergeInput = z.infer<
  typeof UpdateFuzzyDedupeMergeSchema
>;
