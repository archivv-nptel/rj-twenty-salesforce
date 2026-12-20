import { createHash } from 'node:crypto';
import { BadRequestException, Injectable, HttpException } from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  canonicalJson,
  computeHmacSha256,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F44_SANDBOX_CLONE_SLA_SECONDS,
  type CreateSandboxPromotionInput,
  type SandboxPromotionState,
  type SandboxSchemaChangeInput,
  type UpdateSandboxPromotionInput,
} from 'src/engine/core-modules/r26-prod/batch9/f44-sandbox-schema-promotion/f44-sandbox-schema-promotion.schema';
import { TypeOrmR26Batch9StateRepository } from 'src/engine/core-modules/r26-prod/batch9/repositories/r26-batch9-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export const F44_FEATURE_CODE = 'R26-F44';
export const F44_EVENT_TYPE =
  'com.meridian.r26.zero_downtime_sandbox_environments_schema_promotion.v1';
export const F44_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/zero-downtime-sandbox-environments-schema-promotion';

export interface DeclarativeSchemaDiffParams {
  tenantId: string;
  sandboxName: string;
  sourceSchemaVersion: string;
  targetSchemaVersion: string;
  anonymizePii: boolean;
  schemaChanges: readonly SandboxSchemaChangeInput[];
  allowBreakingChanges: boolean;
  measuredCloneSeconds: number;
  slaCloneSeconds: number;
  signingSecret: string;
}

export interface DeclarativeSchemaDiffResult {
  addedCount: number;
  modifiedCount: number;
  droppedCount: number;
  breakingCount: number;
  totalChanges: number;
  anonymizePii: boolean;
  piiAnonymizationSeedSha256: string | null;
  diffDigestSha256: string;
  hmacAttestation: string;
  slaCloneSeconds: number;
  measuredCloneSeconds: number;
  slaCompliant: boolean;
}

export interface F44PromotionResponse {
  feature: 'R26-F44';
  record: R26StateRow;
  replayed: boolean;
  diff: DeclarativeSchemaDiffResult;
  promotionState: SandboxPromotionState;
  cloudEvent: R26CloudEvent;
  latencyMs: number;
  fallback?: R26Ses2FallbackEnvelope;
}

/**
 * Pure deterministic declarative schema diff engine for zero-downtime promotion.
 * Rejects breaking schema changes unless explicitly allowed.
 */
export function computeDeclarativeSchemaDiff(
  params: DeclarativeSchemaDiffParams,
): DeclarativeSchemaDiffResult {
  const breakingChanges = params.schemaChanges.filter((c) => c.breaking);
  if (breakingChanges.length > 0 && !params.allowBreakingChanges) {
    throw new BadRequestException({
      code: 'BREAKING_SCHEMA_CHANGE_REJECTED',
      message: `Rejected ${breakingChanges.length} breaking schema change(s) because allowBreakingChanges is false`,
      breakingChanges,
    });
  }

  let addedCount = 0;
  let modifiedCount = 0;
  let droppedCount = 0;

  for (const change of params.schemaChanges) {
    if (change.operation === 'ADD') {
      addedCount += 1;
    } else if (change.operation === 'MODIFY') {
      modifiedCount += 1;
    } else {
      droppedCount += 1;
    }
  }

  const normalizedChanges = [...params.schemaChanges].sort((a, b) => {
    const keyA = `${a.objectName}:${a.fieldName}:${a.operation}`;
    const keyB = `${b.objectName}:${b.fieldName}:${b.operation}`;
    return keyA.localeCompare(keyB);
  });

  const piiAnonymizationSeedSha256 = params.anonymizePii
    ? createHash('sha256')
        .update(
          canonicalJson({
            mode: 'PII_ANONYMIZE_SEED_V1',
            tenantId: params.tenantId,
            sandboxName: params.sandboxName,
            sourceSchemaVersion: params.sourceSchemaVersion,
            targetSchemaVersion: params.targetSchemaVersion,
          }),
          'utf8',
        )
        .digest('hex')
    : null;

  const diffDigestSha256 = createHash('sha256')
    .update(
      canonicalJson({
        tenantId: params.tenantId,
        sandboxName: params.sandboxName,
        sourceSchemaVersion: params.sourceSchemaVersion,
        targetSchemaVersion: params.targetSchemaVersion,
        addedCount,
        modifiedCount,
        droppedCount,
        breakingCount: breakingChanges.length,
        piiAnonymizationSeedSha256,
        changes: normalizedChanges,
      }),
      'utf8',
    )
    .digest('hex');

  const hmacAttestation = computeHmacSha256(
    params.signingSecret,
    `${params.tenantId}|${params.sandboxName}|${params.sourceSchemaVersion}|${params.targetSchemaVersion}|${diffDigestSha256}`,
  );

  return {
    addedCount,
    modifiedCount,
    droppedCount,
    breakingCount: breakingChanges.length,
    totalChanges: params.schemaChanges.length,
    anonymizePii: params.anonymizePii,
    piiAnonymizationSeedSha256,
    diffDigestSha256,
    hmacAttestation,
    slaCloneSeconds: params.slaCloneSeconds,
    measuredCloneSeconds: params.measuredCloneSeconds,
    slaCompliant: params.measuredCloneSeconds < params.slaCloneSeconds,
  };
}

@Injectable()
export class R26F44SandboxSchemaPromotionService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly store: TypeOrmR26Batch9StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(
    tenantId: string,
    degraded: boolean,
  ): { tenantId: string; degraded: boolean } {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { tenantId, degraded };
  }

  public async createPromotion(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateSandboxPromotionInput,
  ): Promise<F44PromotionResponse> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const diff = computeDeclarativeSchemaDiff({
      tenantId,
      sandboxName: input.sandboxName,
      sourceSchemaVersion: input.sourceSchemaVersion,
      targetSchemaVersion: input.targetSchemaVersion,
      anonymizePii: input.anonymizePii,
      schemaChanges: input.schemaChanges,
      allowBreakingChanges: input.allowBreakingChanges,
      measuredCloneSeconds: input.measuredCloneSeconds,
      slaCloneSeconds: input.slaCloneSeconds,
      signingSecret,
    });

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'ACTIVE';
    const promotionState: SandboxPromotionState = isDegraded
      ? 'DRAFT'
      : 'DRY_RUN_PASSED';

    const payloadJson: Record<string, unknown> = {
      sandboxName: input.sandboxName,
      sourceSchemaVersion: input.sourceSchemaVersion,
      targetSchemaVersion: input.targetSchemaVersion,
      anonymizePii: input.anonymizePii,
      schemaChanges: input.schemaChanges,
      allowBreakingChanges: input.allowBreakingChanges,
      measuredCloneSeconds: input.measuredCloneSeconds,
      slaCloneSeconds: input.slaCloneSeconds,
      defaultSlaSeconds: F44_SANDBOX_CLONE_SLA_SECONDS,
      promotionState,
      diff,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(F44_FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded ? 'DEGRADED_SANDBOX_DRAFTED' : 'SCHEMA_DIFF_ATTESTED',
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
      Number((performance.now() - startMs).toFixed(3)),
    );
    const cloudEvent = buildCloudEvent({
      eventType: F44_EVENT_TYPE,
      source: `/${F44_PRIMARY_ROUTE}`,
      subject: `${tenantId}/${record.id}`,
      data: {
        id: record.id,
        sandboxName: input.sandboxName,
        sourceSchemaVersion: input.sourceSchemaVersion,
        targetSchemaVersion: input.targetSchemaVersion,
        promotionState,
        diffDigestSha256: diff.diffDigestSha256,
        slaCompliant: diff.slaCompliant,
        replayed,
        auditChecksum: record.auditChecksum,
      },
    });

    const response: F44PromotionResponse = {
      feature: F44_FEATURE_CODE,
      record,
      replayed,
      diff,
      promotionState,
      cloudEvent,
      latencyMs,
    };

    if (isDegraded) {
      response.fallback = buildSes2FallbackEnvelope(
        'Sandbox clone control plane degraded; dry-run schema diff attested locally',
        startMs,
      );
    }

    return response;
  }

  public async listPromotions(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId);
    return this.store.listByTenant(F44_FEATURE_CODE, tenantId, limit);
  }

  public async getPromotionById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId);
    return this.store.findById(F44_FEATURE_CODE, tenantId, id);
  }

  public async updatePromotion(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateSandboxPromotionInput,
  ): Promise<F44PromotionResponse> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const existing = await this.store.findById(F44_FEATURE_CODE, tenantId, id);
    const existingPayload: Record<string, unknown> = existing
      ? existing.payloadJson
      : {};

    const nextPayload: Record<string, unknown> = Object.assign(
      {},
      existingPayload,
    );
    const nextPromotionState: SandboxPromotionState =
      input.promotionState ??
      (existingPayload.promotionState as SandboxPromotionState | undefined) ??
      'DRAFT';

    nextPayload.promotionState = nextPromotionState;

    const existingDiff = existingPayload.diff as
      | DeclarativeSchemaDiffResult
      | undefined;

    if (input.measuredCloneSeconds !== undefined) {
      nextPayload.measuredCloneSeconds = input.measuredCloneSeconds;
      if (existingDiff) {
        nextPayload.diff = Object.assign({}, existingDiff, {
          measuredCloneSeconds: input.measuredCloneSeconds,
          slaCompliant:
            input.measuredCloneSeconds < existingDiff.slaCloneSeconds,
        });
      }
    }

    const updated = await this.store.updateOptimistic(F44_FEATURE_CODE, {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status,
      payloadJson: nextPayload,
      stage: `PROMOTION_${nextPromotionState}`,
      unitsConsumed: 1,
    });

    const updatedPayload = updated.payloadJson;
    const diff = updatedPayload.diff as DeclarativeSchemaDiffResult;
    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startMs).toFixed(3)),
    );

    return {
      feature: F44_FEATURE_CODE,
      record: updated,
      replayed: false,
      diff,
      promotionState: nextPromotionState,
      cloudEvent: buildCloudEvent({
        eventType: F44_EVENT_TYPE,
        source: `/${F44_PRIMARY_ROUTE}`,
        subject: `${tenantId}/${updated.id}`,
        data: {
          id: updated.id,
          version: updated.version,
          promotionState: nextPromotionState,
          auditChecksum: updated.auditChecksum,
        },
      }),
      latencyMs,
    };
  }

  public async deletePromotion(
    tenantId: string,
    actorId: string,
    id: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    this.resilience.assertRateLimit(tenantId);
    return this.store.deleteCascading(F44_FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamPromotionSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F44_FEATURE_CODE, tenantId, id);
    if (!record) {
      return null;
    }
    const checkpoints = await this.store.listCheckpoints(
      F44_FEATURE_CODE,
      tenantId,
      id,
    );
    const events: Array<{
      id: string;
      event: string;
      data: Record<string, unknown>;
    }> = checkpoints.map((ckpt) => ({
      id: ckpt.id,
      event: 'checkpoint',
      data: {
        sequenceNo: ckpt.sequenceNo,
        stage: ckpt.stage,
        digestSha256: ckpt.digestSha256,
      },
    }));
    events.push({
      id: `${record.id}:v${record.version}`,
      event: 'state',
      data: {
        id: record.id,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    });
    return formatSseStream(events);
  }

  public async getUsageSummary(
    tenantId: string,
  ): Promise<{ totalUnits: number; totalEvents: number }> {
    return this.store.getUsageSummary(F44_FEATURE_CODE, tenantId);
  }
}
