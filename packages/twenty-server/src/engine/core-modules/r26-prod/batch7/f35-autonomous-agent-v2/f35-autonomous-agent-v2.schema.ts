import { z } from 'zod';

export const F35_EVENT_TYPE =
  'com.meridian.r26.self_optimizing_autonomous_domain_agent_v2.v1' as const;

export const F35_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/self-optimizing-autonomous-domain-agent-v2' as const;

export const F35_ALIAS_ROUTE = 'api/v2/r26/f35/autonomous-agent-v2' as const;

export const F35_SANDBOX_SPINUP_SLA_MS = 1500;
export const F35_MAX_ALLOWED_STEPS = 25;

export const AgentPlanStepSchema = z.object({
  id: z.string().min(1).max(64),
  action: z.enum(['plan', 'tool_call', 'reflect', 'verify', 'finalize']),
  toolName: z.string().max(80).optional(),
  dependsOn: z.array(z.string().min(1).max(64)).max(16).default([]),
  estimatedTokens: z.number().int().min(1).max(100_000),
});

export const CreateAutonomousAgentRunSchema = z.object({
  objective: z.string().min(4).max(500),
  domainProfile: z
    .enum(['revops', 'pipeline-hygiene', 'account-research', 'deal-desk'])
    .default('revops'),
  maxSteps: z.number().int().min(1).max(50).default(12),
  maxTokenBudget: z.number().int().min(100).max(500_000).default(32_000),
  steps: z.array(AgentPlanStepSchema).min(1).max(50),
  slaSpinupMs: z
    .number()
    .positive()
    .max(10_000)
    .default(F35_SANDBOX_SPINUP_SLA_MS),
});

export const UpdateAutonomousAgentRunSchema = z.object({
  expectedVersion: z.number().int().min(1),
  executionState: z
    .enum(['PLANNED', 'RUNNING', 'OPTIMIZED', 'COMPLETED', 'HALTED'])
    .optional(),
  rewardScore: z.preprocess(
    (value) => (value === null ? undefined : value),
    z.number().min(0).max(1).optional(),
  ),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F35DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type AgentPlanStep = z.infer<typeof AgentPlanStepSchema>;
export type CreateAutonomousAgentRunInput = z.infer<
  typeof CreateAutonomousAgentRunSchema
>;
export type UpdateAutonomousAgentRunInput = z.infer<
  typeof UpdateAutonomousAgentRunSchema
>;
