import {
  HttpException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  computeSha256AuditChecksum,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F22_DEFAULT_PRESENCE_TTL_MS,
  F22_DEFAULT_SLA_BUDGET_MS,
  F22_EVENT_TYPE,
  type CrdtUpdate,
  type CreateCrdtSnapshotInput,
  type PresenceEntry,
  type UpdateCrdtSnapshotInput,
} from 'src/engine/core-modules/r26-prod/batch5/f22-crdt-coediting/f22-crdt-coediting.schema';
import { TypeOrmR26Batch5StateRepository } from 'src/engine/core-modules/r26-prod/batch5/repositories/r26-batch5-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F22' as const;
const MAX_LATENCY_SAMPLES = 200;

export type CrdtRegister = {
  clientId: string;
  clock: number;
  lamportTimestamp: number;
  value: unknown;
};

export type CrdtDocumentState = {
  documentState: Record<string, unknown>;
  registers: Record<string, CrdtRegister>;
  stateVector: Record<string, number>;
  appliedUpdates: CrdtUpdate[];
};

export type CrdtMergeResult = CrdtDocumentState & {
  snapshotDigestSha256: string;
  appliedCount: number;
  ignoredCount: number;
};

export type PresencePruneResult = {
  activePresence: PresenceEntry[];
  evictedCount: number;
  evictedClientIds: string[];
};

function compareRegisterPriority(
  candidate: { lamportTimestamp: number; clock: number; clientId: string },
  current: { lamportTimestamp: number; clock: number; clientId: string },
): number {
  if (candidate.lamportTimestamp !== current.lamportTimestamp) {
    return candidate.lamportTimestamp - current.lamportTimestamp;
  }
  if (candidate.clock !== current.clock) {
    return candidate.clock - current.clock;
  }
  if (candidate.clientId === current.clientId) {
    return 0;
  }
  return candidate.clientId > current.clientId ? 1 : -1;
}

function sortRecordKeys<T>(record: Record<string, T>): Record<string, T> {
  const sorted: Record<string, T> = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = record[key];
  }
  return sorted;
}

function sortUpdatesDeterministically(updates: CrdtUpdate[]): CrdtUpdate[] {
  return [...updates].sort((a, b) => {
    const priority = compareRegisterPriority(a, b);
    if (priority !== 0) {
      return priority;
    }
    return a.fieldPath.localeCompare(b.fieldPath);
  });
}

function computeSnapshotDigest(
  documentState: Record<string, unknown>,
  stateVector: Record<string, number>,
): string {
  return computeSha256AuditChecksum({
    documentState: sortRecordKeys(documentState),
    stateVector: sortRecordKeys(stateVector),
  });
}

export function computeP95LatencyMs(samples: number[]): number {
  if (samples.length === 0) {
    return 0;
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.max(0, Math.ceil(sorted.length * 0.95) - 1);
  return Number((sorted[idx] ?? 0).toFixed(3));
}

export function mergeCrdtUpdates(
  existingState: Partial<CrdtDocumentState> | Record<string, unknown>,
  incomingUpdates: CrdtUpdate[],
): CrdtMergeResult {
  const isStructured =
    'registers' in existingState ||
    'stateVector' in existingState ||
    'documentState' in existingState;

  const registers: Record<string, CrdtRegister> = {};
  const documentState: Record<string, unknown> = {};
  const stateVector: Record<string, number> = {};
  const seenUpdateKeys = new Set<string>();
  const appliedUpdates: CrdtUpdate[] = [];

  if (isStructured) {
    const typed = existingState as Partial<CrdtDocumentState>;
    if (typed.documentState) {
      for (const [fieldPath, value] of Object.entries(typed.documentState)) {
        documentState[fieldPath] = value;
      }
    }
    if (typed.registers) {
      for (const [fieldPath, reg] of Object.entries(typed.registers)) {
        registers[fieldPath] = { ...reg };
        documentState[fieldPath] = reg.value;
      }
    }
    if (typed.stateVector) {
      for (const [clientId, clock] of Object.entries(typed.stateVector)) {
        stateVector[clientId] = clock;
      }
    }
    if (typed.appliedUpdates) {
      for (const upd of typed.appliedUpdates) {
        const key = `${upd.clientId}:${upd.clock}:${upd.fieldPath}`;
        if (!seenUpdateKeys.has(key)) {
          seenUpdateKeys.add(key);
          appliedUpdates.push(upd);
        }
      }
    }
  } else {
    for (const [fieldPath, value] of Object.entries(existingState)) {
      documentState[fieldPath] = value;
      registers[fieldPath] = {
        clientId: '__init__',
        clock: 0,
        lamportTimestamp: 0,
        value,
      };
    }
  }

  let appliedCount = 0;
  let ignoredCount = 0;

  for (const update of sortUpdatesDeterministically(incomingUpdates)) {
    const prevClock = stateVector[update.clientId] ?? 0;
    if (update.clock > prevClock) {
      stateVector[update.clientId] = update.clock;
    }

    const updateKey = `${update.clientId}:${update.clock}:${update.fieldPath}`;
    if (!seenUpdateKeys.has(updateKey)) {
      seenUpdateKeys.add(updateKey);
      appliedUpdates.push(update);
    }

    const current = registers[update.fieldPath];
    if (!current || compareRegisterPriority(update, current) > 0) {
      registers[update.fieldPath] = {
        clientId: update.clientId,
        clock: update.clock,
        lamportTimestamp: update.lamportTimestamp,
        value: update.value,
      };
      documentState[update.fieldPath] = update.value;
      appliedCount += 1;
    } else {
      ignoredCount += 1;
    }
  }

  const canonicalDoc = sortRecordKeys(documentState);
  const canonicalRegisters = sortRecordKeys(registers);
  const canonicalVector = sortRecordKeys(stateVector);
  const canonicalUpdates = sortUpdatesDeterministically(appliedUpdates);
  const snapshotDigestSha256 = computeSnapshotDigest(
    canonicalDoc,
    canonicalVector,
  );

  return {
    documentState: canonicalDoc,
    registers: canonicalRegisters,
    stateVector: canonicalVector,
    appliedUpdates: canonicalUpdates,
    snapshotDigestSha256,
    appliedCount,
    ignoredCount,
  };
}

export function computeDeltaSinceStateVector(
  updates: CrdtUpdate[],
  sinceStateVector: Record<string, number>,
): CrdtUpdate[] {
  const unseen = updates.filter((update) => {
    const knownClock = sinceStateVector[update.clientId] ?? 0;
    return update.clock > knownClock;
  });
  return sortUpdatesDeterministically(unseen);
}

export function pruneExpiredPresence(
  presenceList: PresenceEntry[],
  nowIso: string,
  ttlMs: number,
): PresencePruneResult {
  const nowMs = Date.parse(nowIso);
  const activeByClient = new Map<string, PresenceEntry>();
  const evictedClientIds: string[] = [];

  for (const entry of presenceList) {
    const seenMs = Date.parse(entry.lastSeenIso);
    if (!Number.isFinite(seenMs) || !Number.isFinite(nowMs)) {
      evictedClientIds.push(entry.clientId);
      continue;
    }
    if (nowMs - seenMs > ttlMs) {
      evictedClientIds.push(entry.clientId);
      continue;
    }
    const existing = activeByClient.get(entry.clientId);
    if (!existing || Date.parse(existing.lastSeenIso) <= seenMs) {
      activeByClient.set(entry.clientId, entry);
    }
  }

  const activePresence = [...activeByClient.values()].sort((a, b) =>
    a.clientId.localeCompare(b.clientId),
  );

  return {
    activePresence,
    evictedCount: evictedClientIds.length,
    evictedClientIds,
  };
}

@Injectable()
export class R26F22CrdtCoeditingService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch5StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  private getSigningSecret(): string {
    try {
      return this.envService.getValidatedConfig().signingSecret;
    } catch {
      throw new ServiceUnavailableException({
        code: 'SIGNING_SECRET_UNCONFIGURED',
        message:
          'Validated signing secret is required for R26-F22 CRDT snapshot signing',
      });
    }
  }

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public async createSnapshot(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateCrdtSnapshotInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const signingSecret = this.getSigningSecret();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const nowIso = input.nowIso ?? new Date().toISOString();

    const merged = mergeCrdtUpdates(input.initialState, input.updates);
    const presenceResult = pruneExpiredPresence(
      input.presence,
      nowIso,
      input.presenceTtlMs,
    );

    const snapshotSignatureHmac = computeHmacSha256(
      signingSecret,
      `${tenantId}:${input.documentId}:${merged.snapshotDigestSha256}`,
    );

    const latencyMs = Number((performance.now() - startMs).toFixed(3));
    const latencySamples = [latencyMs];
    const p95LatencyMs = computeP95LatencyMs(latencySamples);
    const slaMet = p95LatencyMs <= input.slaBudgetMs;

    const payloadJson: Record<string, unknown> = {
      documentId: input.documentId,
      entityType: input.entityType,
      documentState: merged.documentState,
      registers: merged.registers,
      stateVector: merged.stateVector,
      appliedUpdates: merged.appliedUpdates,
      snapshotDigestSha256: merged.snapshotDigestSha256,
      snapshotSignatureHmac,
      activePresence: presenceResult.activePresence,
      presenceTtlMs: input.presenceTtlMs,
      evictedPresenceCount: presenceResult.evictedCount,
      latencyMs,
      latencySamples,
      p95LatencyMs,
      slaBudgetMs: input.slaBudgetMs,
      slaMet,
      degradedFallbackUsed: isDegraded,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        stage: isDegraded ? 'DEGRADED_SNAPSHOT_SAVED' : 'CRDT_SNAPSHOT_CREATED',
        unitsConsumed: 1,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F22_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26-f22`,
      subject: result.record.id,
      data: {
        resourceId: result.record.id,
        documentId: input.documentId,
        snapshotDigestSha256: merged.snapshotDigestSha256,
        stateVector: merged.stateVector,
        activePresenceCount: presenceResult.activePresence.length,
        p95LatencyMs,
        slaMet,
      },
    });

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      snapshotDigestSha256: merged.snapshotDigestSha256,
      stateVector: merged.stateVector,
      documentState: merged.documentState,
      appliedCount: merged.appliedCount,
      ignoredCount: merged.ignoredCount,
      activePresence: presenceResult.activePresence,
      evictedPresenceCount: presenceResult.evictedCount,
      latencyMs,
      p95LatencyMs,
      slaMet,
      cloudEvent: event,
      degradedFallback: isDegraded
        ? buildSes2FallbackEnvelope(
            'CRDT snapshot persisted using local LWW merge fallback',
            startMs,
            result.record.id,
          )
        : null,
    };
  }

  public async listSnapshots(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getSnapshotById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.findById(FEATURE_CODE, tenantId, id);
  }

  public async updateSnapshot(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateCrdtSnapshotInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const existing = await this.repository.findById(FEATURE_CODE, tenantId, id);
    const basePayload = existing?.payloadJson ?? {};
    const signingSecret = this.getSigningSecret();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const nowIso = input.nowIso ?? new Date().toISOString();

    const existingState: Partial<CrdtDocumentState> = {
      documentState:
        (basePayload.documentState as Record<string, unknown> | undefined) ??
        {},
      registers:
        (basePayload.registers as Record<string, CrdtRegister> | undefined) ??
        {},
      stateVector:
        (basePayload.stateVector as Record<string, number> | undefined) ?? {},
      appliedUpdates:
        (basePayload.appliedUpdates as CrdtUpdate[] | undefined) ?? [],
    };

    const merged = mergeCrdtUpdates(existingState, input.incomingUpdates);
    const deltaSinceVector = input.sinceStateVector
      ? computeDeltaSinceStateVector(
          merged.appliedUpdates,
          input.sinceStateVector,
        )
      : [];

    const presenceTtlMs =
      input.presenceTtlMs ??
      (typeof basePayload.presenceTtlMs === 'number'
        ? basePayload.presenceTtlMs
        : F22_DEFAULT_PRESENCE_TTL_MS);

    const existingPresence =
      (basePayload.activePresence as PresenceEntry[] | undefined) ?? [];
    const candidatePresence = input.presence ?? existingPresence;
    const presenceResult = pruneExpiredPresence(
      candidatePresence,
      nowIso,
      presenceTtlMs,
    );

    const documentId =
      typeof basePayload.documentId === 'string' ? basePayload.documentId : id;
    const snapshotSignatureHmac = computeHmacSha256(
      signingSecret,
      `${tenantId}:${documentId}:${merged.snapshotDigestSha256}`,
    );

    const latencyMs = Number((performance.now() - startMs).toFixed(3));
    const prevSamples = Array.isArray(basePayload.latencySamples)
      ? basePayload.latencySamples.filter(
          (sample): sample is number => typeof sample === 'number',
        )
      : [];
    const latencySamples = [...prevSamples, latencyMs].slice(
      -MAX_LATENCY_SAMPLES,
    );
    const p95LatencyMs = computeP95LatencyMs(latencySamples);
    const slaBudgetMs =
      input.slaBudgetMs ??
      (typeof basePayload.slaBudgetMs === 'number'
        ? basePayload.slaBudgetMs
        : F22_DEFAULT_SLA_BUDGET_MS);
    const slaMet = p95LatencyMs <= slaBudgetMs;

    const nextPayload: Record<string, unknown> = {
      ...basePayload,
      documentState: merged.documentState,
      registers: merged.registers,
      stateVector: merged.stateVector,
      appliedUpdates: merged.appliedUpdates,
      snapshotDigestSha256: merged.snapshotDigestSha256,
      snapshotSignatureHmac,
      activePresence: presenceResult.activePresence,
      presenceTtlMs,
      evictedPresenceCount: presenceResult.evictedCount,
      latencyMs,
      latencySamples,
      p95LatencyMs,
      slaBudgetMs,
      slaMet,
      degradedFallbackUsed: isDegraded,
    };

    const nextStatus =
      input.status ??
      (isDegraded ? 'DEGRADED' : (existing?.status ?? 'ACTIVE'));

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      tenantId,
      actorId,
      id,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payloadJson: nextPayload,
      stage: isDegraded ? 'DEGRADED_DELTA_MERGED' : 'CRDT_DELTA_MERGED',
      unitsConsumed: 1,
    });

    const event = buildCloudEvent({
      eventType: F22_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26-f22`,
      subject: updated.id,
      data: {
        resourceId: updated.id,
        documentId,
        snapshotDigestSha256: merged.snapshotDigestSha256,
        stateVector: merged.stateVector,
        appliedCount: merged.appliedCount,
        deltaCount: deltaSinceVector.length,
        activePresenceCount: presenceResult.activePresence.length,
        p95LatencyMs,
        slaMet,
      },
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      snapshotDigestSha256: merged.snapshotDigestSha256,
      stateVector: merged.stateVector,
      documentState: merged.documentState,
      appliedCount: merged.appliedCount,
      ignoredCount: merged.ignoredCount,
      deltaSinceVector,
      activePresence: presenceResult.activePresence,
      evictedPresenceCount: presenceResult.evictedCount,
      latencyMs,
      p95LatencyMs,
      slaMet,
      cloudEvent: event,
      degradedFallback: isDegraded
        ? buildSes2FallbackEnvelope(
            'CRDT delta merged using local LWW fallback',
            startMs,
            updated.id,
          )
        : null,
    };
  }

  public async deleteSnapshot(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.getUsageSummary(FEATURE_CODE, tenantId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!existing) {
      return null;
    }
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        event: 'checkpoint',
        id: String(cp.sequenceNo),
        data: {
          feature: FEATURE_CODE,
          resourceId: id,
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
        },
      })),
    );
  }
}
