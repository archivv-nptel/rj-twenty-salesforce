import { z } from 'zod';

export const F32_EVENT_TYPE =
  'com.meridian.r26.sandboxed_plugin_marketplace_hook_runtime.v1' as const;

export const F32_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/sandboxed-plugin-marketplace-hook-runtime' as const;

export const F32_ALIAS_ROUTE =
  'api/v2/r26/f32/sandboxed-plugin-runtime' as const;

export const F32_MAX_CPU_MS = 500;
export const F32_MAX_MEMORY_MB = 256;
export const F32_COLD_START_SLA_MS = 20;

export const F32_FORBIDDEN_CAPABILITIES = ['fs:write', 'process:exec'] as const;

export const PluginCapabilitySchema = z.string().min(2).max(128);

export const CreatePluginHookSchema = z.object({
  pluginKey: z.string().min(2).max(128),
  pluginVersion: z.string().min(1).max(64).default('1.0.0'),
  hookEvent: z.string().min(2).max(128),
  entrypoint: z.string().min(1).max(255),
  bundleContentBase64: z.string().min(4).max(200_000),
  grantedCapabilities: z.array(PluginCapabilitySchema).max(50).default([]),
  requestedCapabilities: z.array(PluginCapabilitySchema).max(50).default([]),
  cpuMs: z.number().positive().max(10_000).default(100),
  memoryMb: z.number().positive().max(4096).default(64),
  coldStartSlaMs: z
    .number()
    .positive()
    .max(5000)
    .default(F32_COLD_START_SLA_MS),
});

export const InvokePluginHookSchema = z.object({
  pluginId: z.string().uuid(),
  hookEvent: z.string().min(2).max(128).optional(),
  requestedCapabilities: z.array(PluginCapabilitySchema).max(50).default([]),
  cpuMs: z.number().positive().max(10_000).default(50),
  memoryMb: z.number().positive().max(4096).default(64),
  payload: z.record(z.string(), z.unknown()).default({}),
});

export const UpdatePluginHookSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
  grantedCapabilities: z.array(PluginCapabilitySchema).max(50).optional(),
  cpuMs: z.number().positive().max(10_000).optional(),
  memoryMb: z.number().positive().max(4096).optional(),
});

export const F32DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type CreatePluginHookInput = z.infer<typeof CreatePluginHookSchema>;
export type InvokePluginHookInput = z.infer<typeof InvokePluginHookSchema>;
export type UpdatePluginHookInput = z.infer<typeof UpdatePluginHookSchema>;
