import { z } from 'zod';

const TOOL_NAME_REGEX = /^[a-zA-Z0-9._:-]+$/;
const HEX_SHA256_REGEX = /^[a-f0-9]{64}$/i;

export const McpJsonSchemaTypeSchema = z.enum([
  'string',
  'number',
  'boolean',
  'object',
  'array',
]);

export const McpJsonSchemaPropertySchema = z.object({
  type: McpJsonSchemaTypeSchema,
  description: z.string().max(256).optional(),
  minLength: z.number().int().min(0).optional(),
  maxLength: z.number().int().min(1).optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  enum: z
    .array(z.union([z.string(), z.number(), z.boolean()]))
    .min(1)
    .optional(),
});

export const McpToolInputSchemaSchema = z.object({
  type: z.literal('object'),
  properties: z.record(z.string(), McpJsonSchemaPropertySchema),
  required: z.array(z.string().min(1)).default([]),
  additionalProperties: z.boolean().default(false),
});

export const McpCapabilityTokenSchema = z.object({
  tokenId: z.string().min(4).max(128),
  subject: z.string().min(1).max(128),
  tenantId: z.string().min(1).max(128),
  grantedScopes: z.array(z.string().min(1).max(128)).min(1),
  expiresAtEpochSec: z.number().int().min(1),
  signatureHex: z
    .string()
    .regex(
      HEX_SHA256_REGEX,
      'signatureHex must be a valid 64-character hex HMAC-SHA256 digest',
    ),
});

export const McpRiskLevelSchema = z.enum(['LOW', 'HIGH', 'CRITICAL']);

export const McpApprovalStateSchema = z.enum([
  'PENDING_APPROVAL',
  'APPROVED',
  'EXECUTED',
  'REJECTED',
]);

export const McpApprovalActionSchema = z.enum(['APPROVE', 'EXECUTE', 'REJECT']);

export const CreateMcpToolInvocationSchema = z.object({
  toolName: z
    .string()
    .min(2)
    .max(128)
    .regex(
      TOOL_NAME_REGEX,
      'toolName must contain only alphanumeric, dot, underscore, colon, or hyphen characters',
    ),
  toolVersion: z.string().min(1).max(32).default('1.0.0'),
  requiredScope: z.string().min(2).max(128),
  riskLevel: McpRiskLevelSchema.default('LOW'),
  inputSchema: McpToolInputSchemaSchema,
  arguments: z.record(z.string(), z.unknown()),
  capabilityToken: McpCapabilityTokenSchema,
  idempotencyKey: z.string().min(4).max(256).optional(),
});

export const UpdateMcpToolInvocationSchema = z.object({
  expectedVersion: z.number().int().min(1),
  approvalAction: McpApprovalActionSchema.optional(),
  approvalNote: z.string().max(500).optional(),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
});

export const F12DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type McpJsonSchemaType = z.infer<typeof McpJsonSchemaTypeSchema>;
export type McpJsonSchemaPropertyInput = z.infer<
  typeof McpJsonSchemaPropertySchema
>;
export type McpToolInputSchemaInput = z.infer<typeof McpToolInputSchemaSchema>;
export type McpCapabilityTokenInput = z.infer<typeof McpCapabilityTokenSchema>;
export type McpRiskLevel = z.infer<typeof McpRiskLevelSchema>;
export type McpApprovalState = z.infer<typeof McpApprovalStateSchema>;
export type McpApprovalAction = z.infer<typeof McpApprovalActionSchema>;
export type CreateMcpToolInvocationInput = z.infer<
  typeof CreateMcpToolInvocationSchema
>;
export type UpdateMcpToolInvocationInput = z.infer<
  typeof UpdateMcpToolInvocationSchema
>;
