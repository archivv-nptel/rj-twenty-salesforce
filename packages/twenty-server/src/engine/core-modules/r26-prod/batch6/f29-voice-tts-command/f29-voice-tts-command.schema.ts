import { z } from 'zod';

export const F29_EVENT_TYPE =
  'com.meridian.r26.r02_multilingual_tts_r10_voice_command_mode.v1' as const;

export const F29_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/r02-multilingual-tts-r10-voice-command-mode' as const;

export const F29_ALIAS_ROUTE = 'api/v2/r26/f29/voice-tts-command' as const;

export const F29_TTFA_SLA_MS = 220;

export const AudioCodecSchema = z.enum([
  'pcm_16k',
  'pcm_24k',
  'opus_16k',
  'opus_24k',
]);

export const SupportedLocaleSchema = z
  .string()
  .min(2)
  .max(16)
  .regex(/^[a-z]{2}(?:-[A-Z]{2})?$/, 'locale must match ISO tag e.g. en-US');

export const VadConfigSchema = z.object({
  frameProbabilities: z.array(z.number().min(0).max(1)).min(1).max(10_000),
  frameDurationMs: z.number().int().min(5).max(100).default(30),
  speechThreshold: z.number().min(0.05).max(0.99).default(0.5),
  silenceHangMs: z.number().int().min(0).max(3_000).default(300),
  minSpeechMs: z.number().int().min(10).max(5_000).default(150),
});

export const TtsPlanInputSchema = z.object({
  text: z.string().min(1).max(20_000),
  locale: SupportedLocaleSchema.default('en-US'),
  codec: AudioCodecSchema.default('opus_24k'),
  maxCharsPerChunk: z.number().int().min(16).max(1_000).default(180),
});

export const VoiceCommandInputSchema = z.object({
  transcript: z.string().min(1).max(4_000),
  locale: SupportedLocaleSchema.default('en-US'),
});

export const CreateVoiceTtsSessionSchema = z.object({
  sessionKey: z
    .string()
    .min(2)
    .max(120)
    .regex(
      /^[a-z0-9][a-z0-9._-]*$/i,
      'sessionKey must be alphanumeric with . _ -',
    ),
  text: z.string().min(1).max(20_000),
  locale: SupportedLocaleSchema.default('en-US'),
  codec: AudioCodecSchema.default('opus_24k'),
  maxCharsPerChunk: z.number().int().min(16).max(1_000).default(180),
  transcript: z.string().min(1).max(4_000).optional(),
  vad: VadConfigSchema.optional(),
  ttfaSlaMs: z.number().positive().max(2_000).default(F29_TTFA_SLA_MS),
});

export const UpdateVoiceTtsSessionSchema = z.object({
  expectedVersion: z.number().int().min(1),
  text: z.string().min(1).max(20_000).optional(),
  locale: SupportedLocaleSchema.optional(),
  codec: AudioCodecSchema.optional(),
  maxCharsPerChunk: z.number().int().min(16).max(1_000).optional(),
  transcript: z.string().min(1).max(4_000).optional(),
  vad: VadConfigSchema.optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F29DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type AudioCodec = z.infer<typeof AudioCodecSchema>;
export type VadConfig = z.infer<typeof VadConfigSchema>;
export type TtsPlanInput = z.infer<typeof TtsPlanInputSchema>;
export type VoiceCommandInput = z.infer<typeof VoiceCommandInputSchema>;
export type CreateVoiceTtsSessionInput = z.infer<
  typeof CreateVoiceTtsSessionSchema
>;
export type UpdateVoiceTtsSessionInput = z.infer<
  typeof UpdateVoiceTtsSessionSchema
>;
