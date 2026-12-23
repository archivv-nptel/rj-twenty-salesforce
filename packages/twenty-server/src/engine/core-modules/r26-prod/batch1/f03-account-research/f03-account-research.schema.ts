import { z } from 'zod';

export const ResearchDeltaSchema = z.object({
  source: z.string().min(1).max(128),
  field: z.string().min(1).max(128),
  value: z.string().min(1).max(4000),
  lamportClock: z.number().int().min(1),
  replicaId: z.string().min(1).max(64),
  confidence: z.number().min(0).max(1),
});

export const CreateAccountResearchSchema = z.object({
  accountId: z.string().min(2).max(128),
  accountDomain: z
    .string()
    .min(3)
    .max(255)
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, 'Invalid domain format'),
  researchDepth: z.enum(['QUICK', 'STANDARD', 'DEEP']).default('STANDARD'),
  deltas: z.array(ResearchDeltaSchema).min(1).max(500),
  idempotencyKey: z.string().min(4).max(256).optional(),
});

export const UpdateAccountResearchSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
  incomingDeltas: z.array(ResearchDeltaSchema).min(1).max(500),
});

export const F03DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type ResearchDelta = z.infer<typeof ResearchDeltaSchema>;
export type CreateAccountResearchInput = z.infer<
  typeof CreateAccountResearchSchema
>;
export type UpdateAccountResearchInput = z.infer<
  typeof UpdateAccountResearchSchema
>;
