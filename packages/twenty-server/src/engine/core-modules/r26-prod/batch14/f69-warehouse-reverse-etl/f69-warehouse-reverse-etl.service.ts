import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F69_ALIAS_ROUTE,
  F69_EVENT_TYPE,
  F69_FEATURE_CODE,
  type ColumnMapping,
  type CreateWarehouseReverseEtlInput,
  type SyncDirection,
  type UpdateWarehouseReverseEtlInput,
  type WarehouseEngine,
} from 'src/engine/core-modules/r26-prod/batch14/f69-warehouse-reverse-etl/f69-warehouse-reverse-etl.schema';
import { TypeOrmR26Batch14StateRepository } from 'src/engine/core-modules/r26-prod/batch14/repositories/r26-batch14-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export type CopyUpsertBatchChunk = {
  batchIndex: number;
  offsetStart: number;
  offsetEnd: number;
  rowCount: number;
  copyStrategy: 'POSTGRES_COPY_UPSERT';
};

export type EncryptedColumnMapEnvelope = {
  algorithm: 'aes-256-gcm';
  columnMapCiphertext: string;
  ivHex: string;
  authTagHex: string;
};

export type WarehouseReverseEtlPlanResult = {
  pipelineName: string;
  engine: WarehouseEngine;
  syncDirection: SyncDirection;
  sourceTable: string;
  targetObject: string;
  watermarkColumn: string;
  lastWatermarkCursor: string;
  nextWatermarkCursor: string;
  estimatedRowCount: number;
  batchSize: number;
  batchCount: number;
  copyBatchPlan: CopyUpsertBatchChunk[];
  estimatedLagSeconds: number;
  slaWithin5MinLag: boolean;
  columnMapCiphertext: string;
  ivHex: string;
  authTagHex: string;
  mappedColumnCount: number;
  columnMapDigestSha256: string;
  syncPlanDigestSha256: string;
  attestationHmac: string;
};

const ENGINE_THROUGHPUT_ROWS_PER_SEC: Record<WarehouseEngine, number> = {
  SNOWFLAKE: 4500,
  BIGQUERY: 4000,
  CLICKHOUSE: 6500,
};

const DIRECTION_OVERHEAD_MULTIPLIER: Record<SyncDirection, number> = {
  WAREHOUSE_TO_CRM: 1.0,
  CRM_TO_WAREHOUSE: 1.0,
  BIDIRECTIONAL: 1.35,
};

export function deriveTenantColumnMapKey(
  signingSecret: string,
  tenantId: string,
): Buffer {
  return createHash('sha256')
    .update(`${signingSecret}${tenantId}`, 'utf8')
    .digest();
}

export function encryptColumnMappings(
  signingSecret: string,
  tenantId: string,
  columnMappings: readonly ColumnMapping[],
): EncryptedColumnMapEnvelope {
  const key = deriveTenantColumnMapKey(signingSecret, tenantId);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify(columnMappings);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return {
    algorithm: 'aes-256-gcm',
    columnMapCiphertext: encrypted.toString('hex'),
    ivHex: iv.toString('hex'),
    authTagHex: authTag.toString('hex'),
  };
}

export function decryptColumnMappings(
  signingSecret: string,
  tenantId: string,
  envelope: EncryptedColumnMapEnvelope,
): ColumnMapping[] {
  const key = deriveTenantColumnMapKey(signingSecret, tenantId);
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(envelope.ivHex, 'hex'),
  );
  decipher.setAuthTag(Buffer.from(envelope.authTagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(envelope.columnMapCiphertext, 'hex')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8')) as ColumnMapping[];
}

function validateNoDuplicateTargetFields(
  columnMappings: readonly ColumnMapping[],
): void {
  const seenTargets = new Set<string>();
  for (const mapping of columnMappings) {
    const normalized = mapping.targetCrmField.trim().toLowerCase();
    if (seenTargets.has(normalized)) {
      throw new BadRequestException(
        `Duplicate targetCrmField '${mapping.targetCrmField}' in columnMappings`,
      );
    }
    seenTargets.add(normalized);
  }
}

export function buildWarehouseReverseEtlPlan(
  tenantId: string,
  input: CreateWarehouseReverseEtlInput,
  signingSecret: string,
): WarehouseReverseEtlPlanResult {
  validateNoDuplicateTargetFields(input.columnMappings);

  const batchSize = input.batchSize ?? 5000;
  const totalRows = input.estimatedRowCount;
  const batchCount = totalRows === 0 ? 0 : Math.ceil(totalRows / batchSize);

  const previewChunksLimit = Math.min(batchCount, 50);
  const copyBatchPlan: CopyUpsertBatchChunk[] = [];
  for (let i = 0; i < previewChunksLimit; i += 1) {
    const offsetStart = i * batchSize;
    const offsetEnd = Math.min(offsetStart + batchSize, totalRows);
    copyBatchPlan.push({
      batchIndex: i + 1,
      offsetStart,
      offsetEnd,
      rowCount: offsetEnd - offsetStart,
      copyStrategy: 'POSTGRES_COPY_UPSERT',
    });
  }

  const rowsPerSec = ENGINE_THROUGHPUT_ROWS_PER_SEC[input.engine];
  const multiplier = DIRECTION_OVERHEAD_MULTIPLIER[input.syncDirection];
  const rawLagSeconds =
    totalRows === 0 ? 0 : Math.ceil((totalRows / rowsPerSec) * multiplier) + 2;
  const estimatedLagSeconds = rawLagSeconds;
  const slaWithin5MinLag = estimatedLagSeconds <= 300;

  const lastWatermarkCursor = input.lastWatermarkCursor ?? 'GENESIS';
  const nextWatermarkCursor =
    input.nextWatermarkCursor ??
    `${input.watermarkColumn}:${totalRows}:b${batchCount}`;

  const encryptedEnvelope = encryptColumnMappings(
    signingSecret,
    tenantId,
    input.columnMappings,
  );

  const columnMapDigestSha256 = createHash('sha256')
    .update(JSON.stringify(input.columnMappings), 'utf8')
    .digest('hex');

  const syncPlanDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        tenantId,
        pipelineName: input.pipelineName,
        engine: input.engine,
        syncDirection: input.syncDirection,
        sourceTable: input.sourceTable,
        targetObject: input.targetObject,
        watermarkColumn: input.watermarkColumn,
        lastWatermarkCursor,
        nextWatermarkCursor,
        estimatedRowCount: totalRows,
        batchSize,
        batchCount,
        estimatedLagSeconds,
        slaWithin5MinLag,
        mappedColumnCount: input.columnMappings.length,
        columnMapDigestSha256,
      }),
      'utf8',
    )
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    signingSecret,
    `${F69_FEATURE_CODE}:${tenantId}:${syncPlanDigestSha256}`,
  );

  return {
    pipelineName: input.pipelineName,
    engine: input.engine,
    syncDirection: input.syncDirection,
    sourceTable: input.sourceTable,
    targetObject: input.targetObject,
    watermarkColumn: input.watermarkColumn,
    lastWatermarkCursor,
    nextWatermarkCursor,
    estimatedRowCount: totalRows,
    batchSize,
    batchCount,
    copyBatchPlan,
    estimatedLagSeconds,
    slaWithin5MinLag,
    columnMapCiphertext: encryptedEnvelope.columnMapCiphertext,
    ivHex: encryptedEnvelope.ivHex,
    authTagHex: encryptedEnvelope.authTagHex,
    mappedColumnCount: input.columnMappings.length,
    columnMapDigestSha256,
    syncPlanDigestSha256,
    attestationHmac,
  };
}

type StoredF69Payload = {
  pipelineName: string;
  engine: WarehouseEngine;
  syncDirection: SyncDirection;
  sourceTable: string;
  targetObject: string;
  watermarkColumn: string;
  lastWatermarkCursor: string;
  nextWatermarkCursor: string;
  estimatedRowCount: number;
  batchSize: number;
  batchCount: number;
  estimatedLagSeconds: number;
  slaWithin5MinLag: boolean;
  mappedColumnCount: number;
  columnMapDigestSha256: string;
  syncPlanDigestSha256: string;
  attestationHmac: string;
  encryptedEnvelope: EncryptedColumnMapEnvelope;
  degradedFallbackUsed: boolean;
};

@Injectable()
export class R26F69WarehouseReverseEtlService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch14StateRepository)
    private readonly store: TypeOrmR26Batch14StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F69_FEATURE_CODE,
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createSyncPipeline(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateWarehouseReverseEtlInput,
  ): Promise<{
    feature: typeof F69_FEATURE_CODE;
    replayed: boolean;
    record: R26StateRow;
    syncPlan: WarehouseReverseEtlPlanResult;
    cloudEvent: ReturnType<typeof buildCloudEvent>;
    measuredLatencyMs: number;
    fallback?: R26Ses2FallbackEnvelope;
  }> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const syncPlan = buildWarehouseReverseEtlPlan(
      tenantId,
      input,
      signingSecret,
    );

    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'COMPLETED';
    const payloadJson: StoredF69Payload = {
      pipelineName: syncPlan.pipelineName,
      engine: syncPlan.engine,
      syncDirection: syncPlan.syncDirection,
      sourceTable: syncPlan.sourceTable,
      targetObject: syncPlan.targetObject,
      watermarkColumn: syncPlan.watermarkColumn,
      lastWatermarkCursor: syncPlan.lastWatermarkCursor,
      nextWatermarkCursor: syncPlan.nextWatermarkCursor,
      estimatedRowCount: syncPlan.estimatedRowCount,
      batchSize: syncPlan.batchSize,
      batchCount: syncPlan.batchCount,
      estimatedLagSeconds: syncPlan.estimatedLagSeconds,
      slaWithin5MinLag: syncPlan.slaWithin5MinLag,
      mappedColumnCount: syncPlan.mappedColumnCount,
      columnMapDigestSha256: syncPlan.columnMapDigestSha256,
      syncPlanDigestSha256: syncPlan.syncPlanDigestSha256,
      attestationHmac: syncPlan.attestationHmac,
      encryptedEnvelope: {
        algorithm: 'aes-256-gcm',
        columnMapCiphertext: syncPlan.columnMapCiphertext,
        ivHex: syncPlan.ivHex,
        authTagHex: syncPlan.authTagHex,
      },
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(F69_FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson: payloadJson as unknown as Record<string, unknown>,
        stage: isDegraded
          ? 'DEGRADED_SYNC_QUEUED_LOCAL'
          : `SYNC_PLANNED_${input.engine}_${input.syncDirection}`,
        unitsConsumed: Math.max(1, syncPlan.batchCount),
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const { record, replayed } = idempotentResult;
    const measuredLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const cloudEvent = buildCloudEvent({
      eventType: F69_EVENT_TYPE,
      source: `/${F69_ALIAS_ROUTE}`,
      subject: record.id,
      data: {
        tenantId,
        pipelineName: syncPlan.pipelineName,
        engine: syncPlan.engine,
        syncDirection: syncPlan.syncDirection,
        batchCount: syncPlan.batchCount,
        estimatedLagSeconds: syncPlan.estimatedLagSeconds,
        slaWithin5MinLag: syncPlan.slaWithin5MinLag,
        mappedColumnCount: syncPlan.mappedColumnCount,
        syncPlanDigestSha256: syncPlan.syncPlanDigestSha256,
        replayed,
      },
    });

    if (isDegraded) {
      return {
        feature: F69_FEATURE_CODE,
        replayed,
        record,
        syncPlan,
        cloudEvent,
        measuredLatencyMs,
        fallback: buildSes2FallbackEnvelope(
          `Warehouse connector ${input.engine} degraded; reverse-ETL plan staged locally`,
          startMs,
        ),
      };
    }

    return {
      feature: F69_FEATURE_CODE,
      replayed,
      record,
      syncPlan,
      cloudEvent,
      measuredLatencyMs,
    };
  }

  public async listSyncPipelines(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.store.listByTenant(F69_FEATURE_CODE, tenantId);
    return {
      feature: F69_FEATURE_CODE,
      tenantId,
      count: items.length,
      items,
    };
  }

  public async getSyncPipeline(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F69_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(
        `Warehouse reverse-ETL pipeline '${id}' not found`,
      );
    }
    return { feature: F69_FEATURE_CODE, record };
  }

  public async streamSyncPipeline(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F69_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(
        `Warehouse reverse-ETL pipeline '${id}' not found`,
      );
    }
    const checkpoints = await this.store.listCheckpoints(
      F69_FEATURE_CODE,
      tenantId,
      id,
    );
    const events = checkpoints.map((cp) => ({
      id: cp.id,
      event: cp.stage,
      data: {
        feature: F69_FEATURE_CODE,
        stateId: id,
        digestSha256: cp.digestSha256,
        createdAt: cp.createdAt.toISOString(),
      },
    }));
    return formatSseStream(events);
  }

  public async updateSyncPipeline(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateWarehouseReverseEtlInput,
  ) {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.store.findById(F69_FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException(
        `Warehouse reverse-ETL pipeline '${id}' not found`,
      );
    }

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const prev = existing.payloadJson as unknown as StoredF69Payload;
    const resolvedColumnMappings =
      input.columnMappings ??
      decryptColumnMappings(signingSecret, tenantId, prev.encryptedEnvelope);

    const merged: CreateWarehouseReverseEtlInput = {
      pipelineName: prev.pipelineName,
      engine: prev.engine,
      syncDirection: input.syncDirection ?? prev.syncDirection,
      sourceTable: prev.sourceTable,
      targetObject: prev.targetObject,
      watermarkColumn: prev.watermarkColumn,
      lastWatermarkCursor:
        input.lastWatermarkCursor ?? prev.lastWatermarkCursor,
      nextWatermarkCursor: input.nextWatermarkCursor,
      estimatedRowCount: input.estimatedRowCount ?? prev.estimatedRowCount,
      batchSize: input.batchSize ?? prev.batchSize,
      columnMappings: resolvedColumnMappings,
    };

    const syncPlan = buildWarehouseReverseEtlPlan(
      tenantId,
      merged,
      signingSecret,
    );
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const payloadJson: StoredF69Payload = {
      pipelineName: syncPlan.pipelineName,
      engine: syncPlan.engine,
      syncDirection: syncPlan.syncDirection,
      sourceTable: syncPlan.sourceTable,
      targetObject: syncPlan.targetObject,
      watermarkColumn: syncPlan.watermarkColumn,
      lastWatermarkCursor: syncPlan.lastWatermarkCursor,
      nextWatermarkCursor: syncPlan.nextWatermarkCursor,
      estimatedRowCount: syncPlan.estimatedRowCount,
      batchSize: syncPlan.batchSize,
      batchCount: syncPlan.batchCount,
      estimatedLagSeconds: syncPlan.estimatedLagSeconds,
      slaWithin5MinLag: syncPlan.slaWithin5MinLag,
      mappedColumnCount: syncPlan.mappedColumnCount,
      columnMapDigestSha256: syncPlan.columnMapDigestSha256,
      syncPlanDigestSha256: syncPlan.syncPlanDigestSha256,
      attestationHmac: syncPlan.attestationHmac,
      encryptedEnvelope: {
        algorithm: 'aes-256-gcm',
        columnMapCiphertext: syncPlan.columnMapCiphertext,
        ivHex: syncPlan.ivHex,
        authTagHex: syncPlan.authTagHex,
      },
      degradedFallbackUsed: isDegraded,
    };

    let updated: R26StateRow;
    try {
      updated = await this.store.updateOptimistic(F69_FEATURE_CODE, {
        tenantId,
        id,
        expectedVersion: input.expectedVersion,
        status: input.status ?? (isDegraded ? 'DEGRADED' : 'COMPLETED'),
        payloadJson: payloadJson as unknown as Record<string, unknown>,
        stage: `SYNC_UPDATED_${merged.engine}_${merged.syncDirection}`,
        actorId,
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    return {
      feature: F69_FEATURE_CODE,
      record: updated,
      syncPlan,
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async deleteSyncPipeline(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.store.deleteCascading(
      F69_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
    return {
      feature: F69_FEATURE_CODE,
      ...result,
    };
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.store.getUsageSummary(
      F69_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F69_FEATURE_CODE,
      tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
  }
}
