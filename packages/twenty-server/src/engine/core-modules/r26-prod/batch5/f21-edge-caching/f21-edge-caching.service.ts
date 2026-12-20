import { createHash } from 'node:crypto';
import { HttpException, Injectable } from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F21_EVENT_TYPE,
  type CreatePerfBenchmarkRunInput,
  type UpdatePerfBenchmarkRunInput,
} from 'src/engine/core-modules/r26-prod/batch5/f21-edge-caching/f21-edge-caching.schema';
import { TypeOrmR26Batch5StateRepository } from 'src/engine/core-modules/r26-prod/batch5/repositories/r26-batch5-state.repository';

const FEATURE_CODE = 'R26-F21' as const;

export type LatencyBenchmarkEvaluation = {
  baselineP50Ms: number;
  baselineP95Ms: number;
  optimizedP50Ms: number;
  optimizedP95Ms: number;
  p95ReductionPercent: number;
  coalescingRatio: number;
  slaReductionMet: boolean;
};

function computePercentile(
  samples: readonly number[],
  percentile: number,
): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil((percentile / 100) * sorted.length) - 1;
  const idx = Math.min(Math.max(rank, 0), sorted.length - 1);
  return Number((sorted[idx] ?? 0).toFixed(3));
}

export function evaluateEdgeLatencyBenchmark(params: {
  baselineLatenciesMs: readonly number[];
  optimizedLatenciesMs: readonly number[];
  concurrentRequests: number;
  originCallsExecuted: number;
  targetReductionPercent: number;
}): LatencyBenchmarkEvaluation {
  const baselineP50Ms = computePercentile(params.baselineLatenciesMs, 50);
  const baselineP95Ms = computePercentile(params.baselineLatenciesMs, 95);
  const optimizedP50Ms = computePercentile(params.optimizedLatenciesMs, 50);
  const optimizedP95Ms = computePercentile(params.optimizedLatenciesMs, 95);

  const p95ReductionPercent =
    baselineP95Ms > 0
      ? Number(
          (((baselineP95Ms - optimizedP95Ms) / baselineP95Ms) * 100).toFixed(2),
        )
      : 0;

  const coalescingRatio = Number(
    (
      Math.max(0, params.concurrentRequests - params.originCallsExecuted) /
      Math.max(1, params.concurrentRequests)
    ).toFixed(4),
  );

  return {
    baselineP50Ms,
    baselineP95Ms,
    optimizedP50Ms,
    optimizedP95Ms,
    p95ReductionPercent,
    coalescingRatio,
    slaReductionMet: p95ReductionPercent >= params.targetReductionPercent,
  };
}

export function buildSingleflightKey(
  tenantId: string,
  routePattern: string,
  coalesceKey: string,
): string {
  return createHash('sha256')
    .update(`${tenantId}::${routePattern}::${coalesceKey}`, 'utf8')
    .digest('hex');
}

@Injectable()
export class R26F21EdgeCachingService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(private readonly repository: TypeOrmR26Batch5StateRepository) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public async recordBenchmarkRun(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreatePerfBenchmarkRunInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const evaluation = evaluateEdgeLatencyBenchmark({
      baselineLatenciesMs: input.baselineLatenciesMs,
      optimizedLatenciesMs: input.optimizedLatenciesMs,
      concurrentRequests: input.concurrentRequests,
      originCallsExecuted: input.originCallsExecuted,
      targetReductionPercent: input.targetReductionPercent,
    });

    const singleflightKeySha256 = buildSingleflightKey(
      tenantId,
      input.routePattern,
      input.coalesceKey,
    );
    const serverLatencyMs = Number((performance.now() - startMs).toFixed(3));

    const payloadJson: Record<string, unknown> = {
      routePattern: input.routePattern,
      cachePolicy: isDegraded ? 'EDGE_BYPASS' : input.cachePolicy,
      ttlSeconds: input.ttlSeconds,
      coalesceKey: input.coalesceKey,
      singleflightKeySha256,
      concurrentRequests: input.concurrentRequests,
      originCallsExecuted: input.originCallsExecuted,
      targetReductionPercent: input.targetReductionPercent,
      baselineLatenciesMs: input.baselineLatenciesMs,
      optimizedLatenciesMs: input.optimizedLatenciesMs,
      evaluation,
      serverLatencyMs,
      degradedFallbackUsed: isDegraded,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: isDegraded
          ? 'DEGRADED'
          : evaluation.slaReductionMet
            ? 'COMPLETED'
            : 'ACTIVE',
        payloadJson,
        stage: isDegraded
          ? 'EDGE_BYPASS_FALLBACK'
          : evaluation.slaReductionMet
            ? 'SLA_TARGET_MET'
            : 'BENCHMARK_RECORDED',
        unitsConsumed: 1,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const cloudEvent = buildCloudEvent({
      eventType: F21_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26-f21`,
      subject: result.record.id,
      data: {
        resourceId: result.record.id,
        routePattern: input.routePattern,
        p95ReductionPercent: evaluation.p95ReductionPercent,
        slaReductionMet: evaluation.slaReductionMet,
      },
    });

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      evaluation,
      singleflightKeySha256,
      serverLatencyMs,
      cloudEvent,
      degradedFallback: isDegraded
        ? buildSes2FallbackEnvelope(
            'Edge cache bypassed; serving direct origin stream fallback',
            startMs,
            result.record.id,
          )
        : null,
    };
  }

  public async listRuns(tenantId: string, limit = 50): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getRunById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.findById(FEATURE_CODE, tenantId, id);
  }

  public async updateRun(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdatePerfBenchmarkRunInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.repository.findById(FEATURE_CODE, tenantId, id);
    const base = existing?.payloadJson ?? {};
    const baselineLatenciesMs = Array.isArray(base.baselineLatenciesMs)
      ? (base.baselineLatenciesMs as number[])
      : [100, 120];
    const optimizedLatenciesMs =
      input.optimizedLatenciesMs ??
      (Array.isArray(base.optimizedLatenciesMs)
        ? (base.optimizedLatenciesMs as number[])
        : [50, 60]);
    const concurrentRequests =
      typeof base.concurrentRequests === 'number'
        ? base.concurrentRequests
        : 50;
    const originCallsExecuted =
      typeof base.originCallsExecuted === 'number'
        ? base.originCallsExecuted
        : 1;
    const targetReductionPercent =
      typeof base.targetReductionPercent === 'number'
        ? base.targetReductionPercent
        : 40;

    const evaluation = evaluateEdgeLatencyBenchmark({
      baselineLatenciesMs,
      optimizedLatenciesMs,
      concurrentRequests,
      originCallsExecuted,
      targetReductionPercent,
    });

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      tenantId,
      actorId,
      id,
      expectedVersion: input.expectedVersion,
      status:
        input.status ?? (evaluation.slaReductionMet ? 'COMPLETED' : 'ACTIVE'),
      payloadJson: {
        ...base,
        cachePolicy:
          input.cachePolicy ?? base.cachePolicy ?? 'SINGLEFLIGHT_COALESCE',
        ttlSeconds: input.ttlSeconds ?? base.ttlSeconds ?? 60,
        optimizedLatenciesMs,
        evaluation,
      },
      stage: evaluation.slaReductionMet ? 'SLA_TARGET_MET' : 'POLICY_UPDATED',
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      evaluation,
    };
  }

  public async deleteRun(tenantId: string, actorId: string, id: string) {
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
