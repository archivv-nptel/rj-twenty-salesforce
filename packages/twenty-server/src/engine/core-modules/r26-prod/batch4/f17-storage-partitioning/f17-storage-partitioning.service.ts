import { createHash, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  HttpException,
} from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeSha256AuditChecksum,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type BackupEncryptionMode,
  type BackupManifestObjectInput,
  type CreateStoragePartitionBackupInput,
  type F17StateStatus,
  type StorageRetentionPolicyInput,
  type StorageRetentionTier,
  type UpdateStoragePartitionBackupInput,
} from 'src/engine/core-modules/r26-prod/batch4/f17-storage-partitioning/f17-storage-partitioning.schema';
import { TypeOrmR26Batch4StateRepository } from 'src/engine/core-modules/r26-prod/batch4/repositories/r26-batch4-state.repository';

export interface F17PartitionBucketResult {
  tenantId: string;
  hashModulus: number;
  bucket: number;
  tenantHashSha256: string;
}

export interface F17PartitionDescriptor {
  schemaName: string;
  tableName: string;
  hashModulus: number;
  bucket: number;
  tenantHashSha256: string;
  rangePartitionKey: string;
  rangeStartIso: string;
  rangeEndIso: string;
  hashPartitionName: string;
  rangeSubpartitionName: string;
  hashPartitionDdl: string;
  rangeSubpartitionDdl: string;
  objectStoreBucket: string;
  objectStorePrefix: string;
}

export interface F17BackupManifestCore {
  tenantId: string;
  schemaName: string;
  tableName: string;
  bucket: number;
  rangePartitionKey: string;
  objectStoreBucket: string;
  objectStorePrefix: string;
  walLsn: string;
  encryptionMode: BackupEncryptionMode;
  objects: {
    objectKey: string;
    sizeBytes: number;
    sha256Hex: string;
    compression: string;
  }[];
}

export interface F17BackupManifestVerification {
  verified: true;
  manifestChecksumSha256: string;
  expectedChecksumProvided: boolean;
  objectCount: number;
  totalSizeBytes: number;
  walLsn: string;
  encryptionMode: BackupEncryptionMode;
  manifest: F17BackupManifestCore;
}

export interface F17RetentionReadinessEvaluation {
  tier: StorageRetentionTier;
  snapshotAgeDays: number;
  expired: boolean;
  daysUntilNextTier: number | null;
  actualRpoMinutes: number;
  targetRpoMinutes: number;
  rpoCompliant: boolean;
  estimatedRtoSeconds: number;
  targetRtoSeconds: number;
  rtoCompliant: boolean;
  restorePointReady: boolean;
}

export interface F17OperationResponse {
  feature: 'R26-F17';
  record: R26StateRow;
  replayed: boolean;
  cloudEvent: R26CloudEvent;
  partition: F17PartitionDescriptor;
  backupManifest: F17BackupManifestVerification;
  retention: F17RetentionReadinessEvaluation;
  latencyMs: number;
  indexedReadP95SlaMs: number;
  indexedReadWithinSla: boolean;
  fallback?: R26Ses2FallbackEnvelope;
}

const FEATURE_CODE = 'R26-F17' as const;
const EVENT_TYPE =
  'com.meridian.r26.postgres_object_store_partitioning_backup.v1';
const EVENT_SOURCE =
  '/api/v2/rj_twenty_salesforce/postgres-object-store-partitioning-backup';
export const F17_INDEXED_READ_P95_SLA_MS = 90;

const DEFAULT_TIER_RTO_SECONDS: Record<StorageRetentionTier, number> = {
  HOT: 30,
  WARM: 120,
  COLD: 600,
  ARCHIVED: 3600,
};

@Injectable()
export class R26F17StoragePartitioningService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(private readonly store: TypeOrmR26Batch4StateRepository) {}

  public setTenantDegraded(
    tenantId: string,
    degraded: boolean,
  ): {
    tenantId: string;
    degraded: boolean;
  } {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { tenantId, degraded };
  }

  /**
   * Deterministic SHA-256 tenant-hash partition bucket router.
   */
  public computePartitionBucket(
    tenantId: string,
    hashModulus: number,
  ): F17PartitionBucketResult {
    if (!tenantId.trim()) {
      throw new BadRequestException({
        code: 'INVALID_PARTITION_TENANT',
        message: 'tenantId must be a non-empty string for hash partitioning',
      });
    }
    if (
      !Number.isInteger(hashModulus) ||
      hashModulus < 2 ||
      hashModulus > 256
    ) {
      throw new BadRequestException({
        code: 'INVALID_HASH_MODULUS',
        message: 'hashModulus must be an integer between 2 and 256',
      });
    }

    const digest = createHash('sha256').update(tenantId, 'utf8').digest();
    const hashUint32 = digest.readUInt32BE(0);
    const bucket = hashUint32 % hashModulus;

    return {
      tenantId,
      hashModulus,
      bucket,
      tenantHashSha256: digest.toString('hex'),
    };
  }

  /**
   * Builds a composite tenant-hash + YYYY-MM time-range PostgreSQL partition descriptor
   * and corresponding object-store key prefix.
   */
  public buildPartitionDescriptor(params: {
    tenantId: string;
    schemaName: string;
    tableName: string;
    hashModulus: number;
    rangePartitionKey: string;
    objectStoreBucket: string;
  }): F17PartitionDescriptor {
    const bucketInfo = this.computePartitionBucket(
      params.tenantId,
      params.hashModulus,
    );
    const { rangeStartIso, rangeEndIso } = this.computeMonthRangeBounds(
      params.rangePartitionKey,
    );
    const bucketLabel = String(bucketInfo.bucket).padStart(3, '0');
    const rangeSuffix = params.rangePartitionKey.replace('-', '_');
    const hashPartitionName = `${params.tableName}_h${bucketLabel}`;
    const rangeSubpartitionName = `${hashPartitionName}_${rangeSuffix}`;

    const hashPartitionDdl =
      `CREATE TABLE IF NOT EXISTS "${params.schemaName}"."${hashPartitionName}" ` +
      `PARTITION OF "${params.schemaName}"."${params.tableName}" ` +
      `FOR VALUES WITH (MODULUS ${params.hashModulus}, REMAINDER ${bucketInfo.bucket}) ` +
      `PARTITION BY RANGE ("created_at");`;

    const rangeSubpartitionDdl =
      `CREATE TABLE IF NOT EXISTS "${params.schemaName}"."${rangeSubpartitionName}" ` +
      `PARTITION OF "${params.schemaName}"."${hashPartitionName}" ` +
      `FOR VALUES FROM ('${rangeStartIso}') TO ('${rangeEndIso}');`;

    const objectStorePrefix = `s3://${params.objectStoreBucket}/${params.tenantId}/p${bucketLabel}/${params.rangePartitionKey}/`;

    return {
      schemaName: params.schemaName,
      tableName: params.tableName,
      hashModulus: params.hashModulus,
      bucket: bucketInfo.bucket,
      tenantHashSha256: bucketInfo.tenantHashSha256,
      rangePartitionKey: params.rangePartitionKey,
      rangeStartIso,
      rangeEndIso,
      hashPartitionName,
      rangeSubpartitionName,
      hashPartitionDdl,
      rangeSubpartitionDdl,
      objectStoreBucket: params.objectStoreBucket,
      objectStorePrefix,
    };
  }

  /**
   * Builds a deterministic backup snapshot manifest and verifies its SHA-256 digest
   * using computeSha256AuditChecksum. Throws 400 BACKUP_INTEGRITY_MISMATCH on mismatch.
   */
  public buildAndVerifyBackupManifest(params: {
    tenantId: string;
    partition: F17PartitionDescriptor;
    walLsn: string;
    encryptionMode: BackupEncryptionMode;
    objects: readonly BackupManifestObjectInput[];
    expectedManifestChecksum?: string;
  }): F17BackupManifestVerification {
    const normalizedObjects = [...params.objects]
      .map((obj) => ({
        objectKey: obj.objectKey,
        sizeBytes: obj.sizeBytes,
        sha256Hex: obj.sha256Hex.toLowerCase(),
        compression: obj.compression,
      }))
      .sort((a, b) => a.objectKey.localeCompare(b.objectKey));

    const manifest: F17BackupManifestCore = {
      tenantId: params.tenantId,
      schemaName: params.partition.schemaName,
      tableName: params.partition.tableName,
      bucket: params.partition.bucket,
      rangePartitionKey: params.partition.rangePartitionKey,
      objectStoreBucket: params.partition.objectStoreBucket,
      objectStorePrefix: params.partition.objectStorePrefix,
      walLsn: params.walLsn,
      encryptionMode: params.encryptionMode,
      objects: normalizedObjects,
    };

    const manifestChecksumSha256 = computeSha256AuditChecksum(manifest);

    if (params.expectedManifestChecksum !== undefined) {
      const expectedNormalized = params.expectedManifestChecksum.toLowerCase();
      const actualBuf = Buffer.from(manifestChecksumSha256, 'hex');
      const expectedBuf = Buffer.from(expectedNormalized, 'hex');
      const matches =
        actualBuf.length === expectedBuf.length &&
        timingSafeEqual(actualBuf, expectedBuf);

      if (!matches) {
        throw new BadRequestException({
          code: 'BACKUP_INTEGRITY_MISMATCH',
          message:
            'Backup snapshot manifest SHA-256 checksum does not match expectedManifestChecksum',
          expectedChecksum: expectedNormalized,
          actualChecksum: manifestChecksumSha256,
        });
      }
    }

    const totalSizeBytes = normalizedObjects.reduce(
      (sum, obj) => sum + obj.sizeBytes,
      0,
    );

    return {
      verified: true,
      manifestChecksumSha256,
      expectedChecksumProvided: params.expectedManifestChecksum !== undefined,
      objectCount: normalizedObjects.length,
      totalSizeBytes,
      walLsn: params.walLsn,
      encryptionMode: params.encryptionMode,
      manifest,
    };
  }

  /**
   * Evaluates storage retention tier (HOT | WARM | COLD | ARCHIVED),
   * expiration status, and RPO/RTO restore-point readiness.
   */
  public evaluateRetentionAndRestoreReadiness(params: {
    snapshotAgeDays: number;
    actualRpoMinutes: number;
    measuredRtoSeconds?: number;
    retentionPolicy: StorageRetentionPolicyInput;
    checksumVerified: boolean;
  }): F17RetentionReadinessEvaluation {
    const { snapshotAgeDays, actualRpoMinutes, retentionPolicy } = params;

    let tier: StorageRetentionTier;
    let daysUntilNextTier: number | null;

    if (snapshotAgeDays <= retentionPolicy.hotDays) {
      tier = 'HOT';
      daysUntilNextTier = retentionPolicy.hotDays - snapshotAgeDays;
    } else if (snapshotAgeDays <= retentionPolicy.warmDays) {
      tier = 'WARM';
      daysUntilNextTier = retentionPolicy.warmDays - snapshotAgeDays;
    } else if (snapshotAgeDays <= retentionPolicy.coldDays) {
      tier = 'COLD';
      daysUntilNextTier = retentionPolicy.coldDays - snapshotAgeDays;
    } else {
      tier = 'ARCHIVED';
      daysUntilNextTier = null;
    }

    const expired = snapshotAgeDays > retentionPolicy.archiveRetentionDays;
    const estimatedRtoSeconds =
      params.measuredRtoSeconds ?? DEFAULT_TIER_RTO_SECONDS[tier];
    const rpoCompliant = actualRpoMinutes <= retentionPolicy.targetRpoMinutes;
    const rtoCompliant =
      estimatedRtoSeconds <= retentionPolicy.targetRtoSeconds;
    const restorePointReady =
      params.checksumVerified && !expired && rpoCompliant && rtoCompliant;

    return {
      tier,
      snapshotAgeDays,
      expired,
      daysUntilNextTier,
      actualRpoMinutes,
      targetRpoMinutes: retentionPolicy.targetRpoMinutes,
      rpoCompliant,
      estimatedRtoSeconds,
      targetRtoSeconds: retentionPolicy.targetRtoSeconds,
      rtoCompliant,
      restorePointReady,
    };
  }

  public async createPartitionBackup(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateStoragePartitionBackupInput,
  ): Promise<F17OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const partition = this.buildPartitionDescriptor({
      tenantId,
      schemaName: input.schemaName,
      tableName: input.tableName,
      hashModulus: input.hashModulus,
      rangePartitionKey: input.rangePartitionKey,
      objectStoreBucket: input.objectStoreBucket,
    });

    const backupManifest = this.buildAndVerifyBackupManifest({
      tenantId,
      partition,
      walLsn: input.walLsn,
      encryptionMode: input.encryptionMode,
      objects: input.objects,
      expectedManifestChecksum: input.expectedManifestChecksum,
    });

    const retention = this.evaluateRetentionAndRestoreReadiness({
      snapshotAgeDays: input.snapshotAgeDays,
      actualRpoMinutes: input.actualRpoMinutes,
      measuredRtoSeconds: input.measuredRtoSeconds,
      retentionPolicy: input.retentionPolicy,
      checksumVerified: backupManifest.verified,
    });

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const status: F17StateStatus = isDegraded
      ? 'DEGRADED'
      : retention.expired
        ? 'FAILED'
        : retention.tier === 'ARCHIVED'
          ? 'COMPLETED'
          : 'ACTIVE';

    const stage = isDegraded
      ? 'DEGRADED_BACKUP_SNAPSHOT_QUEUED'
      : retention.expired
        ? 'BACKUP_RETENTION_EXPIRED'
        : retention.restorePointReady
          ? 'PARTITION_BACKUP_VERIFIED'
          : 'PARTITION_BACKUP_RPO_RTO_WARNING';

    const payloadJson: Record<string, unknown> = {
      partition,
      backupManifest: {
        verified: backupManifest.verified,
        manifestChecksumSha256: backupManifest.manifestChecksumSha256,
        expectedChecksumProvided: backupManifest.expectedChecksumProvided,
        objectCount: backupManifest.objectCount,
        totalSizeBytes: backupManifest.totalSizeBytes,
        walLsn: backupManifest.walLsn,
        encryptionMode: backupManifest.encryptionMode,
        objects: backupManifest.manifest.objects,
      },
      retentionPolicy: input.retentionPolicy,
      retention,
      measuredRtoSeconds: input.measuredRtoSeconds ?? null,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage,
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
    const { record, replayed } = idempotentResult;

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    const indexedReadWithinSla = latencyMs < F17_INDEXED_READ_P95_SLA_MS;

    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${record.id}`,
      data: {
        id: record.id,
        status: record.status,
        replayed,
        tableName: partition.tableName,
        bucket: partition.bucket,
        hashModulus: partition.hashModulus,
        rangePartitionKey: partition.rangePartitionKey,
        manifestChecksumSha256: backupManifest.manifestChecksumSha256,
        retentionTier: retention.tier,
        restorePointReady: retention.restorePointReady,
        indexedReadWithinSla,
        auditChecksum: record.auditChecksum,
      },
    });

    return {
      feature: FEATURE_CODE,
      record,
      replayed,
      cloudEvent,
      partition,
      backupManifest,
      retention,
      latencyMs,
      indexedReadP95SlaMs: F17_INDEXED_READ_P95_SLA_MS,
      indexedReadWithinSla,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F17 object-store backup replication degraded; durable partition catalog fallback persisted',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async listPartitionBackups(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getPartitionBackupById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.findById(FEATURE_CODE, tenantId, id);
  }

  public async updatePartitionBackup(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateStoragePartitionBackupInput,
  ): Promise<F17OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const existing = await this.store.findById(FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} storage partition catalog ${id} not found for tenant`,
      });
    }

    const existingPayload = (existing.payloadJson ?? {}) as Record<
      string,
      unknown
    >;
    const partition = existingPayload.partition as F17PartitionDescriptor;
    const existingManifest = existingPayload.backupManifest as {
      walLsn: string;
      encryptionMode: BackupEncryptionMode;
      objects: BackupManifestObjectInput[];
    };
    const existingRetention = existingPayload.retention as
      | F17RetentionReadinessEvaluation
      | undefined;
    const retentionPolicy =
      input.retentionPolicy ??
      (existingPayload.retentionPolicy as StorageRetentionPolicyInput);

    const walLsn = input.walLsn ?? existingManifest.walLsn;
    const objects = input.objects ?? existingManifest.objects;
    const snapshotAgeDays =
      input.snapshotAgeDays ?? existingRetention?.snapshotAgeDays ?? 0;
    const actualRpoMinutes =
      input.actualRpoMinutes ?? existingRetention?.actualRpoMinutes ?? 5;
    const measuredRtoSeconds =
      input.measuredRtoSeconds ??
      (typeof existingPayload.measuredRtoSeconds === 'number'
        ? existingPayload.measuredRtoSeconds
        : undefined);

    const backupManifest = this.buildAndVerifyBackupManifest({
      tenantId,
      partition,
      walLsn,
      encryptionMode: existingManifest.encryptionMode,
      objects,
      expectedManifestChecksum: input.expectedManifestChecksum,
    });

    const retention = this.evaluateRetentionAndRestoreReadiness({
      snapshotAgeDays,
      actualRpoMinutes,
      measuredRtoSeconds,
      retentionPolicy,
      checksumVerified: backupManifest.verified,
    });

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const derivedStatus: F17StateStatus = isDegraded
      ? 'DEGRADED'
      : retention.expired
        ? 'FAILED'
        : retention.tier === 'ARCHIVED'
          ? 'COMPLETED'
          : 'ACTIVE';
    const nextStatus: F17StateStatus = input.status ?? derivedStatus;

    const stage = isDegraded
      ? 'DEGRADED_BACKUP_UPDATE_QUEUED'
      : retention.expired
        ? 'BACKUP_RETENTION_EXPIRED'
        : `RETENTION_TIER_${retention.tier}`;

    const updated = await this.store.updateOptimistic(FEATURE_CODE, {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payloadJson: {
        ...existingPayload,
        partition,
        backupManifest: {
          verified: backupManifest.verified,
          manifestChecksumSha256: backupManifest.manifestChecksumSha256,
          expectedChecksumProvided: backupManifest.expectedChecksumProvided,
          objectCount: backupManifest.objectCount,
          totalSizeBytes: backupManifest.totalSizeBytes,
          walLsn: backupManifest.walLsn,
          encryptionMode: backupManifest.encryptionMode,
          objects: backupManifest.manifest.objects,
        },
        retentionPolicy,
        retention,
        measuredRtoSeconds: measuredRtoSeconds ?? null,
        ...(input.note !== undefined ? { note: input.note } : {}),
        degradedFallbackUsed: isDegraded,
      },
      stage,
      unitsConsumed: 1,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    const indexedReadWithinSla = latencyMs < F17_INDEXED_READ_P95_SLA_MS;

    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${updated.id}`,
      data: {
        id: updated.id,
        version: updated.version,
        status: updated.status,
        tableName: partition.tableName,
        bucket: partition.bucket,
        rangePartitionKey: partition.rangePartitionKey,
        manifestChecksumSha256: backupManifest.manifestChecksumSha256,
        retentionTier: retention.tier,
        restorePointReady: retention.restorePointReady,
        indexedReadWithinSla,
        auditChecksum: updated.auditChecksum,
      },
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      replayed: false,
      cloudEvent,
      partition,
      backupManifest,
      retention,
      latencyMs,
      indexedReadP95SlaMs: F17_INDEXED_READ_P95_SLA_MS,
      indexedReadWithinSla,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F17 object-store backup replication degraded during catalog update',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async deletePartitionBackup(
    tenantId: string,
    actorId: string,
    id: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    const record = await this.store.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      return null;
    }
    const checkpoints = await this.store.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    const retention = record.payloadJson.retention as
      | F17RetentionReadinessEvaluation
      | undefined;

    return formatSseStream([
      ...checkpoints.map((ckpt) => ({
        id: ckpt.id,
        event: 'checkpoint',
        data: {
          sequenceNo: ckpt.sequenceNo,
          stage: ckpt.stage,
          digestSha256: ckpt.digestSha256,
        },
      })),
      {
        id: `${record.id}:v${record.version}`,
        event: 'state',
        data: {
          id: record.id,
          status: record.status,
          version: record.version,
          retentionTier: retention?.tier ?? null,
          restorePointReady: retention?.restorePointReady ?? null,
          auditChecksum: record.auditChecksum,
        },
      },
    ]);
  }

  public async getUsageSummary(
    tenantId: string,
  ): Promise<{ totalUnits: number; totalEvents: number }> {
    return this.store.getUsageSummary(FEATURE_CODE, tenantId);
  }

  private computeMonthRangeBounds(rangePartitionKey: string): {
    rangeStartIso: string;
    rangeEndIso: string;
  } {
    const [yearStr, monthStr] = rangePartitionKey.split('-');
    const year = Number.parseInt(yearStr, 10);
    const month = Number.parseInt(monthStr, 10);
    const nextYear = month === 12 ? year + 1 : year;
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextMonthPadded = String(nextMonth).padStart(2, '0');

    return {
      rangeStartIso: `${year}-${monthStr}-01T00:00:00Z`,
      rangeEndIso: `${nextYear}-${nextMonthPadded}-01T00:00:00Z`,
    };
  }
}
