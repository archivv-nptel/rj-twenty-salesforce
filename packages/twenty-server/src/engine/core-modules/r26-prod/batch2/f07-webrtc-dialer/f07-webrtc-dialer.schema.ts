import { z } from 'zod';

const E164_PHONE_REGEX = /^\+[1-9]\d{6,14}$/;
const SIP_URI_REGEX = /^sips?:[^\s@]+@[^\s@]+$/i;
const ICE_SERVER_URL_REGEX = /^(stun|stuns|turn|turns):[^\s]+$/i;

export const IceServerSchema = z.object({
  urls: z
    .string()
    .regex(
      ICE_SERVER_URL_REGEX,
      'ICE server URL must use stun:, stuns:, turn:, or turns: scheme',
    ),
  username: z.string().min(1).max(128).optional(),
  credentialType: z.enum(['password', 'oauth']).optional(),
});

export const RecordingConsentSchema = z.object({
  granted: z.boolean(),
  dualPartyRequired: z.boolean().default(false),
  jurisdiction: z.string().min(2).max(64).default('US-ONE-PARTY'),
  capturedAtIso: z.string().datetime().optional(),
});

export const WebhookDispatchTargetSchema = z.object({
  url: z
    .string()
    .url()
    .refine((value) => value.startsWith('https://'), {
      message: 'Webhook callback URL must use https://',
    }),
  maxAttempts: z.number().int().min(1).max(10).default(5),
  baseDelayMs: z.number().int().min(100).max(60_000).default(1000),
  maxJitterMs: z.number().int().min(0).max(10_000).default(250),
  consecutiveFailures: z.number().int().min(0).max(100).default(0),
});

export const CreateWebRtcDialerSessionSchema = z.object({
  sessionLabel: z.string().min(2).max(160),
  direction: z.enum(['OUTBOUND', 'INBOUND']).default('OUTBOUND'),
  callerNumber: z
    .string()
    .regex(E164_PHONE_REGEX, 'callerNumber must be a valid E.164 phone number'),
  calleeNumber: z
    .string()
    .regex(E164_PHONE_REGEX, 'calleeNumber must be a valid E.164 phone number'),
  sipTargetUri: z
    .string()
    .regex(SIP_URI_REGEX, 'sipTargetUri must be a valid sip: or sips: URI'),
  iceServers: z.array(IceServerSchema).min(1).max(8),
  recordingConsent: RecordingConsentSchema,
  webhookTarget: WebhookDispatchTargetSchema,
  crmContactId: z.string().min(1).max(128).optional(),
  idempotencyKey: z.string().min(4).max(256).optional(),
});

export const UpdateWebRtcDialerSessionSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
  sessionLabel: z.string().min(2).max(160).optional(),
  callState: z
    .enum([
      'INITIATED',
      'RINGING',
      'CONNECTED',
      'ON_HOLD',
      'COMPLETED',
      'FAILED',
    ])
    .optional(),
  durationSeconds: z.number().int().min(0).max(86_400).optional(),
  recordingConsent: RecordingConsentSchema.optional(),
  webhookTarget: WebhookDispatchTargetSchema.optional(),
  simulateDeliveryFailure: z.boolean().optional(),
});

export const F07DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type CreateWebRtcDialerSessionInput = z.infer<
  typeof CreateWebRtcDialerSessionSchema
>;
export type UpdateWebRtcDialerSessionInput = z.infer<
  typeof UpdateWebRtcDialerSessionSchema
>;
export type WebhookDispatchTargetInput = z.infer<
  typeof WebhookDispatchTargetSchema
>;
