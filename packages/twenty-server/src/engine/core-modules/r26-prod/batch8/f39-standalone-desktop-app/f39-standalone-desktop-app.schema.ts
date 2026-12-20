import { z } from 'zod';

export const F39_FEATURE_CODE = 'R26-F39' as const;

export const F39_EVENT_TYPE =
  'com.meridian.r26.standalone_desktop_application.v1' as const;

export const F39_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/standalone-desktop-application' as const;

export const F39_ALIAS_ROUTE = 'api/v2/r26/f39/standalone-desktop-app' as const;

export const F39_COLD_LAUNCH_SLA_MS = 1500;

export const F39_IDLE_RAM_SLA_MB = 180;

export const DesktopPendingOpSchema = z.object({
  opId: z.string().min(1).max(128),
  entity: z.string().min(1).max(128),
  opType: z.enum(['UPSERT', 'DELETE']),
  seq: z.number().int().min(1),
  payloadDigest: z.string().min(8).max(128),
});

export const CreateDesktopSyncSchema = z.object({
  deviceId: z.string().min(3).max(128),
  osPlatform: z.enum(['WINDOWS', 'MACOS', 'LINUX']),
  lastSeq: z.number().int().min(0).default(0),
  pendingOps: z.array(DesktopPendingOpSchema).max(200).default([]),
  keychainEnabled: z.boolean().default(true),
  airGappedMode: z.boolean().default(false),
  sqlCipherEnabled: z.boolean().default(true),
  autoUpdaterDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/i),
  measuredColdLaunchMs: z.number().positive().max(10000).default(920),
  measuredIdleRamMb: z.number().positive().max(4096).default(132),
});

export const UpdateDesktopSyncSchema = z.object({
  expectedVersion: z.number().int().min(1),
  lastSeq: z.number().int().min(0).optional(),
  pendingOps: z.array(DesktopPendingOpSchema).max(200).optional(),
  conflictResolution: z
    .enum(['NONE', 'LOCAL_WINS', 'REMOTE_WINS', 'MERGED'])
    .optional(),
  measuredColdLaunchMs: z.number().positive().max(10000).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F39DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type DesktopPendingOp = z.infer<typeof DesktopPendingOpSchema>;
export type CreateDesktopSyncInput = z.infer<typeof CreateDesktopSyncSchema>;
export type UpdateDesktopSyncInput = z.infer<typeof UpdateDesktopSyncSchema>;
