import { z } from 'zod';

export const F22_EVENT_TYPE =
  'com.meridian.r26.r11_crdt_multiplayer_co_editing_presence.v1';

export const F22_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/r11-crdt-multiplayer-co-editing-presence';

export const F22_ALIAS_ROUTE = 'api/v2/r26/f22/crdt-coediting';

export const F22_DEFAULT_PRESENCE_TTL_MS = 30_000;
export const F22_DEFAULT_SLA_BUDGET_MS = 40;

export const CrdtUpdateSchema = z.object({
  clientId: z.string().min(1).max(128),
  clock: z.number().int().min(1),
  lamportTimestamp: z.number().int().min(0),
  fieldPath: z.string().min(1).max(256),
  value: z.unknown(),
});

export type CrdtUpdate = z.infer<typeof CrdtUpdateSchema>;

export const PresenceEntrySchema = z.object({
  clientId: z.string().min(1).max(128),
  userId: z.string().min(1).max(128),
  displayName: z.string().min(1).max(128).optional(),
  cursorField: z.string().min(1).max(256).optional(),
  cursorOffset: z.number().int().min(0).optional(),
  selectionStart: z.number().int().min(0).optional(),
  selectionEnd: z.number().int().min(0).optional(),
  lastSeenIso: z.string().datetime(),
});

export type PresenceEntry = z.infer<typeof PresenceEntrySchema>;

export const CreateCrdtSnapshotSchema = z.object({
  idempotencyKey: z.string().min(4).max(256).optional(),
  documentId: z.string().min(2).max(128),
  entityType: z.string().min(2).max(64).default('opportunity'),
  initialState: z.record(z.string(), z.unknown()).default({}),
  updates: z.array(CrdtUpdateSchema).max(1000).default([]),
  presence: z.array(PresenceEntrySchema).max(500).default([]),
  presenceTtlMs: z
    .number()
    .int()
    .min(100)
    .max(3_600_000)
    .default(F22_DEFAULT_PRESENCE_TTL_MS),
  nowIso: z.string().datetime().optional(),
  slaBudgetMs: z
    .number()
    .positive()
    .max(1000)
    .default(F22_DEFAULT_SLA_BUDGET_MS),
});

export type CreateCrdtSnapshotInput = z.infer<typeof CreateCrdtSnapshotSchema>;

export const UpdateCrdtSnapshotSchema = z.object({
  expectedVersion: z.number().int().min(1),
  incomingUpdates: z.array(CrdtUpdateSchema).max(1000).default([]),
  sinceStateVector: z.record(z.string(), z.number().int().min(0)).optional(),
  presence: z.array(PresenceEntrySchema).max(500).optional(),
  presenceTtlMs: z.number().int().min(100).max(3_600_000).optional(),
  nowIso: z.string().datetime().optional(),
  slaBudgetMs: z.number().positive().max(1000).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export type UpdateCrdtSnapshotInput = z.infer<typeof UpdateCrdtSnapshotSchema>;

export const F22DegradedModeSchema = z.object({
  degraded: z.boolean(),
});
