import { z } from 'zod';

const PG_IDENTIFIER_REGEX = /^[a-z][a-z0-9_]{1,62}$/;
const RANGE_PARTITION_KEY_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const OBJECT_STORE_BUCKET_REGEX = /^[a-z0-9][a-z0-9.-]{1,126}[a-z0-9]$/;
const HEX_SHA256_REGEX = /^[a-f0-9]{64}$/i;

export const StorageRetentionTierSchema = z.enum([
  'HOT',
  'WARM',
  'COLD',
  'ARCHIVED',
]);

export const F17StateStatusSchema = z.enum([
  'ACTIVE',
  'DEGRADED',
  'COMPLETED',
  'FAILED',
]);

export const BackupObjectCompressionSchema = z.enum(['none', 'gzip', 'zstd']);

export const BackupEncryptionModeSchema = z.enum(['AES-256-GCM', 'KMS-CMK']);

export const BackupManifestObjectSchema = z.object({
  objectKey: z.string().min(1).max(512),
  sizeBytes: z.number().int().min(0),
  sha256Hex: z
    .string()
    .regex(
      HEX_SHA256_REGEX,
      'sha256Hex must be a valid 64-character hex SHA-256 digest',
    ),
  compression: BackupObjectCompressionSchema.default('zstd'),
});

export const StorageRetentionPolicySchema = z
  .object({
    hotDays: z.number().int().min(1).max(365).default(7),
    warmDays: z.number().int().min(2).max(730).default(30),
    coldDays: z.number().int().min(3).max(1825).default(90),
    archiveRetentionDays: z.number().int().min(7).max(3650).default(365),
    targetRpoMinutes: z.number().int().min(1).max(1440).default(15),
    targetRtoSeconds: z.number().int().min(10).max(86400).default(300),
  })
  .refine(
    (policy) =>
      policy.hotDays <= policy.warmDays &&
      policy.warmDays <= policy.coldDays &&
      policy.coldDays <= policy.archiveRetentionDays,
    {
      message:
        'Retention tier thresholds must satisfy hotDays <= warmDays <= coldDays <= archiveRetentionDays',
    },
  );

export const CreateStoragePartitionBackupSchema = z.object({
  schemaName: z
    .string()
    .regex(
      PG_IDENTIFIER_REGEX,
      'schemaName must be a valid lowercase PostgreSQL identifier',
    )
    .default('core'),
  tableName: z
    .string()
    .regex(
      PG_IDENTIFIER_REGEX,
      'tableName must be a valid lowercase PostgreSQL identifier',
    ),
  hashModulus: z.number().int().min(2).max(256).default(16),
  rangePartitionKey: z
    .string()
    .regex(
      RANGE_PARTITION_KEY_REGEX,
      'rangePartitionKey must follow YYYY-MM format',
    ),
  objectStoreBucket: z
    .string()
    .min(3)
    .max(128)
    .regex(
      OBJECT_STORE_BUCKET_REGEX,
      'objectStoreBucket must be a valid lowercase bucket name',
    ),
  walLsn: z.string().min(3).max(64).default('0/16B3748'),
  encryptionMode: BackupEncryptionModeSchema.default('AES-256-GCM'),
  snapshotAgeDays: z.number().int().min(0).max(5000).default(0),
  actualRpoMinutes: z.number().int().min(0).max(10080).default(5),
  measuredRtoSeconds: z.number().int().min(1).max(86400).optional(),
  objects: z.array(BackupManifestObjectSchema).min(1).max(500),
  expectedManifestChecksum: z
    .string()
    .regex(
      HEX_SHA256_REGEX,
      'expectedManifestChecksum must be a valid 64-character hex SHA-256 digest',
    )
    .optional(),
  retentionPolicy: StorageRetentionPolicySchema.default({
    hotDays: 7,
    warmDays: 30,
    coldDays: 90,
    archiveRetentionDays: 365,
    targetRpoMinutes: 15,
    targetRtoSeconds: 300,
  }),
  idempotencyKey: z.string().min(4).max(256).optional(),
});

export const UpdateStoragePartitionBackupSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: F17StateStatusSchema.optional(),
  snapshotAgeDays: z.number().int().min(0).max(5000).optional(),
  actualRpoMinutes: z.number().int().min(0).max(10080).optional(),
  measuredRtoSeconds: z.number().int().min(1).max(86400).optional(),
  retentionPolicy: StorageRetentionPolicySchema.optional(),
  objects: z.array(BackupManifestObjectSchema).min(1).max(500).optional(),
  expectedManifestChecksum: z
    .string()
    .regex(
      HEX_SHA256_REGEX,
      'expectedManifestChecksum must be a valid 64-character hex SHA-256 digest',
    )
    .optional(),
  walLsn: z.string().min(3).max(64).optional(),
  note: z.string().max(500).optional(),
});

export const F17DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type StorageRetentionTier = z.infer<typeof StorageRetentionTierSchema>;
export type F17StateStatus = z.infer<typeof F17StateStatusSchema>;
export type BackupObjectCompression = z.infer<
  typeof BackupObjectCompressionSchema
>;
export type BackupEncryptionMode = z.infer<typeof BackupEncryptionModeSchema>;
export type BackupManifestObjectInput = z.infer<
  typeof BackupManifestObjectSchema
>;
export type StorageRetentionPolicyInput = z.infer<
  typeof StorageRetentionPolicySchema
>;
export type CreateStoragePartitionBackupInput = z.infer<
  typeof CreateStoragePartitionBackupSchema
>;
export type UpdateStoragePartitionBackupInput = z.infer<
  typeof UpdateStoragePartitionBackupSchema
>;
