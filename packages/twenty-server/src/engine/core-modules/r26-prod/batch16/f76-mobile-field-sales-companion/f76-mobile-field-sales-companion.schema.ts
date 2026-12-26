import { z } from 'zod';

export const F76_FEATURE_CODE = 'R26-F76' as const;
export const F76_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/mobile-offline-first-field-sales-companion-voice-log';
export const F76_ALIAS_ROUTE = 'api/v2/r26/f76/mobile-field-sales-companion';
export const F76_EVENT_TYPE =
  'com.meridian.r26.f76.mobile_field_sales_companion.updated';

export const FIELD_LWW_MUTATION_SCHEMA = z.object({
  fieldName: z.string().trim().min(1).max(64),
  localValue: z.string().max(1024),
  localTimestampMs: z.number().int().positive(),
  serverValue: z.string().max(1024).optional(),
  serverTimestampMs: z.number().int().nonnegative().optional(),
  clientDeviceClockId: z.string().trim().min(2).max(64),
});

export const CREATE_MOBILE_VOICE_LOG_SCHEMA = z.object({
  deviceId: z.string().trim().min(3).max(128),
  platform: z.enum(['IOS_REACT_NATIVE', 'ANDROID_REACT_NATIVE', 'PWA_SQLITE']),
  opportunityId: z.string().trim().min(2).max(128),
  biometricAttested: z.boolean(),
  localSqliteEncryptionEnabled: z.boolean().default(true),
  voiceTranscript: z.string().trim().min(5).max(8000),
  voiceCaptureLatencyMs: z.number().int().min(1).max(30_000).default(1450),
  extractedCrmFields: z.array(FIELD_LWW_MUTATION_SCHEMA).min(1).max(50),
  offlineQueueDepth: z.number().int().min(0).max(5000).default(1),
  r38VoiceRuleVersion: z.string().trim().min(2).max(64).default('r38-voice-v2'),
});

export const UPDATE_MOBILE_VOICE_LOG_SCHEMA = z.object({
  expectedVersion: z.number().int().min(1),
  status: z.enum(['ACTIVE', 'PAUSED', 'COMPLETED', 'FAILED']).optional(),
  voiceTranscript: z.string().trim().min(5).max(8000).optional(),
  voiceCaptureLatencyMs: z.number().int().min(1).max(30_000).optional(),
  extractedCrmFields: z
    .array(FIELD_LWW_MUTATION_SCHEMA)
    .min(1)
    .max(50)
    .optional(),
  offlineQueueDepth: z.number().int().min(0).max(5000).optional(),
});

export const DEGRADED_TOGGLE_SCHEMA = z.object({
  degraded: z.boolean(),
});

export type FieldLwwMutationInput = z.infer<typeof FIELD_LWW_MUTATION_SCHEMA>;
export type CreateMobileVoiceLogInput = z.infer<
  typeof CREATE_MOBILE_VOICE_LOG_SCHEMA
>;
export type UpdateMobileVoiceLogInput = z.infer<
  typeof UPDATE_MOBILE_VOICE_LOG_SCHEMA
>;
