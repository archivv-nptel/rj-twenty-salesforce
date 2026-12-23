import { z } from 'zod';

export const OutboxDispatchStateSchema = z.enum([
  'PENDING',
  'DISPATCHED',
  'ACKED',
  'DEAD_LETTER',
]);

export const WorkflowStepSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  adapter: z.enum(['n8n', 'temporal', 'webhook', 'internal']).default('n8n'),
  timeoutMs: z.number().int().min(100).max(300_000).default(15_000),
});

export const WorkflowEdgeSchema = z.object({
  from: z.string().min(1).max(64),
  to: z.string().min(1).max(64),
});

export const OutboxDispatchTargetSchema = z.object({
  endpointUrl: z
    .string()
    .url()
    .refine((value) => value.startsWith('https://'), {
      message: 'Workflow bridge endpointUrl must use https://',
    }),
  maxAttempts: z.number().int().min(1).max(10).default(5),
  baseDelayMs: z.number().int().min(100).max(60_000).default(1000),
  maxJitterMs: z.number().int().min(0).max(10_000).default(250),
});

export const CreateCloudEventsBridgeSchema = z.object({
  workflowName: z.string().min(2).max(160),
  eventSubject: z.string().min(2).max(160),
  workflowSteps: z.array(WorkflowStepSchema).min(1).max(64),
  workflowEdges: z.array(WorkflowEdgeSchema).max(256).default([]),
  dispatchTarget: OutboxDispatchTargetSchema,
  eventPayload: z.record(z.string(), z.unknown()).default({}),
  correlationId: z.string().min(2).max(128).optional(),
  idempotencyKey: z.string().min(4).max(256).optional(),
});

export const UpdateCloudEventsBridgeSchema = z.object({
  expectedVersion: z.number().int().min(1),
  workflowName: z.string().min(2).max(160).optional(),
  dispatchState: OutboxDispatchStateSchema.optional(),
  simulateDeliveryFailure: z.boolean().optional(),
  failureReason: z.string().min(1).max(256).optional(),
  workflowSteps: z.array(WorkflowStepSchema).min(1).max(64).optional(),
  workflowEdges: z.array(WorkflowEdgeSchema).max(256).optional(),
  dispatchTarget: OutboxDispatchTargetSchema.optional(),
});

export const F13DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type OutboxDispatchState = z.infer<typeof OutboxDispatchStateSchema>;
export type WorkflowStepInput = z.infer<typeof WorkflowStepSchema>;
export type WorkflowEdgeInput = z.infer<typeof WorkflowEdgeSchema>;
export type OutboxDispatchTargetInput = z.infer<
  typeof OutboxDispatchTargetSchema
>;
export type CreateCloudEventsBridgeInput = z.infer<
  typeof CreateCloudEventsBridgeSchema
>;
export type UpdateCloudEventsBridgeInput = z.infer<
  typeof UpdateCloudEventsBridgeSchema
>;
