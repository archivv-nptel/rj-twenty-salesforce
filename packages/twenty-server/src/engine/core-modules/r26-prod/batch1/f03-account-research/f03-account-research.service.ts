import { Injectable, HttpException } from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  type CreateAccountResearchInput,
  type ResearchDelta,
  type UpdateAccountResearchInput,
} from 'src/engine/core-modules/r26-prod/batch1/f03-account-research/f03-account-research.schema';
import { TypeOrmR26Batch1StateRepository } from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';

export interface ReconciledResearchSnapshot {
  fields: Record<
    string,
    {
      value: string;
      source: string;
      lamportClock: number;
      replicaId: string;
      confidence: number;
    }
  >;
  vectorClock: Record<string, number>;
  compactedDeltaCount: number;
  averageConfidence: number;
}

export interface F03OperationResponse {
  feature: 'R26-F03';
  record: R26StateRow;
  replayed: boolean;
  snapshot: ReconciledResearchSnapshot;
  cloudEvent: R26CloudEvent;
  latencyMs: number;
  fallback?: R26Ses2FallbackEnvelope;
}

const EVENT_TYPE = 'com.meridian.r26.autonomous_ai_account_research_agent.v1';

/**
 * Deterministic conflict-free delta reconciliation using (lamportClock, replicaId) total order.
 */
export function reconcileResearchDeltas(
  deltas: readonly ResearchDelta[],
): ReconciledResearchSnapshot {
  const fields: ReconciledResearchSnapshot['fields'] = {};
  const vectorClock: Record<string, number> = {};

  for (const delta of deltas) {
    const prevClock = vectorClock[delta.replicaId] ?? 0;
    if (delta.lamportClock > prevClock) {
      vectorClock[delta.replicaId] = delta.lamportClock;
    }

    const current = fields[delta.field];
    const wins =
      !current ||
      delta.lamportClock > current.lamportClock ||
      (delta.lamportClock === current.lamportClock &&
        delta.replicaId > current.replicaId);

    if (wins) {
      fields[delta.field] = {
        value: delta.value,
        source: delta.source,
        lamportClock: delta.lamportClock,
        replicaId: delta.replicaId,
        confidence: delta.confidence,
      };
    }
  }

  const values = Object.values(fields);
  const averageConfidence =
    values.length === 0
      ? 0
      : Number(
          (
            values.reduce((acc, item) => acc + item.confidence, 0) /
            values.length
          ).toFixed(4),
        );

  return {
    fields,
    vectorClock,
    compactedDeltaCount: values.length,
    averageConfidence,
  };
}

@Injectable()
export class R26F03AccountResearchService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(private readonly store: TypeOrmR26Batch1StateRepository) {}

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

  public async createResearchRun(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateAccountResearchInput,
  ): Promise<F03OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const snapshot = reconcileResearchDeltas(input.deltas);
    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'COMPLETED';

    const payloadJson: Record<string, unknown> = {
      accountId: input.accountId,
      accountDomain: input.accountDomain.toLowerCase(),
      researchDepth: input.researchDepth,
      deltas: input.deltas,
      snapshot,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent('R26-F03', {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_LOCAL_SNAPSHOT_COMPACTED'
          : 'SNAPSHOT_COMPACTED',
        unitsConsumed: input.researchDepth === 'DEEP' ? 3 : 1,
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
    return {
      feature: 'R26-F03',
      record,
      replayed,
      snapshot,
      cloudEvent: buildCloudEvent({
        eventType: EVENT_TYPE,
        source:
          '/api/v2/rj_twenty_salesforce/autonomous-ai-account-research-agent',
        subject: `${tenantId}/${record.id}`,
        data: {
          id: record.id,
          accountId: input.accountId,
          compactedDeltaCount: snapshot.compactedDeltaCount,
          vectorClock: snapshot.vectorClock,
          auditChecksum: record.auditChecksum,
        },
      }),
      latencyMs,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R38 AI enrichment pool degraded; deterministic Lamport delta snapshot compacted locally',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async listResearchRuns(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.listByTenant('R26-F03', tenantId, limit);
  }

  public async getResearchRunById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.findById('R26-F03', tenantId, id);
  }

  public async reconcileIncomingDeltas(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateAccountResearchInput,
  ): Promise<F03OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const existing = await this.store.findById('R26-F03', tenantId, id);
    const existingPayload = (existing?.payloadJson ?? {}) as Record<
      string,
      unknown
    >;
    const existingDeltas =
      (existingPayload.deltas as ResearchDelta[] | undefined) ?? [];
    const mergedDeltas = [...existingDeltas, ...input.incomingDeltas];
    const snapshot = reconcileResearchDeltas(mergedDeltas);

    const updated = await this.store.updateOptimistic('R26-F03', {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? 'COMPLETED',
      payloadJson: {
        ...existingPayload,
        deltas: mergedDeltas,
        snapshot,
      },
      stage: 'DELTA_RECONCILED',
      unitsConsumed: 1,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    return {
      feature: 'R26-F03',
      record: updated,
      replayed: false,
      snapshot,
      cloudEvent: buildCloudEvent({
        eventType: EVENT_TYPE,
        source:
          '/api/v2/rj_twenty_salesforce/autonomous-ai-account-research-agent',
        subject: `${tenantId}/${updated.id}`,
        data: {
          id: updated.id,
          version: updated.version,
          vectorClock: snapshot.vectorClock,
          auditChecksum: updated.auditChecksum,
        },
      }),
      latencyMs,
    };
  }

  public async deleteResearchRun(
    tenantId: string,
    actorId: string,
    id: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.deleteCascading('R26-F03', tenantId, id, actorId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    const record = await this.store.findById('R26-F03', tenantId, id);
    if (!record) {
      return null;
    }
    const checkpoints = await this.store.listCheckpoints(
      'R26-F03',
      tenantId,
      id,
    );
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
        event: 'snapshot',
        data: {
          id: record.id,
          status: record.status,
          version: record.version,
          auditChecksum: record.auditChecksum,
        },
      },
    ]);
  }

  public async getUsageSummary(
    tenantId: string,
  ): Promise<{ totalUnits: number; totalEvents: number }> {
    return this.store.getUsageSummary('R26-F03', tenantId);
  }
}
