import { z } from 'zod';

export const F80_FEATURE_CODE = 'R26-F80' as const;
export const F80_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/autonomous-natural-language-ai-execution';
export const F80_ALIAS_ROUTE = 'api/v2/r26/f80/autonomous-nl-ai-execution';
export const F80_EVENT_TYPE =
  'com.meridian.r26.f80.autonomous_nl_ai_execution.updated';

export const F80_ALLOWED_MCP_TOOLS = [
  'mutate_custom_object_schema',
  'run_pipeline_hygiene',
  'enrich_and_score_account',
  'trigger_twenty_workflow',
  'forecast_weighted_pipeline',
] as const;

export const NL_EXECUTION_STEP_SCHEMA = z.object({
  stepId: z.string().trim().min(2).max(64),
  toolName: z.enum(F80_ALLOWED_MCP_TOOLS),
  targetObject: z.string().trim().min(2).max(64),
  estimatedAffectedRecords: z.number().int().min(0).max(1_000_000).default(1),
  mutatesSchema: z.boolean().default(false),
  sendsCustomerEmail: z.boolean().default(false),
  isBulkDelete: z.boolean().default(false),
  dependsOn: z.array(z.string().trim().min(2).max(64)).default([]),
  parametersSummary: z.string().trim().min(2).max(512),
});

export const R38_EXECUTION_GUARDRAILS_SCHEMA = z.object({
  schemaMigrationDryRun: z.boolean().default(true),
  noBulkDeleteWithoutHitl: z.boolean().default(true),
  auditActorRequired: z.boolean().default(true),
});

export const CREATE_NL_EXECUTION_PLAN_SCHEMA = z.object({
  naturalLanguagePrompt: z.string().trim().min(5).max(4000),
  executionMode: z
    .enum(['DIFF_PREVIEW_ONLY', 'HITL_APPROVED_EXECUTE', 'AUTONOMOUS_EXECUTE'])
    .default('DIFF_PREVIEW_ONLY'),
  hitlApprovedBy: z.string().trim().min(2).max(128).optional(),
  diffPreviewAcknowledged: z.boolean().default(false),
  rollbackSnapshotEnabled: z.boolean().default(true),
  guardrails: R38_EXECUTION_GUARDRAILS_SCHEMA.default({
    schemaMigrationDryRun: true,
    noBulkDeleteWithoutHitl: true,
    auditActorRequired: true,
  }),
  steps: z.array(NL_EXECUTION_STEP_SCHEMA).min(1).max(25),
});

export const UPDATE_NL_EXECUTION_PLAN_SCHEMA = z.object({
  expectedVersion: z.number().int().min(1),
  status: z.enum(['ACTIVE', 'PAUSED', 'COMPLETED', 'FAILED']).optional(),
  executionMode: z
    .enum(['DIFF_PREVIEW_ONLY', 'HITL_APPROVED_EXECUTE', 'AUTONOMOUS_EXECUTE'])
    .optional(),
  hitlApprovedBy: z.string().trim().min(2).max(128).optional(),
  diffPreviewAcknowledged: z.boolean().optional(),
  rollbackRequested: z.boolean().optional(),
});

export const DEGRADED_TOGGLE_SCHEMA = z.object({
  degraded: z.boolean(),
});

export type NlExecutionStepInput = z.infer<typeof NL_EXECUTION_STEP_SCHEMA>;
export type CreateNlExecutionPlanInput = z.infer<
  typeof CREATE_NL_EXECUTION_PLAN_SCHEMA
>;
export type UpdateNlExecutionPlanInput = z.infer<
  typeof UPDATE_NL_EXECUTION_PLAN_SCHEMA
>;
