import { z } from 'zod';

export const F59_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/native-multi-step-sales-sequences-via-r25-email-edge';
export const F59_ALIAS_ROUTE = 'api/v2/r26/f59/native-sales-sequences';
export const F59_EVENT_TYPE =
  'com.meridian.r26.native_multi_step_sales_sequences_via_r25_email_edge.v1';

export const SalesSequenceStepSchema = z.object({
  stepNumber: z.number().int().min(1),
  delayDays: z.number().int().min(0),
  channel: z.enum(['EMAIL', 'TASK', 'CALL']),
  subjectTemplate: z.string().min(2).max(200),
});

export const SalesSequenceRecipientSchema = z.object({
  contactId: z.string().min(2).max(120),
  email: z.string().email(),
  unsubscribed: z.boolean().default(false),
  replied: z.boolean().default(false),
  bounced: z.boolean().default(false),
});

export const CreateSalesSequenceSchema = z.object({
  sequenceName: z.string().min(2).max(160),
  senderDomain: z.string().min(3).max(255),
  dkimVerified: z.boolean(),
  dailyDomainCap: z.number().int().min(1).max(5000).default(200),
  sentTodayCount: z.number().int().min(0).default(0),
  recentBounceRatePct: z.number().min(0).max(100).default(0.3),
  steps: z.array(SalesSequenceStepSchema).min(1).max(20),
  recipients: z.array(SalesSequenceRecipientSchema).min(1).max(200),
});

export const UpdateSalesSequenceSchema = z.object({
  expectedVersion: z.number().int().min(1),
  recentBounceRatePct: z.number().min(0).max(100).optional(),
  sentTodayCount: z.number().int().min(0).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F59DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type SalesSequenceStep = z.infer<typeof SalesSequenceStepSchema>;
export type SalesSequenceRecipient = z.infer<
  typeof SalesSequenceRecipientSchema
>;
export type CreateSalesSequenceInput = z.infer<
  typeof CreateSalesSequenceSchema
>;
export type UpdateSalesSequenceInput = z.infer<
  typeof UpdateSalesSequenceSchema
>;
