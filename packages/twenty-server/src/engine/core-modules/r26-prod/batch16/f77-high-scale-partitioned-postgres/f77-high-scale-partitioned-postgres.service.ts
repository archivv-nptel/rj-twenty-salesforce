import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  type R26Ses2FallbackEnvelope,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  computeSha256AuditChecksum,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreatePartitionPlanInput,
  F77_EVENT_TYPE,
  F77_FEATURE_CODE,
  type UpdatePartitionPlanInput,
} from 'src/engine/core-modules/r26-prod/batch16/f77-high-scale-partitioned-postgres/f77-high-scale-partitioned-postgres.schema';
import { TypeOrmR26Batch16StateRepository } from 'src/engine/core-modules/r26-prod/batch16/repositories/r26-batch16-state.repository';
import {
  R26CloudEventBusService,
  type R26CloudEventPublishReceipt,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export interface F77PartitionIndexPlanResult {
  readonly tableName: string;
  readonly partitionStrategy: CreatePartitionPlanInput['partitionStrategy'];
  readonly partitionKeyColumn: string;
  readonly estimatedRowCount: number;
  readonly partitionCount: number;
  readonly rowsPerPartition: number;
  readonly indexStrategy: CreatePartitionPlanInput['indexStrategy'];
  readonly indexBloatPct: number;
  readonly reindexConcurrently: boolean;
  readonly r24SearchSyncEnabled: boolean;
  readonly targetP95Ms: number;
  readonly estimatedP95Ms: number;
  readonly effectiveP95Ms: number;
  readonly meetsTenMillionSla: boolean;
  readonly parentTableDdl: string;
  readonly childPartitionDdl: readonly string[];
  readonly indexDdl: readonly string[];
  readonly maintenanceDdl: readonly string[];
  readonly planDigestSha256: string;
  readonly attestationHmacSha256: string;
}

function estimatePartitionedP95Ms(input: CreatePartitionPlanInput): number {
  const rowsPerPartition = input.estimatedRowCount / input.partitionCount;
  const baseMs = 8 + Math.log10(Math.max(1000, rowsPerPartition)) * 6.5;

  let indexFactor = 1.0;
  if (input.indexStrategy === 'COMPOSITE_PLUS_GIN') {
    indexFactor = 0.85;
  } else if (input.indexStrategy === 'BTREE_COMPOSITE') {
    indexFactor = 0.92;
  } else if (input.indexStrategy === 'BRIN_TIMELINE') {
    indexFactor = 0.95;
  } else {
    indexFactor = 1.02;
  }

  let strategyFactor = 1.0;
  if (input.partitionStrategy === 'COMPOSITE_TENANT_TIME') {
    strategyFactor = 0.88;
  } else if (input.partitionStrategy === 'HASH_TENANT') {
    strategyFactor = 0.94;
  }

  const bloatPenaltyMs = Math.max(0, input.indexBloatPct - 10) * 0.45;
  return Number(
    (baseMs * indexFactor * strategyFactor + bloatPenaltyMs).toFixed(2),
  );
}

export function computePartitionIndexPlan(
  tenantId: string,
  input: CreatePartitionPlanInput,
  signingSecret: string,
): F77PartitionIndexPlanResult {
  if (input.indexBloatPct >= 20 && input.reindexConcurrently === false) {
    throw new BadRequestException({
      code: 'BLOCKING_REINDEX_DISALLOWED',
      message: `Table "${input.tableName}" has ${input.indexBloatPct}% index bloat; production 10M+ tables require REINDEX INDEX CONCURRENTLY (reindexConcurrently=true).`,
    });
  }

  const qualifiedTable = `"core"."${input.tableName}"`;
  const rowsPerPartition = Math.ceil(
    input.estimatedRowCount / input.partitionCount,
  );

  let partitionByClause: string;
  if (input.partitionStrategy === 'HASH_TENANT') {
    partitionByClause = `PARTITION BY HASH ("tenant_id")`;
  } else if (input.partitionStrategy === 'COMPOSITE_TENANT_TIME') {
    partitionByClause = `PARTITION BY RANGE ("tenant_id", "${input.partitionKeyColumn}")`;
  } else {
    partitionByClause = `PARTITION BY RANGE ("${input.partitionKeyColumn}")`;
  }

  const parentTableDdl = `CREATE TABLE IF NOT EXISTS ${qualifiedTable} ("id" uuid NOT NULL, "tenant_id" varchar(128) NOT NULL, "${input.partitionKeyColumn}" timestamptz NOT NULL DEFAULT now(), "payload" jsonb NOT NULL DEFAULT '{}'::jsonb, PRIMARY KEY ("id", "tenant_id", "${input.partitionKeyColumn}")) ${partitionByClause};`;

  const childPartitionDdl: string[] = [];
  const baseYear = 2026;
  for (let i = 0; i < input.partitionCount; i += 1) {
    const suffix = String(i).padStart(3, '0');
    const childName = `"core"."${input.tableName}_p${suffix}"`;
    if (input.partitionStrategy === 'HASH_TENANT') {
      childPartitionDdl.push(
        `CREATE TABLE IF NOT EXISTS ${childName} PARTITION OF ${qualifiedTable} FOR VALUES WITH (MODULUS ${input.partitionCount}, REMAINDER ${i});`,
      );
    } else if (input.partitionStrategy === 'COMPOSITE_TENANT_TIME') {
      const startMonth = (i % 12) + 1;
      const startYear = baseYear + Math.floor(i / 12);
      const endMonth = ((i + 1) % 12) + 1;
      const endYear = baseYear + Math.floor((i + 1) / 12);
      const fromTs = `${startYear}-${String(startMonth).padStart(2, '0')}-01T00:00:00Z`;
      const toTs = `${endYear}-${String(endMonth).padStart(2, '0')}-01T00:00:00Z`;
      childPartitionDdl.push(
        `CREATE TABLE IF NOT EXISTS ${childName} PARTITION OF ${qualifiedTable} FOR VALUES FROM (MINVALUE, '${fromTs}') TO (MAXVALUE, '${toTs}');`,
      );
    } else {
      const startMonth = (i % 12) + 1;
      const startYear = baseYear + Math.floor(i / 12);
      const endMonth = ((i + 1) % 12) + 1;
      const endYear = baseYear + Math.floor((i + 1) / 12);
      const fromTs = `${startYear}-${String(startMonth).padStart(2, '0')}-01T00:00:00Z`;
      const toTs = `${endYear}-${String(endMonth).padStart(2, '0')}-01T00:00:00Z`;
      childPartitionDdl.push(
        `CREATE TABLE IF NOT EXISTS ${childName} PARTITION OF ${qualifiedTable} FOR VALUES FROM ('${fromTs}') TO ('${toTs}');`,
      );
    }
  }

  const indexNames: string[] = [];
  const indexDdl: string[] = [];

  if (
    input.indexStrategy === 'BTREE_COMPOSITE' ||
    input.indexStrategy === 'COMPOSITE_PLUS_GIN'
  ) {
    const idxName = `idx_${input.tableName}_tenant_${input.partitionKeyColumn}`;
    indexNames.push(idxName);
    indexDdl.push(
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${idxName}" ON ${qualifiedTable} ("tenant_id", "${input.partitionKeyColumn}" DESC, "id");`,
    );
  }

  if (
    input.indexStrategy === 'GIN_JSONB_PATH_OPS' ||
    input.indexStrategy === 'COMPOSITE_PLUS_GIN'
  ) {
    const idxName = `idx_${input.tableName}_payload_gin`;
    indexNames.push(idxName);
    indexDdl.push(
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${idxName}" ON ${qualifiedTable} USING GIN ("payload" jsonb_path_ops);`,
    );
  }

  if (input.indexStrategy === 'BRIN_TIMELINE') {
    const idxName = `idx_${input.tableName}_${input.partitionKeyColumn}_brin`;
    indexNames.push(idxName);
    indexDdl.push(
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${idxName}" ON ${qualifiedTable} USING BRIN ("${input.partitionKeyColumn}") WITH (pages_per_range = 64);`,
    );
  }

  const maintenanceDdl: string[] = [];
  if (input.indexBloatPct >= 15) {
    for (const idxName of indexNames) {
      maintenanceDdl.push(`REINDEX INDEX CONCURRENTLY "core"."${idxName}";`);
    }
  }

  const estimatedP95Ms = estimatePartitionedP95Ms(input);
  const effectiveP95Ms =
    input.measuredP95Ms !== undefined ? input.measuredP95Ms : estimatedP95Ms;
  const meetsTenMillionSla =
    effectiveP95Ms <= 100 && input.estimatedRowCount >= 10_000_000;

  const planDigestSha256 = computeSha256AuditChecksum({
    tenantId,
    tableName: input.tableName,
    partitionStrategy: input.partitionStrategy,
    partitionKeyColumn: input.partitionKeyColumn,
    estimatedRowCount: input.estimatedRowCount,
    partitionCount: input.partitionCount,
    indexStrategy: input.indexStrategy,
    indexBloatPct: input.indexBloatPct,
    reindexConcurrently: input.reindexConcurrently,
    r24SearchSyncEnabled: input.r24SearchSyncEnabled,
    effectiveP95Ms,
    meetsTenMillionSla,
    parentTableDdl,
    childPartitionCount: childPartitionDdl.length,
    indexDdl,
    maintenanceDdl,
  });

  const attestationHmacSha256 = computeHmacSha256(
    signingSecret,
    `${F77_FEATURE_CODE}:${tenantId}:${planDigestSha256}`,
  );

  return {
    tableName: input.tableName,
    partitionStrategy: input.partitionStrategy,
    partitionKeyColumn: input.partitionKeyColumn,
    estimatedRowCount: input.estimatedRowCount,
    partitionCount: input.partitionCount,
    rowsPerPartition,
    indexStrategy: input.indexStrategy,
    indexBloatPct: input.indexBloatPct,
    reindexConcurrently: input.reindexConcurrently,
    r24SearchSyncEnabled: input.r24SearchSyncEnabled,
    targetP95Ms: input.targetP95Ms,
    estimatedP95Ms,
    effectiveP95Ms,
    meetsTenMillionSla,
    parentTableDdl,
    childPartitionDdl,
    indexDdl,
    maintenanceDdl,
    planDigestSha256,
    attestationHmacSha256,
  };
}

@Injectable()
export class R26F77HighScalePartitionedPostgresService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch16StateRepository)
    private readonly repository: TypeOrmR26Batch16StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
    @Optional()
    @Inject(R26CloudEventBusService)
    private readonly cloudEventBus?: R26CloudEventBusService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F77_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createPartitionPlan(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreatePartitionPlanInput,
  ): Promise<
    | {
        record: R26StateRow;
        replayed: boolean;
        checkpointId: string | null;
        plan: F77PartitionIndexPlanResult;
        cloudEvent: ReturnType<typeof buildCloudEvent>;
        eventReceipt: R26CloudEventPublishReceipt | null;
        latencyMs: number;
      }
    | R26Ses2FallbackEnvelope
  > {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);

    if (this.resilience.isTenantDegraded(tenantId)) {
      return buildSes2FallbackEnvelope(
        F77_FEATURE_CODE,
        30,
        'High-scale partitioned Postgres planner is in tenant-scoped degraded mode; existing partition topology preserved.',
      );
    }

    try {
      const { signingSecret } = this.envService.getValidatedConfig();
      const plan = computePartitionIndexPlan(tenantId, input, signingSecret);

      const upsert = await this.repository.createIdempotent(F77_FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: 'ACTIVE',
        stage:
          plan.maintenanceDdl.length > 0
            ? 'PARTITION_PLAN_REINDEX_REQUIRED'
            : 'PARTITION_PLAN_CREATED',
        unitsConsumed: Math.max(1, Math.ceil(input.partitionCount / 4)),
        payloadJson: {
          input,
          plan,
        },
      });

      this.resilience.recordSuccess(tenantId);
      const latencyMs = Number((performance.now() - start).toFixed(3));
      const cloudEvent = buildCloudEvent({
        eventType: F77_EVENT_TYPE,
        source: `urn:meridian:r26:${F77_FEATURE_CODE.toLowerCase()}`,
        subject: upsert.record.id,
        data: {
          operation: 'CREATE',
          tenantId,
          id: upsert.record.id,
          tableName: plan.tableName,
          partitionStrategy: plan.partitionStrategy,
          partitionCount: plan.partitionCount,
          estimatedRowCount: plan.estimatedRowCount,
          effectiveP95Ms: plan.effectiveP95Ms,
          meetsTenMillionSla: plan.meetsTenMillionSla,
          planDigestSha256: plan.planDigestSha256,
        },
      });
      const eventReceipt = this.cloudEventBus
        ? this.cloudEventBus.publish(F77_FEATURE_CODE, cloudEvent)
        : null;

      return {
        ...upsert,
        plan,
        cloudEvent,
        eventReceipt,
        latencyMs,
      };
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() >= 500) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
  }

  public async listPartitionPlans(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      F77_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F77_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
      total: items.length,
      items,
    };
  }

  public async getPartitionPlan(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F77_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F77_FEATURE_CODE} partition plan ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F77_FEATURE_CODE,
      tenantId,
      id,
    );
    return {
      feature: F77_FEATURE_CODE,
      record,
      checkpoints,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async updatePartitionPlan(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdatePartitionPlanInput,
  ) {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const existing = await this.repository.findById(
      F77_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException(
        `${F77_FEATURE_CODE} partition plan ${id} not found`,
      );
    }

    const existingInput = (existing.payloadJson.input ??
      {}) as CreatePartitionPlanInput;
    const mergedInput: CreatePartitionPlanInput = {
      ...existingInput,
      partitionStrategy:
        input.partitionStrategy ?? existingInput.partitionStrategy,
      partitionKeyColumn:
        input.partitionKeyColumn ?? existingInput.partitionKeyColumn,
      estimatedRowCount:
        input.estimatedRowCount ?? existingInput.estimatedRowCount,
      partitionCount: input.partitionCount ?? existingInput.partitionCount,
      targetP95Ms: input.targetP95Ms ?? existingInput.targetP95Ms,
      measuredP95Ms:
        input.measuredP95Ms !== undefined
          ? input.measuredP95Ms
          : existingInput.measuredP95Ms,
      indexStrategy: input.indexStrategy ?? existingInput.indexStrategy,
      indexBloatPct:
        input.indexBloatPct !== undefined
          ? input.indexBloatPct
          : existingInput.indexBloatPct,
      reindexConcurrently:
        input.reindexConcurrently !== undefined
          ? input.reindexConcurrently
          : existingInput.reindexConcurrently,
      r24SearchSyncEnabled:
        input.r24SearchSyncEnabled !== undefined
          ? input.r24SearchSyncEnabled
          : existingInput.r24SearchSyncEnabled,
    };

    const { signingSecret } = this.envService.getValidatedConfig();
    const plan = computePartitionIndexPlan(
      tenantId,
      mergedInput,
      signingSecret,
    );

    const nextStatus: R26StateStatus = input.status ?? existing.status;
    const updated = await this.repository.updateOptimistic(F77_FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      stage:
        plan.maintenanceDdl.length > 0
          ? 'PARTITION_PLAN_REINDEX_REQUIRED'
          : 'PARTITION_PLAN_UPDATED',
      unitsConsumed: 1,
      payloadJson: {
        input: mergedInput,
        plan,
      },
    });

    const cloudEvent = buildCloudEvent({
      eventType: F77_EVENT_TYPE,
      source: `urn:meridian:r26:${F77_FEATURE_CODE.toLowerCase()}`,
      subject: updated.id,
      data: {
        operation: 'UPDATE',
        tenantId,
        id: updated.id,
        version: updated.version,
        tableName: plan.tableName,
        effectiveP95Ms: plan.effectiveP95Ms,
        meetsTenMillionSla: plan.meetsTenMillionSla,
        indexBloatPct: plan.indexBloatPct,
        planDigestSha256: plan.planDigestSha256,
      },
    });
    const eventReceipt = this.cloudEventBus
      ? this.cloudEventBus.publish(F77_FEATURE_CODE, cloudEvent)
      : null;

    const latencyMs = Number((performance.now() - start).toFixed(3));
    return {
      feature: F77_FEATURE_CODE,
      record: updated,
      plan,
      cloudEvent,
      eventReceipt,
      latencyMs,
    };
  }

  public async deletePartitionPlan(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.repository.deleteCascading(
      F77_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );

    const cloudEvent = buildCloudEvent({
      eventType: F77_EVENT_TYPE,
      source: `urn:meridian:r26:${F77_FEATURE_CODE.toLowerCase()}`,
      subject: id,
      data: {
        operation: 'DELETE',
        tenantId,
        id,
        actorId,
        checkpointsRemoved: result.checkpointsRemoved,
      },
    });
    const eventReceipt = this.cloudEventBus
      ? this.cloudEventBus.publish(F77_FEATURE_CODE, cloudEvent)
      : null;

    return {
      ...result,
      cloudEvent,
      eventReceipt,
    };
  }

  public async streamPartitionPlan(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F77_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F77_FEATURE_CODE} partition plan ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F77_FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: cp.id,
        event: 'partition_plan_checkpoint',
        data: {
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
          createdAt: cp.createdAt,
        },
      })),
    );
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.repository.getUsageSummary(
      F77_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F77_FEATURE_CODE,
      tenantId,
      ...summary,
    };
  }
}
