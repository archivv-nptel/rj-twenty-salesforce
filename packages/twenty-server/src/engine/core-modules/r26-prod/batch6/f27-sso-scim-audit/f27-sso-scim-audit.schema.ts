import { z } from 'zod';

export const F27_EVENT_TYPE =
  'com.meridian.r26.sso_saml_oidc_scim_immutable_audit_log.v1' as const;

export const F27_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/sso-saml-oidc-scim-immutable-audit-log' as const;

export const F27_ALIAS_ROUTE = 'api/v2/r26/f27/sso-scim-audit' as const;

export const F27_SCIM_PROPAGATION_SLA_MS = 50;

export const F27_GENESIS_HASH = '0'.repeat(64);

export const SsoProtocolSchema = z.enum(['SAML_2_0', 'OIDC']);

export const SsoAssertionClaimsSchema = z.object({
  sub: z.string().min(1).max(160),
  email: z.string().email().max(254),
  iss: z.string().min(1).max(256),
  exp: z.number().int().positive(),
  groups: z.array(z.string().min(1).max(128)).max(128).default([]),
  name: z.string().max(160).optional(),
  nonce: z.string().max(160).optional(),
});

export const RebacRelationSchema = z.enum([
  'admin',
  'operator',
  'member',
  'viewer',
]);

export const ScimRoleMappingSchema = z.record(
  z.string().min(1).max(128),
  RebacRelationSchema,
);

export const CreateSsoScimConfigSchema = z.object({
  providerName: z.string().min(2).max(120),
  protocol: SsoProtocolSchema,
  expectedIssuer: z.string().min(3).max(256),
  allowedDomains: z.array(z.string().min(3).max(128)).min(1).max(32),
  groupId: z.string().min(1).max(128),
  previousMembers: z.array(z.string().min(1).max(128)).max(1000).default([]),
  nextMembers: z.array(z.string().min(1).max(128)).max(1000).default([]),
  roleMapping: ScimRoleMappingSchema.default({}),
  sampleAssertion: SsoAssertionClaimsSchema.optional(),
  slaBudgetMs: z
    .number()
    .positive()
    .max(500)
    .default(F27_SCIM_PROPAGATION_SLA_MS),
});

export const UpdateSsoScimConfigSchema = z.object({
  expectedVersion: z.number().int().min(1),
  allowedDomains: z.array(z.string().min(3).max(128)).min(1).max(32).optional(),
  nextMembers: z.array(z.string().min(1).max(128)).max(1000).optional(),
  roleMapping: ScimRoleMappingSchema.optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const ValidateSsoAssertionSchema = z.object({
  configId: z.string().uuid(),
  claims: SsoAssertionClaimsSchema,
  nowEpochSec: z.number().int().positive().optional(),
});

export const ScimSyncDiffSchema = z.object({
  configId: z.string().uuid(),
  groupId: z.string().min(1).max(128).optional(),
  nextMembers: z.array(z.string().min(1).max(128)).max(1000),
  roleMapping: ScimRoleMappingSchema.optional(),
});

export const F27DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type SsoProtocol = z.infer<typeof SsoProtocolSchema>;
export type SsoAssertionClaims = z.infer<typeof SsoAssertionClaimsSchema>;
export type RebacRelation = z.infer<typeof RebacRelationSchema>;
export type ScimRoleMapping = z.infer<typeof ScimRoleMappingSchema>;
export type CreateSsoScimConfigInput = z.infer<
  typeof CreateSsoScimConfigSchema
>;
export type UpdateSsoScimConfigInput = z.infer<
  typeof UpdateSsoScimConfigSchema
>;
export type ValidateSsoAssertionInput = z.infer<
  typeof ValidateSsoAssertionSchema
>;
export type ScimSyncDiffInput = z.infer<typeof ScimSyncDiffSchema>;
