import { createHash } from 'node:crypto';
import {
  HttpException,
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F34_EVENT_TYPE,
  F34_LIGHTHOUSE_PWA_SLA_SCORE,
  F34_MAX_PUSH_PAYLOAD_BYTES,
  type CreateOfflineSyncSessionInput,
  type LighthousePwaMetrics,
  type OfflineMutation,
  type UpdateOfflineSyncSessionInput,
} from 'src/engine/core-modules/r26-prod/batch7/f34-offline-pwa-sync/f34-offline-pwa-sync.schema';
import { TypeOrmR26Batch7StateRepository } from 'src/engine/core-modules/r26-prod/batch7/repositories/r26-batch7-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F34' as const;

export type MutationConflictResolution = {
  entityKey: string;
  winnerMutationId: string;
  loserMutationId: string;
  reason: 'LWW_TIMESTAMP' | 'LWW_MUTATION_ID_TIEBREAK';
};

export type ReconcileOfflineQueueResult = {
  previousCursor: number;
  nextCursor: number;
  receivedCount: number;
  deduplicatedCount: number;
  discardedStaleCount: number;
  conflictCount: number;
  appliedCount: number;
  appliedMutations: OfflineMutation[];
  discardedMutationIds: string[];
  conflicts: MutationConflictResolution[];
  syncStateDigestSha256: string;
};

export type SignedWebPushPayloadResult = {
  endpoint: string;
  payloadJson: string;
  payloadBytes: number;
  maxBytes: number;
  vapidSignatureHmac: string;
  payloadDigestSha256: string;
};

export type LighthousePwaEvaluation = {
  compositeScore: number;
  slaThreshold: number;
  pwaChecksPassed: boolean;
  slaMet: boolean;
};

function compareLww(a: OfflineMutation, b: OfflineMutation): number {
  if (a.clientTimestampMs !== b.clientTimestampMs) {
    return a.clientTimestampMs - b.clientTimestampMs;
  }
  return a.mutationId.localeCompare(b.mutationId);
}

export function reconcileOfflineMutationQueue(
  lastCursor: number,
  mutations: readonly OfflineMutation[],
): ReconcileOfflineQueueResult {
  const seenMutationIds = new Set<string>();
  const discardedMutationIds: string[] = [];
  const winnersByEntity = new Map<string, OfflineMutation>();
  const conflicts: MutationConflictResolution[] = [];

  let deduplicatedCount = 0;
  let discardedStaleCount = 0;
  let nextCursor = lastCursor;

  for (const mutation of mutations) {
    if (seenMutationIds.has(mutation.mutationId)) {
      deduplicatedCount += 1;
      continue;
    }
    seenMutationIds.add(mutation.mutationId);

    if (mutation.clientSeq <= lastCursor) {
      discardedStaleCount += 1;
      discardedMutationIds.push(mutation.mutationId);
      continue;
    }

    if (mutation.clientSeq > nextCursor) {
      nextCursor = mutation.clientSeq;
    }

    const currentWinner = winnersByEntity.get(mutation.entityKey);
    if (!currentWinner) {
      winnersByEntity.set(mutation.entityKey, mutation);
      continue;
    }

    const cmp = compareLww(mutation, currentWinner);
    const reason: MutationConflictResolution['reason'] =
      mutation.clientTimestampMs !== currentWinner.clientTimestampMs
        ? 'LWW_TIMESTAMP'
        : 'LWW_MUTATION_ID_TIEBREAK';

    if (cmp >= 0) {
      conflicts.push({
        entityKey: mutation.entityKey,
        winnerMutationId: mutation.mutationId,
        loserMutationId: currentWinner.mutationId,
        reason,
      });
      winnersByEntity.set(mutation.entityKey, mutation);
    } else {
      conflicts.push({
        entityKey: mutation.entityKey,
        winnerMutationId: currentWinner.mutationId,
        loserMutationId: mutation.mutationId,
        reason,
      });
    }
  }

  const appliedMutations = Array.from(winnersByEntity.values()).sort((a, b) =>
    a.entityKey.localeCompare(b.entityKey),
  );

  const syncStateDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        nextCursor,
        appliedMutations: appliedMutations.map((m) => ({
          mutationId: m.mutationId,
          entityKey: m.entityKey,
          operation: m.operation,
          clientSeq: m.clientSeq,
          clientTimestampMs: m.clientTimestampMs,
          patch: m.patch,
        })),
      }),
      'utf8',
    )
    .digest('hex');

  return {
    previousCursor: lastCursor,
    nextCursor,
    receivedCount: mutations.length,
    deduplicatedCount,
    discardedStaleCount,
    conflictCount: conflicts.length,
    appliedCount: appliedMutations.length,
    appliedMutations,
    discardedMutationIds,
    conflicts,
    syncStateDigestSha256,
  };
}

export function signWebPushPayload(
  subscriptionEndpoint: string,
  payload: Record<string, unknown>,
  signingSecret: string,
): SignedWebPushPayloadResult {
  const payloadJson = JSON.stringify(payload);
  const payloadBytes = Buffer.byteLength(payloadJson, 'utf8');

  if (payloadBytes > F34_MAX_PUSH_PAYLOAD_BYTES) {
    throw new BadRequestException({
      code: 'PUSH_PAYLOAD_TOO_LARGE',
      message: `Web Push payload (${payloadBytes} bytes) exceeds maximum allowed ${F34_MAX_PUSH_PAYLOAD_BYTES} bytes`,
      payloadBytes,
      maxBytes: F34_MAX_PUSH_PAYLOAD_BYTES,
    });
  }

  const payloadDigestSha256 = createHash('sha256')
    .update(payloadJson, 'utf8')
    .digest('hex');

  const vapidSignatureHmac = computeHmacSha256(
    signingSecret,
    `${subscriptionEndpoint}:${payloadDigestSha256}`,
  );

  return {
    endpoint: subscriptionEndpoint,
    payloadJson,
    payloadBytes,
    maxBytes: F34_MAX_PUSH_PAYLOAD_BYTES,
    vapidSignatureHmac,
    payloadDigestSha256,
  };
}

export function evaluateLighthousePwaReadiness(
  metrics: LighthousePwaMetrics,
): LighthousePwaEvaluation {
  const compositeScore = Number(
    (
      (metrics.performance +
        metrics.accessibility +
        metrics.bestPractices +
        metrics.seo) /
      4
    ).toFixed(2),
  );
  const pwaChecksPassed =
    metrics.installable &&
    metrics.offlineCapable &&
    metrics.serviceWorkerRegistered;

  return {
    compositeScore,
    slaThreshold: F34_LIGHTHOUSE_PWA_SLA_SCORE,
    pwaChecksPassed,
    slaMet: pwaChecksPassed && compositeScore >= F34_LIGHTHOUSE_PWA_SLA_SCORE,
  };
}

@Injectable()
export class R26F34OfflinePwaSyncService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch7StateRepository,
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
    input: CreateOfflineSyncSessionInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const reconciliation = reconcileOfflineMutationQueue(
      input.lastCursor,
      input.mutations,
    );

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const pushSignature =
      input.pushAlert && !isDegraded
        ? signWebPushPayload(
            input.pushAlert.endpoint,
            {
              title: input.pushAlert.title,
              body: input.pushAlert.body,
              urgency: input.pushAlert.urgency,
              data: input.pushAlert.data,
            },
            signingSecret,
          )
        : null;

    if (input.pushAlert && isDegraded) {
      // Validate payload size even in degraded mode
      const bytes = Buffer.byteLength(
        JSON.stringify({
          title: input.pushAlert.title,
          body: input.pushAlert.body,
          urgency: input.pushAlert.urgency,
          data: input.pushAlert.data,
        }),
        'utf8',
      );
      if (bytes > F34_MAX_PUSH_PAYLOAD_BYTES) {
        throw new BadRequestException({
          code: 'PUSH_PAYLOAD_TOO_LARGE',
          message: `Web Push payload (${bytes} bytes) exceeds maximum allowed ${F34_MAX_PUSH_PAYLOAD_BYTES} bytes`,
          payloadBytes: bytes,
          maxBytes: F34_MAX_PUSH_PAYLOAD_BYTES,
        });
      }
    }

    const lighthouseEvaluation = input.lighthouseMetrics
      ? evaluateLighthousePwaReadiness(input.lighthouseMetrics)
      : null;

    const syncSignatureHmac = computeHmacSha256(
      signingSecret,
      `${tenantId}:${input.deviceId}:${reconciliation.nextCursor}:${reconciliation.syncStateDigestSha256}`,
    );

    const payloadJson: Record<string, unknown> = {
      deviceId: input.deviceId,
      storageBackend: input.storageBackend,
      lastCursor: reconciliation.nextCursor,
      reconciliation,
      pushSignature,
      pushQueuedDeferred: Boolean(input.pushAlert && isDegraded),
      lighthouseEvaluation,
      syncSignatureHmac,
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
          ? 'DEGRADED_OFFLINE_ONLY_SYNC'
          : 'PWA_SYNC_RECONCILED',
        unitsConsumed: Math.max(1, reconciliation.appliedCount),
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F34_EVENT_TYPE,
      source: '/api/v2/r26/f34/offline-pwa-sync',
      subject: result.record.id,
      data: {
        tenantId,
        deviceId: input.deviceId,
        nextCursor: reconciliation.nextCursor,
        appliedCount: reconciliation.appliedCount,
        conflictCount: reconciliation.conflictCount,
        pushSigned: Boolean(pushSignature),
        replayed: result.replayed,
      },
    });

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      reconciliation,
      pushSignature,
      lighthouseEvaluation,
      syncSignatureHmac,
      event,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F34 Web Push gateway degraded; deferred alerts to local IndexedDB/OPFS queue',
              startMs,
            ),
          }
        : {}),
    };
  }

  public async getSession(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F34 sync session ${id} not found`,
      });
    }
    return record;
  }

  public async listSessions(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async updateSession(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateOfflineSyncSessionInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getSession(tenantId, id);
    const currentCursor =
      typeof input.lastCursor === 'number'
        ? input.lastCursor
        : typeof existing.payloadJson.lastCursor === 'number'
          ? existing.payloadJson.lastCursor
          : 0;

    const reconciliation = input.mutations
      ? reconcileOfflineMutationQueue(currentCursor, input.mutations)
      : null;

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const pushSignature = input.pushAlert
      ? signWebPushPayload(
          input.pushAlert.endpoint,
          {
            title: input.pushAlert.title,
            body: input.pushAlert.body,
            urgency: input.pushAlert.urgency,
            data: input.pushAlert.data,
          },
          signingSecret,
        )
      : (existing.payloadJson.pushSignature ?? null);

    const lighthouseEvaluation = input.lighthouseMetrics
      ? evaluateLighthousePwaReadiness(input.lighthouseMetrics)
      : (existing.payloadJson.lighthouseEvaluation ?? null);

    const nextCursor = reconciliation
      ? reconciliation.nextCursor
      : currentCursor;

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: reconciliation ? 'PWA_SYNC_ADVANCED' : 'PWA_SYNC_UPDATED',
      payloadJson: {
        ...existing.payloadJson,
        lastCursor: nextCursor,
        reconciliation: reconciliation ?? existing.payloadJson.reconciliation,
        pushSignature,
        lighthouseEvaluation,
      },
      unitsConsumed: reconciliation
        ? Math.max(1, reconciliation.appliedCount)
        : 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      reconciliation,
      pushSignature,
      lighthouseEvaluation,
      event: buildCloudEvent({
        eventType: F34_EVENT_TYPE,
        source: '/api/v2/r26/f34/offline-pwa-sync',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          lastCursor: nextCursor,
        },
      }),
    };
  }

  public async deleteSession(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getSession(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F34_EVENT_TYPE,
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
