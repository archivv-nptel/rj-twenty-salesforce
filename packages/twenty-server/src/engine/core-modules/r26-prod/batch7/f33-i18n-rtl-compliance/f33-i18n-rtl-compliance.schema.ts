import { z } from 'zod';

export const F33_EVENT_TYPE =
  'com.meridian.r26.full_i18n_rtl_regional_compliance_pack.v1' as const;

export const F33_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/full-i18n-rtl-regional-compliance-pack' as const;

export const F33_ALIAS_ROUTE = 'api/v2/r26/f33/i18n-rtl-compliance' as const;

export const F33_DEFAULT_MAX_GZIP_BYTES = 15_360;

export const CreateI18nBundleSchema = z.object({
  locale: z
    .string()
    .trim()
    .min(2)
    .max(35)
    .regex(/^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{2,8})*$/),
  namespace: z.string().trim().min(1).max(80).default('core'),
  regionCode: z.string().trim().min(2).max(16).default('GLOBAL'),
  complianceProfiles: z
    .array(
      z.enum([
        'GDPR',
        'CCPA',
        'DPDP_IN',
        'PDPL_SA',
        'LGPD_BR',
        'PIPL_CN',
        'HIPAA',
      ]),
    )
    .max(10)
    .default([]),
  messages: z
    .record(z.string().min(1).max(160), z.string().max(4000))
    .refine((obj) => Object.keys(obj).length > 0, {
      message: 'messages catalog must contain at least one key',
    }),
  maxGzipBytes: z
    .number()
    .int()
    .positive()
    .max(102_400)
    .default(F33_DEFAULT_MAX_GZIP_BYTES),
});

export const UpdateI18nBundleSchema = z.object({
  expectedVersion: z.number().int().min(1),
  messages: z
    .record(z.string().min(1).max(160), z.string().max(4000))
    .refine((obj) => Object.keys(obj).length > 0, {
      message: 'messages catalog must contain at least one key',
    })
    .optional(),
  complianceProfiles: z
    .array(
      z.enum([
        'GDPR',
        'CCPA',
        'DPDP_IN',
        'PDPL_SA',
        'LGPD_BR',
        'PIPL_CN',
        'HIPAA',
      ]),
    )
    .max(10)
    .optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F33DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type CreateI18nBundleInput = z.infer<typeof CreateI18nBundleSchema>;
export type UpdateI18nBundleInput = z.infer<typeof UpdateI18nBundleSchema>;
