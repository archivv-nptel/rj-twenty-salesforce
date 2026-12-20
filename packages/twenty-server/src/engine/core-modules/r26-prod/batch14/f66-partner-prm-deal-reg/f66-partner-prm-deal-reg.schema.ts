import { z } from 'zod';

export const F66_FEATURE_CODE = 'R26-F66' as const;
export const F66_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/partner-channel-prm-deal-registration-portal';
export const F66_ALIAS_ROUTE = 'api/v2/r26/f66/partner-prm-deal-reg';
export const F66_EVENT_TYPE =
  'com.meridian.r26.partner_channel_prm_deal_registration_portal.v1';

export const PartnerTierSchema = z.enum([
  'REGISTERED',
  'SILVER',
  'GOLD',
  'PLATINUM',
]);

export const ExistingClaimSchema = z.object({
  claimId: z.string().trim().min(1).max(128),
  partnerId: z.string().trim().min(1).max(128),
  prospectDomain: z.string().trim().min(3).max(255),
  protectionExpiresAtIso: z.string().datetime(),
  status: z.enum(['APPROVED', 'PENDING', 'EXPIRED', 'REJECTED']),
});

export const CreatePartnerDealRegSchema = z.object({
  partnerId: z.string().trim().min(1).max(128),
  partnerOrgName: z.string().trim().min(1).max(200),
  partnerTier: PartnerTierSchema.default('SILVER'),
  r22PartnerRoleScope: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .default('partner:deal_reg:isolated'),
  prospectCompanyName: z.string().trim().min(1).max(200),
  prospectDomain: z.string().trim().min(3).max(255),
  estimatedArrUsd: z.number().finite().positive().max(100_000_000),
  currency: z.string().trim().length(3).default('USD'),
  protectionWindowDays: z.number().int().min(30).max(365).default(90),
  registeredAtIso: z.string().datetime(),
  existingActiveClaims: z.array(ExistingClaimSchema).max(200).default([]),
  r20PayoutAccountId: z.string().trim().min(1).max(128).optional(),
});

export const UpdatePartnerDealRegSchema = z.object({
  expectedVersion: z.number().int().positive(),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
  partnerTier: PartnerTierSchema.optional(),
  estimatedArrUsd: z.number().finite().positive().max(100_000_000).optional(),
  protectionWindowDays: z.number().int().min(30).max(365).optional(),
  r20PayoutAccountId: z.string().trim().min(1).max(128).optional(),
  approvalNote: z.string().trim().max(500).optional(),
});

export const F66DegradedModeSchema = z.object({
  degraded: z.boolean(),
  reason: z.string().trim().max(256).optional(),
});

export type PartnerTier = z.infer<typeof PartnerTierSchema>;
export type ExistingClaimInput = z.infer<typeof ExistingClaimSchema>;
export type CreatePartnerDealRegInput = z.infer<
  typeof CreatePartnerDealRegSchema
>;
export type UpdatePartnerDealRegInput = z.infer<
  typeof UpdatePartnerDealRegSchema
>;
export type F66DegradedModeInput = z.infer<typeof F66DegradedModeSchema>;
