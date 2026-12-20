import { z } from 'zod';

export const F34_EVENT_TYPE =
  'com.meridian.r26.offline_first_responsive_pwa_push_alerts.v1' as const;

export const F34_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/offline-first-responsive-pwa-push-alerts' as const;

export const F34_ALIAS_ROUTE = 'api/v2/r26/f34/offline-pwa-sync' as const;

export const F34_MAX_PUSH_PAYLOAD_BYTES = 4096;

export const F34_LIGHTHOUSE_PWA_SLA_SCORE = 95;

export const OfflineMutationSchema = z.object({
  mutationId: z.string().min(1).max(128),
  entityKey: z.string().min(1).max(256),
  operation: z.enum(['UPSERT', 'PATCH', 'DELETE']),
  clientSeq: z.number().int().min(1),
  clientTimestampMs: z.number().int().nonnegative(),
  patch: z.record(z.string(), z.unknown()).default({}),
});

export const WebPushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(2048),
  title: z.string().min(1).max(160),
  body: z.string().min(1).max(1024),
  data: z.record(z.string(), z.unknown()).default({}),
  urgency: z.enum(['very-low', 'low', 'normal', 'high']).default('normal'),
});

export const LighthousePwaMetricsSchema = z.object({
  performance: z.number().min(0).max(100),
  accessibility: z.number().min(0).max(100),
  bestPractices: z.number().min(0).max(100),
  seo: z.number().min(0).max(100),
  installable: z.boolean(),
  offlineCapable: z.boolean(),
  serviceWorkerRegistered: z.boolean(),
});

export const CreateOfflineSyncSessionSchema = z.object({
  deviceId: z.string().min(1).max(128),
  storageBackend: z.enum(['INDEXEDDB', 'OPFS']).default('INDEXEDDB'),
  lastCursor: z.number().int().nonnegative().default(0),
  mutations: z.array(OfflineMutationSchema).max(500).default([]),
  pushAlert: WebPushSubscriptionSchema.optional(),
  lighthouseMetrics: LighthousePwaMetricsSchema.optional(),
});

export const UpdateOfflineSyncSessionSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
  lastCursor: z.number().int().nonnegative().optional(),
  mutations: z.array(OfflineMutationSchema).max(500).optional(),
  pushAlert: WebPushSubscriptionSchema.optional(),
  lighthouseMetrics: LighthousePwaMetricsSchema.optional(),
});

export const F34DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type OfflineMutation = z.infer<typeof OfflineMutationSchema>;
export type WebPushSubscriptionInput = z.infer<
  typeof WebPushSubscriptionSchema
>;
export type LighthousePwaMetrics = z.infer<typeof LighthousePwaMetricsSchema>;
export type CreateOfflineSyncSessionInput = z.infer<
  typeof CreateOfflineSyncSessionSchema
>;
export type UpdateOfflineSyncSessionInput = z.infer<
  typeof UpdateOfflineSyncSessionSchema
>;
