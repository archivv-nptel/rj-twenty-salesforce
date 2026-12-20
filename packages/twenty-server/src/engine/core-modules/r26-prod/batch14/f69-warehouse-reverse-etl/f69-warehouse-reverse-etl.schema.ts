import { z } from 'zod';

export const F69_FEATURE_CODE = 'R26-F69' as const;
export const F69_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/bidirectional-warehouse-reverse-etl-snowflake-bq-ch';
export const F69_ALIAS_ROUTE = 'api/v2/r26/f69/warehouse-reverse-etl';
export const F69_EVENT_TYPE =
  'com.meridian.r26.bidirectional_warehouse_reverse_etl_snowflake_bq_ch.v1';

export const WarehouseEngineSchema = z.enum([
  'SNOWFLAKE',
  'BIGQUERY',
  'CLICKHOUSE',
]);

export const SyncDirectionSchema = z.enum([
  'WAREHOUSE_TO_CRM',
  'CRM_TO_WAREHOUSE',
  'BIDIRECTIONAL',
]);

export const ColumnMappingSchema = z.object({
  sourceColumn: z.string().min(1).max(128),
  targetCrmField: z.string().min(1).max(128),
  transform: z
    .enum(['DIRECT', 'LOWERCASE', 'TRIM', 'HASH_SHA256', 'CAST_NUMERIC'])
    .default('DIRECT'),
  sensitive: z.boolean().default(false),
});

export const CreateWarehouseReverseEtlSchema = z.object({
  pipelineName: z.string().min(2).max(128),
  engine: WarehouseEngineSchema,
  syncDirection: SyncDirectionSchema.default('BIDIRECTIONAL'),
  sourceTable: z.string().min(2).max(256),
  targetObject: z.string().min(2).max(128),
  watermarkColumn: z.string().min(1).max(128),
  lastWatermarkCursor: z.string().min(1).max(256).optional(),
  nextWatermarkCursor: z.string().min(1).max(256).optional(),
  estimatedRowCount: z.number().int().min(0).max(50_000_000),
  batchSize: z.number().int().min(100).max(50_000).default(5000),
  columnMappings: z.array(ColumnMappingSchema).min(1).max(250),
});

export const UpdateWarehouseReverseEtlSchema = z.object({
  expectedVersion: z.number().int().min(1),
  syncDirection: SyncDirectionSchema.optional(),
  lastWatermarkCursor: z.string().min(1).max(256).optional(),
  nextWatermarkCursor: z.string().min(1).max(256).optional(),
  estimatedRowCount: z.number().int().min(0).max(50_000_000).optional(),
  batchSize: z.number().int().min(100).max(50_000).optional(),
  columnMappings: z.array(ColumnMappingSchema).min(1).max(250).optional(),
  status: z
    .enum(['PENDING', 'ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED'])
    .optional(),
});

export const F69DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type WarehouseEngine = z.infer<typeof WarehouseEngineSchema>;
export type SyncDirection = z.infer<typeof SyncDirectionSchema>;
export type ColumnMapping = z.infer<typeof ColumnMappingSchema>;
export type CreateWarehouseReverseEtlInput = z.infer<
  typeof CreateWarehouseReverseEtlSchema
>;
export type UpdateWarehouseReverseEtlInput = z.infer<
  typeof UpdateWarehouseReverseEtlSchema
>;
