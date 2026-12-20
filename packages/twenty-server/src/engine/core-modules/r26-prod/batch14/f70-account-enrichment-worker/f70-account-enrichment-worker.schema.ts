import { z } from 'zod';

export const F70_FEATURE_CODE = 'R26-F70' as const;
export const F70_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/autonomous-web-filing-account-enrichment-worker';
export const F70_ALIAS_ROUTE = 'api/v2/r26/f70/account-enrichment-worker';
export const F70_EVENT_TYPE =
  'com.meridian.r26.autonomous_web_filing_account_enrichment_worker.v1';

export const EnrichmentSourceSchema = z.enum([
  'R15_PUBLIC_CRAWL',
  'R24_FILING_INDEX',
  'SEC_EDGAR_10K',
  'COMPANY_CAREERS_PAGE',
  'PUBLIC_DNS_TECH_STACK',
]);

export const PublicBusinessSignalSchema = z.object({
  source: EnrichmentSourceSchema,
  observedAtIso: z.string().datetime(),
  fieldKey: z.string().trim().min(1).max(64),
  value: z.union([z.string().trim().min(1).max(500), z.number().finite()]),
  confidence: z.number().min(0).max(1),
  sourceUrl: z.string().url().optional(),
});

export const CreateAccountEnrichmentSchema = z.object({
  accountId: z.string().trim().min(1).max(128),
  companyDomain: z.string().trim().min(3).max(255),
  companyLegalName: z.string().trim().min(1).max(200),
  publicBusinessDataOnly: z.literal(true),
  ttlDays: z.number().int().min(1).max(30).default(30),
  evaluatedAtIso: z.string().datetime(),
  lastRefreshedAtIso: z.string().datetime().optional(),
  requiredFirmographicFields: z
    .array(z.string().trim().min(1).max(64))
    .min(1)
    .max(20)
    .default([
      'industry',
      'employeeCount',
      'annualRevenueUsd',
      'headquartersCountry',
      'techStack',
      'filingTicker',
    ]),
  signals: z.array(PublicBusinessSignalSchema).min(1).max(100),
});

export const UpdateAccountEnrichmentSchema = z.object({
  expectedVersion: z.number().int().positive(),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
  ttlDays: z.number().int().min(1).max(30).optional(),
  evaluatedAtIso: z.string().datetime().optional(),
  signals: z.array(PublicBusinessSignalSchema).min(1).max(100).optional(),
  forceRefresh: z.boolean().optional(),
});

export const F70DegradedModeSchema = z.object({
  degraded: z.boolean(),
  reason: z.string().trim().max(256).optional(),
});

export type PublicBusinessSignalInput = z.infer<
  typeof PublicBusinessSignalSchema
>;
export type CreateAccountEnrichmentInput = z.infer<
  typeof CreateAccountEnrichmentSchema
>;
export type UpdateAccountEnrichmentInput = z.infer<
  typeof UpdateAccountEnrichmentSchema
>;
export type F70DegradedModeInput = z.infer<typeof F70DegradedModeSchema>;
