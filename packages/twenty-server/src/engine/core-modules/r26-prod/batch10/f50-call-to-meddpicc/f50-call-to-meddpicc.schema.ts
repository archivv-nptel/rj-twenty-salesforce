import { z } from 'zod';

export const F50_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/zero-click-r10-call-to-meddpicc-auto-populator';
export const F50_ALIAS_ROUTE = 'api/v2/r26/f50/call-to-meddpicc';
export const F50_EVENT_TYPE =
  'com.meridian.r26.zero_click_r10_call_to_meddpicc_auto_populator.v1';
export const F50_AUTO_FILL_SLA_PCT = 85;

export const MEDDPICC_FIELD_KEYS = [
  'METRICS',
  'ECONOMIC_BUYER',
  'DECISION_CRITERIA',
  'DECISION_PROCESS',
  'PAPER_PROCESS',
  'IDENTIFY_PAIN',
  'CHAMPION',
  'COMPETITION',
] as const;

export type MeddpiccFieldKey = (typeof MEDDPICC_FIELD_KEYS)[number];

export const TranscriptEvidenceSchema = z.object({
  transcriptSegmentId: z.string().min(2).max(120),
  speaker: z.string().min(1).max(120),
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  excerpt: z.string().min(4).max(1000),
});

export const MeddpiccFieldEntrySchema = z.object({
  field: z.enum(MEDDPICC_FIELD_KEYS),
  extractedValue: z.string().min(1).max(1000).nullable(),
  confidence: z.number().min(0).max(1),
  aeVerified: z.boolean().default(false),
  evidence: TranscriptEvidenceSchema.nullable(),
});

export const CreateCallMeddpiccSchema = z.object({
  opportunityId: z.string().min(2).max(120),
  callRecordingId: z.string().min(2).max(120),
  r10TranscriptId: z.string().min(2).max(120),
  fields: z.array(MeddpiccFieldEntrySchema).min(1).max(8),
  minConfidenceThreshold: z.number().min(0.1).max(1).default(0.75),
});

export const UpdateCallMeddpiccSchema = z.object({
  expectedVersion: z.number().int().min(1),
  fields: z.array(MeddpiccFieldEntrySchema).min(1).max(8).optional(),
  aeOneClickVerifyAll: z.boolean().optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F50DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type TranscriptEvidence = z.infer<typeof TranscriptEvidenceSchema>;
export type MeddpiccFieldEntry = z.infer<typeof MeddpiccFieldEntrySchema>;
export type CreateCallMeddpiccInput = z.infer<typeof CreateCallMeddpiccSchema>;
export type UpdateCallMeddpiccInput = z.infer<typeof UpdateCallMeddpiccSchema>;
