import { createHash } from 'node:crypto';
import { HttpException, Injectable, NotFoundException } from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F39_ALIAS_ROUTE,
  F39_COLD_LAUNCH_SLA_MS,
  F39_EVENT_TYPE,
  F39_FEATURE_CODE,
  F39_IDLE_RAM_SLA_MB,
  type CreateDesktopSyncInput,
  type DesktopPendingOp,
  type UpdateDesktopSyncInput,
} from 'src/engine/core-modules/r26-prod/batch8/f39-standalone-desktop-app/f39-standalone-desktop-app.schema';
import { TypeOrmR26Batch8StateRepository } from 'src/engine/core-modules/r26-prod/batch8/repositories/r26-batch8-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = F39_FEATURE_CODE;

export type DesktopDeltaReconciliationResult = {
  previousSeq: number;
  nextSeq: number;
  receivedCount: number;
  deduplicatedCount: number;
  discardedStaleCount: number;
  appliedCount: number;
  conflictDetected: boolean;
  conflictingEntities: string[];
  appliedOps: DesktopPendingOp[];
  syncManifestSha256: string;
};

export type DesktopSlaEvaluation = {
  coldLaunchMs: number;
  coldLaunchSlaMs: number;
  coldLaunchSlaMet: boolean;
  idleRamMb: number;
  idleRamSlaMb: number;
  idleRamSlaMet: boolean;
  allSlaMet: boolean;
};

export function reconcileDesktopDeltaCursor(
  lastSeq: number,
  pendingOps: readonly DesktopPendingOp[],
): DesktopDeltaReconciliationResult {
  const seenOpIds = new Set<string>();
  const latestOpByEntity = new Map<string, DesktopPendingOp>();
  const conflictingEntitySet = new Set<string>();

  let deduplicatedCount = 0;
  let discardedStaleCount = 0;
  let nextSeq = lastSeq;

  const sortedOps = [...pendingOps].sort((a, b) => {
    if (a.seq !== b.seq) {
      return a.seq - b.seq;
    }
    return a.opId.localeCompare(b.opId);
  });

  for (const op of sortedOps) {
    if (seenOpIds.has(op.opId)) {
      deduplicatedCount += 1;
      continue;
    }
    seenOpIds.add(op.opId);

    if (op.seq <= lastSeq) {
      discardedStaleCount += 1;
      continue;
    }

    if (op.seq > nextSeq) {
      nextSeq = op.seq;
    }

    const existing = latestOpByEntity.get(op.entity);
    if (existing) {
      conflictingEntitySet.add(op.entity);
    }
    latestOpByEntity.set(op.entity, op);
  }

  const appliedOps = Array.from(latestOpByEntity.values()).sort((a, b) =>
    a.entity.localeCompare(b.entity),
  );
  const conflictingEntities = Array.from(conflictingEntitySet).sort((a, b) =>
    a.localeCompare(b),
  );

  const syncManifestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        nextSeq,
        appliedOps: appliedOps.map((op) => ({
          opId: op.opId,
          entity: op.entity,
          opType: op.opType,
          seq: op.seq,
          payloadDigest: op.payloadDigest,
        })),
      }),
      'utf8',
    )
    .digest('hex');

  return {
    previousSeq: lastSeq,
    nextSeq,
    receivedCount: pendingOps.length,
    deduplicatedCount,
    discardedStaleCount,
    appliedCount: appliedOps.length,
    conflictDetected: conflictingEntities.length > 0,
    conflictingEntities,
    appliedOps,
    syncManifestSha256,
  };
}

export function evaluateDesktopSla(
  coldLaunchMs: number,
  idleRamMb: number,
): DesktopSlaEvaluation {
  const coldLaunchSlaMet = coldLaunchMs < F39_COLD_LAUNCH_SLA_MS;
  const idleRamSlaMet = idleRamMb < F39_IDLE_RAM_SLA_MB;
  return {
    coldLaunchMs,
    coldLaunchSlaMs: F39_COLD_LAUNCH_SLA_MS,
    coldLaunchSlaMet,
    idleRamMb,
    idleRamSlaMb: F39_IDLE_RAM_SLA_MB,
    idleRamSlaMet,
    allSlaMet: coldLaunchSlaMet && idleRamSlaMet,
  };
}

@Injectable()
export class R26F39StandaloneDesktopAppService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch8StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public async createSyncSession(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateDesktopSyncInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const reconciliation = reconcileDesktopDeltaCursor(
      input.lastSeq,
      input.pendingOps,
    );
    const slaEvaluation = evaluateDesktopSla(
      input.measuredColdLaunchMs,
      input.measuredIdleRamMb,
    );

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const cursorAttestationHmac = computeHmacSha256(
      signingSecret,
      `${tenantId}:${input.deviceId}:${input.osPlatform}:${reconciliation.nextSeq}:${reconciliation.syncManifestSha256}`,
    );

    const payloadJson: Record<string, unknown> = {
      deviceId: input.deviceId,
      osPlatform: input.osPlatform,
      lastSeq: reconciliation.nextSeq,
      keychainEnabled: input.keychainEnabled,
      airGappedMode: input.airGappedMode,
      sqlCipherEnabled: input.sqlCipherEnabled,
      autoUpdaterDigest: input.autoUpdaterDigest,
      measuredColdLaunchMs: input.measuredColdLaunchMs,
      measuredIdleRamMb: input.measuredIdleRamMb,
      conflictResolution: 'NONE',
      reconciliation,
      slaEvaluation,
      cursorAttestationHmac,
      degradedFallback: isDegraded,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'COMPLETED',
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_AIR_GAPPED_QUEUE'
          : 'DESKTOP_SYNC_RECONCILED',
        unitsConsumed: Math.max(1, reconciliation.appliedCount),
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F39_EVENT_TYPE,
      source: `/${F39_ALIAS_ROUTE}`,
      subject: result.record.id,
      data: {
        tenantId,
        deviceId: input.deviceId,
        osPlatform: input.osPlatform,
        nextSeq: reconciliation.nextSeq,
        appliedCount: reconciliation.appliedCount,
        conflictDetected: reconciliation.conflictDetected,
        allSlaMet: slaEvaluation.allSlaMet,
        replayed: result.replayed,
      },
    });

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      reconciliation,
      slaEvaluation,
      cursorAttestationHmac,
      event,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F39 desktop sync gateway degraded; queued delta ops in encrypted local SQLCipher store',
              startMs,
            ),
          }
        : {}),
    };
  }

  public async getSyncSession(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F39 desktop sync session ${id} not found`,
      });
    }
    return record;
  }

  public async listSyncSessions(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async updateSyncSession(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateDesktopSyncInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getSyncSession(tenantId, id);

    const currentSeq =
      typeof input.lastSeq === 'number'
        ? input.lastSeq
        : typeof existing.payloadJson.lastSeq === 'number'
          ? existing.payloadJson.lastSeq
          : 0;

    const reconciliation = input.pendingOps
      ? reconcileDesktopDeltaCursor(currentSeq, input.pendingOps)
      : null;

    const nextSeq = reconciliation ? reconciliation.nextSeq : currentSeq;
    const coldLaunchMs =
      typeof input.measuredColdLaunchMs === 'number'
        ? input.measuredColdLaunchMs
        : typeof existing.payloadJson.measuredColdLaunchMs === 'number'
          ? existing.payloadJson.measuredColdLaunchMs
          : 920;
    const idleRamMb =
      typeof existing.payloadJson.measuredIdleRamMb === 'number'
        ? existing.payloadJson.measuredIdleRamMb
        : 132;
    const slaEvaluation = evaluateDesktopSla(coldLaunchMs, idleRamMb);

    const deviceId =
      typeof existing.payloadJson.deviceId === 'string'
        ? existing.payloadJson.deviceId
        : id;
    const osPlatform =
      typeof existing.payloadJson.osPlatform === 'string'
        ? existing.payloadJson.osPlatform
        : 'LINUX';
    const existingReconciliation = existing.payloadJson.reconciliation as
      | DesktopDeltaReconciliationResult
      | undefined;
    const manifestSha256 =
      reconciliation?.syncManifestSha256 ??
      existingReconciliation?.syncManifestSha256 ??
      createHash('sha256').update(String(nextSeq), 'utf8').digest('hex');

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const cursorAttestationHmac = computeHmacSha256(
      signingSecret,
      `${tenantId}:${deviceId}:${osPlatform}:${nextSeq}:${manifestSha256}`,
    );

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: reconciliation ? 'DESKTOP_SYNC_ADVANCED' : 'DESKTOP_SYNC_UPDATED',
      payloadJson: {
        ...existing.payloadJson,
        lastSeq: nextSeq,
        measuredColdLaunchMs: coldLaunchMs,
        conflictResolution:
          input.conflictResolution ??
          existing.payloadJson.conflictResolution ??
          'NONE',
        reconciliation: reconciliation ?? existing.payloadJson.reconciliation,
        slaEvaluation,
        cursorAttestationHmac,
      },
      unitsConsumed: reconciliation
        ? Math.max(1, reconciliation.appliedCount)
        : 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      reconciliation,
      slaEvaluation,
      cursorAttestationHmac,
      event: buildCloudEvent({
        eventType: F39_EVENT_TYPE,
        source: `/${F39_ALIAS_ROUTE}`,
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          lastSeq: nextSeq,
          conflictResolution: input.conflictResolution ?? 'NONE',
          allSlaMet: slaEvaluation.allSlaMet,
        },
      }),
    };
  }

  public async deleteSyncSession(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getSyncSession(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F39_EVENT_TYPE,
        data: {
          checkpointId: cp.id,
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
        },
      })),
    );
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.getUsageSummary(FEATURE_CODE, tenantId);
  }
}
