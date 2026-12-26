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
  R26TenantResilienceGuard,
  type R26EncryptedEnvelope,
  type R26Ses2FallbackEnvelope,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  computeSha256AuditChecksum,
  encryptAes256Gcm,
  formatSseStream,
  validateDagAcyclic,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateMigrationJobInput,
  F71_EVENT_TYPE,
  F71_FEATURE_CODE,
  type UpdateMigrationJobInput,
} from 'src/engine/core-modules/r26-prod/batch15/f71-sfdc-hubspot-migrator/f71-sfdc-hubspot-migrator.schema';
import { TypeOrmR26Batch15StateRepository } from 'src/engine/core-modules/r26-prod/batch15/repositories/r26-batch15-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export interface F71MigrationPlanResult {
  readonly sourceCrm: CreateMigrationJobInput['sourceCrm'];
  readonly sourceOrgId: string;
  readonly migrationMode: CreateMigrationJobInput['migrationMode'];
  readonly topologicalObjectOrder: readonly string[];
  readonly totalEstimatedRecords: number;
  readonly estimatedBatches: number;
  readonly projectedRecordsPerHour: number;
  readonly meetsOneMillionPerHourTarget: boolean;
  readonly estimatedDurationMinutes: number;
  readonly r38FormulaMappingCount: number;
  readonly pgSchemaDdlPreview: readonly string[];
  readonly encryptedTransientToken: R26EncryptedEnvelope;
  readonly resumeCursor: string;
  readonly migratedRecordCount: number;
  readonly apiLimitHitCount: number;
  readonly migrationDigestSha256: string;
  readonly attestationHmacSha256: string;
}

export function computeMigrationPlan(
  tenantId: string,
  input: CreateMigrationJobInput,
  signingSecret: string,
  encryptionSecret: string,
  migratedRecordCount = 0,
  apiLimitHitCount = 0,
): F71MigrationPlanResult {
  const dagNodeIds = input.objects.map((obj) => obj.sourceObject);
  const dagEdges: Array<{ from: string; to: string }> = [];
  for (const obj of input.objects) {
    for (const dep of obj.dependsOn) {
      dagEdges.push({ from: dep, to: obj.sourceObject });
    }
  }

  const dagResult = validateDagAcyclic(dagNodeIds, dagEdges);
  if (!dagResult.valid) {
    throw new BadRequestException({
      code: 'MIGRATION_OBJECT_DAG_CYCLE',
      message: `Circular object dependency detected across migration objects: ${dagResult.cycleNodes.join(', ')}`,
      cycleNodes: dagResult.cycleNodes,
    });
  }

  const totalEstimatedRecords = input.objects.reduce(
    (sum, obj) => sum + obj.estimatedRowCount,
    0,
  );
  const estimatedBatches = Math.ceil(
    totalEstimatedRecords / input.bulkBatchSize,
  );
  const projectedRecordsPerHour = input.targetRecordsPerHour;
  const meetsOneMillionPerHourTarget = projectedRecordsPerHour >= 1_000_000;
  const estimatedDurationMinutes = Number(
    ((totalEstimatedRecords / projectedRecordsPerHour) * 60).toFixed(2),
  );

  const r38FormulaMappingCount = input.objects.reduce(
    (sum, obj) =>
      sum + obj.fieldMappings.filter((f) => Boolean(f.r38FormulaExpr)).length,
    0,
  );

  const pgSchemaDdlPreview = dagResult.topologicalOrder.map((objName) => {
    const obj = input.objects.find((o) => o.sourceObject === objName)!;
    const cols = obj.fieldMappings
      .map((f) => `"${f.targetColumn}" ${f.pgType}`)
      .join(', ');
    return `CREATE TABLE IF NOT EXISTS "core"."migrated_${obj.targetTable}" ("id" uuid PRIMARY KEY, "tenant_id" varchar(128) NOT NULL, ${cols});`;
  });

  // Never persist plaintext OAuth token; encrypt with AES-256-GCM transient envelope.
  const encryptedTransientToken = encryptAes256Gcm(
    JSON.stringify({
      tenantId,
      sourceCrm: input.sourceCrm,
      sourceOrgId: input.sourceOrgId,
      token: input.transientOAuthToken,
    }),
    encryptionSecret,
  );

  const resumeCursor =
    input.resumeCursor ??
    `bulk2:${input.sourceCrm.toLowerCase()}:${dagResult.topologicalOrder[0]}:offset=${migratedRecordCount}`;

  const migrationDigestSha256 = computeSha256AuditChecksum({
    tenantId,
    sourceCrm: input.sourceCrm,
    sourceOrgId: input.sourceOrgId,
    order: dagResult.topologicalOrder,
    totalEstimatedRecords,
    resumeCursor,
    migratedRecordCount,
    apiLimitHitCount,
  });

  const attestationHmacSha256 = computeHmacSha256(
    signingSecret,
    `${F71_FEATURE_CODE}:${tenantId}:${migrationDigestSha256}`,
  );

  return {
    sourceCrm: input.sourceCrm,
    sourceOrgId: input.sourceOrgId,
    migrationMode: input.migrationMode,
    topologicalObjectOrder: dagResult.topologicalOrder,
    totalEstimatedRecords,
    estimatedBatches,
    projectedRecordsPerHour,
    meetsOneMillionPerHourTarget,
    estimatedDurationMinutes,
    r38FormulaMappingCount,
    pgSchemaDdlPreview,
    encryptedTransientToken,
    resumeCursor,
    migratedRecordCount,
    apiLimitHitCount,
    migrationDigestSha256,
    attestationHmacSha256,
  };
}

@Injectable()
export class R26F71SfdcHubspotMigratorService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch15StateRepository)
    private readonly repository: TypeOrmR26Batch15StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F71_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createMigrationJob(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateMigrationJobInput,
  ): Promise<
    | {
        record: R26StateRow;
        replayed: boolean;
        checkpointId: string | null;
        plan: F71MigrationPlanResult;
        cloudEvent: ReturnType<typeof buildCloudEvent>;
        latencyMs: number;
      }
    | R26Ses2FallbackEnvelope
  > {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);

    if (this.resilience.isTenantDegraded(tenantId)) {
      return buildSes2FallbackEnvelope(
        F71_FEATURE_CODE,
        30,
        'Zero-downtime CRM migrator is in tenant-scoped degraded mode; Bulk API 2.0 resume cursor preserved.',
      );
    }

    try {
      const { signingSecret, encryptionSecret } =
        this.envService.getValidatedConfig();
      const plan = computeMigrationPlan(
        tenantId,
        input,
        signingSecret,
        encryptionSecret,
      );

      // Strip plaintext transientOAuthToken before persisting to PostgreSQL
      const sanitizedInput = {
        ...input,
        transientOAuthToken: '[ENCRYPTED_AES_256_GCM]',
      };

      const upsert = await this.repository.createIdempotent(F71_FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: 'ACTIVE',
        stage: 'BULK_API_2_0_INITIALIZED',
        unitsConsumed: Math.max(1, input.objects.length),
        payloadJson: {
          input: sanitizedInput,
          plan,
        },
      });

      this.resilience.recordSuccess(tenantId);
      const latencyMs = Number((performance.now() - start).toFixed(3));
      const cloudEvent = buildCloudEvent({
        eventType: F71_EVENT_TYPE,
        source: `urn:meridian:r26:${F71_FEATURE_CODE.toLowerCase()}`,
        subject: upsert.record.id,
        data: {
          tenantId,
          id: upsert.record.id,
          sourceCrm: plan.sourceCrm,
          totalEstimatedRecords: plan.totalEstimatedRecords,
          meetsOneMillionPerHourTarget: plan.meetsOneMillionPerHourTarget,
          resumeCursor: plan.resumeCursor,
          migrationDigestSha256: plan.migrationDigestSha256,
        },
      });

      return {
        ...upsert,
        plan,
        cloudEvent,
        latencyMs,
      };
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() >= 500) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
  }

  public async listMigrationJobs(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      F71_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F71_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
      total: items.length,
      items,
    };
  }

  public async getMigrationJob(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F71_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F71_FEATURE_CODE} migration job ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F71_FEATURE_CODE,
      tenantId,
      id,
    );
    return {
      feature: F71_FEATURE_CODE,
      record,
      checkpoints,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async updateMigrationJob(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateMigrationJobInput,
  ) {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const existing = await this.repository.findById(
      F71_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException(
        `${F71_FEATURE_CODE} migration job ${id} not found`,
      );
    }

    const existingInput = (existing.payloadJson.input ??
      {}) as CreateMigrationJobInput;
    const existingPlan = (existing.payloadJson.plan ??
      {}) as Partial<F71MigrationPlanResult>;

    const nextMigrated =
      input.migratedRecordCount ?? existingPlan.migratedRecordCount ?? 0;
    const nextLimitHits =
      input.apiLimitHitCount ?? existingPlan.apiLimitHitCount ?? 0;

    const mergedInput: CreateMigrationJobInput = {
      ...existingInput,
      migrationMode: input.migrationMode ?? existingInput.migrationMode,
      resumeCursor: input.resumeCursor ?? existingPlan.resumeCursor,
      transientOAuthToken: 'redacted-recomputed-token-placeholder',
    };

    const { signingSecret, encryptionSecret } =
      this.envService.getValidatedConfig();
    const recomputed = computeMigrationPlan(
      tenantId,
      mergedInput,
      signingSecret,
      encryptionSecret,
      nextMigrated,
      nextLimitHits,
    );

    const plan: F71MigrationPlanResult = {
      ...recomputed,
      encryptedTransientToken:
        existingPlan.encryptedTransientToken ??
        recomputed.encryptedTransientToken,
    };

    const nextStatus: R26StateStatus = input.status ?? existing.status;
    const updated = await this.repository.updateOptimistic(F71_FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      stage: input.resumeCursor ? 'BULK_API_2_0_RESUMED' : 'MIGRATION_UPDATED',
      unitsConsumed: 1,
      payloadJson: {
        input: {
          ...mergedInput,
          transientOAuthToken: '[ENCRYPTED_AES_256_GCM]',
        },
        plan,
      },
    });

    const latencyMs = Number((performance.now() - start).toFixed(3));
    return {
      feature: F71_FEATURE_CODE,
      record: updated,
      plan,
      latencyMs,
    };
  }

  public async deleteMigrationJob(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(
      F71_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
  }

  public async streamMigrationJob(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F71_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F71_FEATURE_CODE} migration job ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F71_FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: cp.id,
        event: 'crm_migration_checkpoint',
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
      F71_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F71_FEATURE_CODE,
      tenantId,
      ...summary,
    };
  }
}
