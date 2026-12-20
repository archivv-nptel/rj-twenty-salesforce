import { z } from 'zod';

export const F37_FEATURE_CODE = 'R26-F37' as const;

export const F37_EVENT_TYPE =
  'com.meridian.r26.cross_org_federated_sharing_data_marketplace.v1' as const;

export const F37_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/cross-org-federated-sharing-data-marketplace' as const;

export const F37_ALIAS_ROUTE = 'api/v2/r26/f37/cross-org-federation' as const;

export const F37_NEGOTIATION_SLA_MS = 50;

export const FederationDataClassificationSchema = z.enum([
  'PUBLIC',
  'PARTNER',
  'RESTRICTED',
]);

export const FederationCapabilitySchema = z.string().trim().min(2).max(128);

export const HttpsEndpointUrlSchema = z
  .string()
  .url()
  .max(512)
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'peerEndpointUrl must use https:// scheme' },
  );

export const CreateFederationLinkSchema = z.object({
  peerOrgId: z.string().trim().min(2).max(128),
  peerEndpointUrl: HttpsEndpointUrlSchema,
  sharedCapabilities: z.array(FederationCapabilitySchema).min(1).max(24),
  dataClassification: FederationDataClassificationSchema,
  handshakeNonce: z.string().trim().min(8).max(128),
  measuredNegotiationMs: z.number().nonnegative().max(10_000).default(18),
  slaNegotiationMs: z
    .number()
    .positive()
    .max(5_000)
    .default(F37_NEGOTIATION_SLA_MS),
  tokenTtlSeconds: z.number().int().min(60).max(86_400).default(3600),
});

export const UpdateFederationLinkSchema = z.object({
  expectedVersion: z.number().int().min(1),
  revoked: z.boolean().optional(),
  sharedCapabilities: z
    .array(FederationCapabilitySchema)
    .min(1)
    .max(24)
    .optional(),
  measuredNegotiationMs: z.number().nonnegative().max(10_000).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F37DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type FederationDataClassification = z.infer<
  typeof FederationDataClassificationSchema
>;
export type CreateFederationLinkInput = z.infer<
  typeof CreateFederationLinkSchema
>;
export type UpdateFederationLinkInput = z.infer<
  typeof UpdateFederationLinkSchema
>;
export type F37DegradedModeInput = z.infer<typeof F37DegradedModeSchema>;
