import { z } from 'zod';

export const F73_FEATURE_CODE = 'R26-F73' as const;
export const F73_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/production-revenue-mcp-server-p3-kestrel-agents';
export const F73_ALIAS_ROUTE = 'api/v2/r26/f73/revenue-mcp-server';
export const F73_EVENT_TYPE =
  'com.meridian.r26.production_revenue_mcp_server_p3_kestrel_agents.v1';

export const F73_MAX_AGENT_ROWS_PER_CALL = 10;
export const F73_LATENCY_SLA_MS = 120;

export const McpJsonRpcMethodSchema = z.enum(['tools/list', 'tools/call']);

export const McpToolNameSchema = z.enum([
  'crm.deal.search',
  'crm.account.read',
  'crm.deal.update_stage',
  'crm.contact.upsert',
  'crm.record.bulk_delete',
]);

export const McpScopeSchema = z.enum([
  'crm:read',
  'crm:write',
  'crm:deal:write',
  'crm:admin',
]);

export const McpAgentCallerSchema = z.enum([
  'P3_KESTREL',
  'R08_DEAL_DESK',
  'R11_PIPELINE_COPILOT',
  'HUMAN_OPERATOR',
]);

export const McpRowTargetSchema = z.object({
  recordId: z.string().min(1).max(128),
  fields: z.record(z.string(), z.unknown()).optional(),
});

export const CreateRevenueMcpCallSchema = z.object({
  jsonrpc: z.literal('2.0').default('2.0'),
  rpcId: z.union([z.string().min(1).max(128), z.number().int()]).default('1'),
  method: McpJsonRpcMethodSchema.default('tools/call'),
  callerAgent: McpAgentCallerSchema.default('P3_KESTREL'),
  scopes: z.array(McpScopeSchema).min(1).default(['crm:read']),
  toolName: McpToolNameSchema.default('crm.deal.search'),
  targetRows: z.array(McpRowTargetSchema).max(500).default([]),
  r22WriteApprovalId: z.string().min(4).max(128).optional(),
  r22WriteApprovalSignature: z.string().length(64).optional(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

export const UpdateRevenueMcpCallSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
  notes: z.string().max(1024).optional(),
  revokeApproval: z.boolean().optional(),
});

export const F73DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type McpJsonRpcMethod = z.infer<typeof McpJsonRpcMethodSchema>;
export type McpToolName = z.infer<typeof McpToolNameSchema>;
export type McpScope = z.infer<typeof McpScopeSchema>;
export type McpAgentCaller = z.infer<typeof McpAgentCallerSchema>;
export type McpRowTarget = z.infer<typeof McpRowTargetSchema>;
export type CreateRevenueMcpCallInput = z.infer<
  typeof CreateRevenueMcpCallSchema
>;
export type UpdateRevenueMcpCallInput = z.infer<
  typeof UpdateRevenueMcpCallSchema
>;
