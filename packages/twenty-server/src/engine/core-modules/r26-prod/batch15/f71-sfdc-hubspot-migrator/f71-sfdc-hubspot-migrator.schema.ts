import { z } from 'zod';

export const F71_FEATURE_CODE = 'R26-F71' as const;
export const F71_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/zero-downtime-salesforce-hubspot-one-click-migrator';
export const F71_ALIAS_ROUTE = 'api/v2/r26/f71/sfdc-hubspot-migrator';
export const F71_EVENT_TYPE =
  'com.meridian.r26.zero_downtime_salesforce_hubspot_one_click_migrator.v1';

export const F71_SOURCE_CRM_ENUM = z.enum(['SALESFORCE', 'HUBSPOT']);
export const F71_MIGRATION_MODE_ENUM = z.enum([
  'BULK_API_2_0_RESUMABLE',
  'CDC_SHADOW_SYNC',
  'CUTOVER_VERIFY',
]);

export const F71_OBJECT_MAPPING_SCHEMA = z.object({
  sourceObject: z.string().min(1).max(64),
  targetTable: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/, 'targetTable must be lowercase snake_case'),
  dependsOn: z.array(z.string().min(1).max(64)).default([]),
  estimatedRowCount: z.number().int().min(1).max(50_000_000),
  fieldMappings: z
    .array(
      z.object({
        sourceField: z.string().min(1).max(64),
        targetColumn: z
          .string()
          .min(1)
          .max(64)
          .regex(
            /^[a-z][a-z0-9_]*$/,
            'targetColumn must be lowercase snake_case',
          ),
        pgType: z.enum([
          'text',
          'integer',
          'numeric(18,2)',
          'boolean',
          'timestamptz',
          'uuid',
          'jsonb',
        ]),
        r38FormulaExpr: z.string().max(256).optional(),
      }),
    )
    .min(1)
    .max(100),
});

export const CREATE_MIGRATION_JOB_SCHEMA = z.object({
  jobName: z.string().min(2).max(128),
  sourceCrm: F71_SOURCE_CRM_ENUM,
  sourceOrgId: z.string().min(3).max(128),
  migrationMode: F71_MIGRATION_MODE_ENUM.default('BULK_API_2_0_RESUMABLE'),
  transientOAuthToken: z.string().min(16).max(512),
  targetRecordsPerHour: z
    .number()
    .int()
    .min(10_000)
    .max(5_000_000)
    .default(1_000_000),
  bulkBatchSize: z.number().int().min(100).max(100_000).default(10_000),
  resumeCursor: z.string().max(256).optional(),
  objects: z.array(F71_OBJECT_MAPPING_SCHEMA).min(1).max(25),
});

export const UPDATE_MIGRATION_JOB_SCHEMA = z.object({
  expectedVersion: z.number().int().positive(),
  status: z.enum(['ACTIVE', 'COMPLETED', 'DEGRADED', 'FAILED']).optional(),
  migrationMode: F71_MIGRATION_MODE_ENUM.optional(),
  resumeCursor: z.string().min(1).max(256).optional(),
  migratedRecordCount: z.number().int().min(0).max(50_000_000).optional(),
  apiLimitHitCount: z.number().int().min(0).max(10_000).optional(),
});

export const DEGRADED_TOGGLE_SCHEMA = z.object({
  degraded: z.boolean(),
});

export type CreateMigrationJobInput = z.infer<
  typeof CREATE_MIGRATION_JOB_SCHEMA
>;
export type UpdateMigrationJobInput = z.infer<
  typeof UPDATE_MIGRATION_JOB_SCHEMA
>;
