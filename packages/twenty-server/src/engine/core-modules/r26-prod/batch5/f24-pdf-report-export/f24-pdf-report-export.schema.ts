import { z } from 'zod';

export const F24_EVENT_TYPE =
  'com.meridian.r26.r01_deterministic_pdf_branded_report_export.v1';

export const F24_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/r01-deterministic-pdf-branded-report-export';

export const F24_ALIAS_ROUTE = 'api/v2/r26/f24/pdf-report-export';

export const F24_BRAND_THEME_ENUM = z.enum([
  'MERIDIAN_LIGHT',
  'MERIDIAN_DARK',
  'EXECUTIVE_SLATE',
  'CUSTOM',
]);

export const F24_PAGE_SIZE_ENUM = z.enum(['A4', 'LETTER']);

export const F24_ORIENTATION_ENUM = z.enum(['PORTRAIT', 'LANDSCAPE']);

export const F24_EXPORT_STAGE_ENUM = z.enum([
  'DRAFT',
  'COMPILED',
  'PUBLISHED',
  'ARCHIVED',
]);

export const F24_BRANDING_SCHEMA = z.object({
  organizationName: z.string().min(1).max(120),
  theme: F24_BRAND_THEME_ENUM.default('MERIDIAN_LIGHT'),
  primaryColorHex: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Must be a 6-digit hex color')
    .default('#1E3A8A'),
  accentColorHex: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Must be a 6-digit hex color')
    .default('#0F766E'),
  logoUrl: z.string().max(500).optional(),
  footerText: z.string().max(200).optional(),
  fontFamily: z.string().min(1).max(64).default('Inter'),
});

export type F24BrandingInput = z.infer<typeof F24_BRANDING_SCHEMA>;

export const F24_CELL_VALUE_SCHEMA = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

export const F24_SECTION_SCHEMA = z.object({
  id: z.string().min(1).max(64),
  heading: z.string().min(1).max(160),
  body: z.string().max(10_000),
  tableRows: z
    .array(z.record(z.string(), F24_CELL_VALUE_SCHEMA))
    .max(500)
    .optional(),
  estimatedHeightPx: z.number().int().min(20).max(20_000).optional(),
});

export type F24ReportSectionInput = z.infer<typeof F24_SECTION_SCHEMA>;

export const CreatePdfReportExportSchema = z.object({
  idempotencyKey: z.string().min(4).max(256).optional(),
  reportTitle: z.string().min(2).max(180),
  templateId: z.string().min(2).max(80).default('executive-summary-v1'),
  pageSize: F24_PAGE_SIZE_ENUM.default('A4'),
  orientation: F24_ORIENTATION_ENUM.default('PORTRAIT'),
  maxPages: z.number().int().min(1).max(200).default(20),
  branding: F24_BRANDING_SCHEMA,
  sections: z.array(F24_SECTION_SCHEMA).min(1).max(100),
  metadata: z.record(z.string(), z.unknown()).optional(),
  locale: z.string().min(2).max(16).default('en-US'),
  slaBudgetMs: z.number().positive().max(5000).default(900),
});

export type CreatePdfReportExportInput = z.infer<
  typeof CreatePdfReportExportSchema
>;

export const UpdatePdfReportExportSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reportTitle: z.string().min(2).max(180).optional(),
  maxPages: z.number().int().min(1).max(200).optional(),
  branding: F24_BRANDING_SCHEMA.partial().optional(),
  sections: z.array(F24_SECTION_SCHEMA).min(1).max(100).optional(),
  exportStage: F24_EXPORT_STAGE_ENUM.optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export type UpdatePdfReportExportInput = z.infer<
  typeof UpdatePdfReportExportSchema
>;

export const F24DegradedModeSchema = z.object({
  degraded: z.boolean(),
});
