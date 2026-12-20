import { z } from 'zod';

export const F16_EVENT_TYPE =
  'com.meridian.r26.frozen_v1_0_openapi_grpc_typed_client_sdks.v1';

export const F16_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/frozen-v1-0-openapi-grpc-typed-client-sdks';

export const F16_ALIAS_ROUTE = 'api/v2/r26/f16/openapi-sdk-grants';

export const F16_PROTOCOL_ENUM = z.enum(['OPENAPI_3_1', 'GRPC_PROTO3']);

export const F16_SDK_LANGUAGE_ENUM = z.enum([
  'TYPESCRIPT',
  'PYTHON',
  'GO',
  'JAVA',
]);

export const F16_GRANT_STATUS_ENUM = z.enum(['ACTIVE', 'ROTATED', 'REVOKED']);

export const CreateApiKeyGrantSchema = z.object({
  idempotencyKey: z.string().min(4).max(256).optional(),
  clientName: z.string().min(2).max(120),
  protocol: F16_PROTOCOL_ENUM.default('OPENAPI_3_1'),
  sdkLanguage: F16_SDK_LANGUAGE_ENUM.default('TYPESCRIPT'),
  requestedVersion: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/, 'Must be valid SemVer x.y.z')
    .default('1.0.0'),
  baselineVersion: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/, 'Must be valid SemVer x.y.z')
    .default('1.0.0'),
  requiredFields: z.array(z.string().min(1).max(64)).min(1).max(64),
  candidateFields: z.array(z.string().min(1).max(64)).min(1).max(64),
  scopes: z.array(z.string().min(2).max(64)).min(1).max(32),
  rateLimitPerMinute: z.number().int().min(10).max(100000).default(1200),
  expiresInDays: z.number().int().min(1).max(365).default(90),
  slaBudgetMs: z.number().positive().max(1000).default(15),
});

export type CreateApiKeyGrantInput = z.infer<typeof CreateApiKeyGrantSchema>;

export const UpdateApiKeyGrantSchema = z.object({
  expectedVersion: z.number().int().min(1),
  grantStatus: F16_GRANT_STATUS_ENUM.optional(),
  scopes: z.array(z.string().min(2).max(64)).min(1).max(32).optional(),
  rateLimitPerMinute: z.number().int().min(10).max(100000).optional(),
  rotateSecret: z.boolean().optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export type UpdateApiKeyGrantInput = z.infer<typeof UpdateApiKeyGrantSchema>;

export const F16DegradedModeSchema = z.object({
  degraded: z.boolean(),
});
