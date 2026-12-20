import { z } from 'zod';

export const F11TelemetrySpanSchema = z.object({
  traceId: z.string().min(8).max(64),
  spanName: z.string().min(1).max(128),
  durationMs: z.number().min(0).max(300_000),
  statusCode: z.number().int().min(100).max(599),
  isError: z.boolean().default(false),
  costMicroUsd: z.number().int().min(0).max(100_000_000).default(0),
  cpuOverheadPct: z.number().min(0).max(100).default(0.4),
});

export const CreateTelemetrySloWindowSchema = z.object({
  idempotencyKey: z.string().min(4).max(256).optional(),
  serviceName: z.string().min(2).max(128),
  windowMinutes: z.number().int().min(1).max(1440).default(60),
  headSampleRate: z.number().min(0).max(1).default(0.1),
  highLatencyThresholdMs: z.number().min(1).max(60_000).default(250),
  costAnomalyThresholdMicroUsd: z
    .number()
    .int()
    .min(1)
    .max(100_000_000)
    .default(50_000),
  sloTargetAvailability: z.number().min(0.9).max(0.99999).default(0.999),
  maxCpuOverheadPct: z.number().min(0.1).max(10).default(1.5),
  spans: z.array(F11TelemetrySpanSchema).min(1).max(500),
});

export const UpdateTelemetrySloWindowSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
  headSampleRate: z.number().min(0).max(1).optional(),
  highLatencyThresholdMs: z.number().min(1).max(60_000).optional(),
  costAnomalyThresholdMicroUsd: z
    .number()
    .int()
    .min(1)
    .max(100_000_000)
    .optional(),
  spans: z.array(F11TelemetrySpanSchema).min(1).max(500).optional(),
});

export const F11DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type CreateTelemetrySloWindowInput = z.infer<
  typeof CreateTelemetrySloWindowSchema
>;
export type UpdateTelemetrySloWindowInput = z.infer<
  typeof UpdateTelemetrySloWindowSchema
>;
export type F11TelemetrySpan = z.infer<typeof F11TelemetrySpanSchema>;
