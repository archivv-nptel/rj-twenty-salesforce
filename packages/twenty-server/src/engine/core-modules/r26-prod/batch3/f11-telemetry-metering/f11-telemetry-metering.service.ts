import { createHash } from 'node:crypto';
import { Injectable, NotFoundException, HttpException } from '@nestjs/common';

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
  type CreateTelemetrySloWindowInput,
  type F11TelemetrySpan,
  type UpdateTelemetrySloWindowInput,
} from 'src/engine/core-modules/r26-prod/batch3/f11-telemetry-metering/f11-telemetry-metering.schema';
import { TypeOrmR26Batch3StateRepository } from 'src/engine/core-modules/r26-prod/batch3/repositories/r26-batch3-state.repository';

export const F11_EVENT_TYPE =
  'com.meridian.r26.r07_telemetry_error_usage_metering_hook.v1';

export interface F11SamplingDecision {
  traceId: string;
  spanName: string;
  sampled: boolean;
  reason:
    | 'TAIL_ERROR_PRESERVED'
    | 'TAIL_HIGH_LATENCY_PRESERVED'
    | 'TAIL_COST_ANOMALY_PRESERVED'
    | 'HEAD_DETERMINISTIC_SAMPLED'
    | 'DROPPED_NORMAL';
}

export interface F11TelemetrySummary {
  totalSpans: number;
  sampledCount: number;
  errorPreservedCount: number;
  highLatencyPreservedCount: number;
  costAnomalyPreservedCount: number;
  totalCostMicroUsd: number;
  avgCpuOverheadPct: number;
  withinCpuOverheadSla: boolean;
  observedAvailability: number;
  sloBurnRate: number;
  windowDigestSha256: string;
}

export interface F11ExecutionResult {
  feature: 'R26-F11';
  replayed: boolean;
  record: R26StateRow;
  summary: F11TelemetrySummary;
  decisions: F11SamplingDecision[];
  latencyMs: number;
  degradedFallback: R26Ses2FallbackEnvelope | null;
  cloudEvent: R26CloudEvent;
}

/**
 * R26-F11: R07 Telemetry, Error & Usage Metering Hook (OWN-14).
 * - Head + tail-based adaptive sampling preserving 100% of error, high-latency, and cost-anomaly traces
 * - Deterministic SHA-256 head sampling bucket (zero non-cryptographic hashes)
 * - SLO error-budget burn-rate computation and < 1.5% CPU instrumentation overhead check
 * - Live TypeORM persistence via TypeOrmR26Batch3StateRepository (zero in-memory domain stores)
 */
@Injectable()
export class R26F11TelemetryMeteringService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(private readonly stateRepo: TypeOrmR26Batch3StateRepository) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: 'R26-F11',
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public evaluateAdaptiveSampling(input: {
    spans: readonly F11TelemetrySpan[];
    headSampleRate: number;
    highLatencyThresholdMs: number;
    costAnomalyThresholdMicroUsd: number;
    sloTargetAvailability: number;
    maxCpuOverheadPct: number;
  }): { summary: F11TelemetrySummary; decisions: F11SamplingDecision[] } {
    let sampledCount = 0;
    let errorPreservedCount = 0;
    let highLatencyPreservedCount = 0;
    let costAnomalyPreservedCount = 0;
    let errorSpanTotal = 0;
    let totalCostMicroUsd = 0;
    let cpuSum = 0;

    const decisions: F11SamplingDecision[] = input.spans.map((span) => {
      totalCostMicroUsd += span.costMicroUsd;
      cpuSum += span.cpuOverheadPct;
      const isErr = span.isError || span.statusCode >= 500;
      if (isErr) {
        errorSpanTotal += 1;
        sampledCount += 1;
        errorPreservedCount += 1;
        return {
          traceId: span.traceId,
          spanName: span.spanName,
          sampled: true,
          reason: 'TAIL_ERROR_PRESERVED',
        };
      }
      if (span.durationMs >= input.highLatencyThresholdMs) {
        sampledCount += 1;
        highLatencyPreservedCount += 1;
        return {
          traceId: span.traceId,
          spanName: span.spanName,
          sampled: true,
          reason: 'TAIL_HIGH_LATENCY_PRESERVED',
        };
      }
      if (span.costMicroUsd >= input.costAnomalyThresholdMicroUsd) {
        sampledCount += 1;
        costAnomalyPreservedCount += 1;
        return {
          traceId: span.traceId,
          spanName: span.spanName,
          sampled: true,
          reason: 'TAIL_COST_ANOMALY_PRESERVED',
        };
      }

      // Deterministic SHA-256 head-sampling bucket in [0, 1)
      const digest = createHash('sha256').update(span.traceId).digest();
      const bucket = digest.readUInt32BE(0) / 0x1_0000_0000;
      if (bucket < input.headSampleRate) {
        sampledCount += 1;
        return {
          traceId: span.traceId,
          spanName: span.spanName,
          sampled: true,
          reason: 'HEAD_DETERMINISTIC_SAMPLED',
        };
      }

      return {
        traceId: span.traceId,
        spanName: span.spanName,
        sampled: false,
        reason: 'DROPPED_NORMAL',
      };
    });

    const totalSpans = input.spans.length;
    const avgCpuOverheadPct = Number((cpuSum / totalSpans).toFixed(4));
    const withinCpuOverheadSla = avgCpuOverheadPct <= input.maxCpuOverheadPct;
    const observedAvailability = Number(
      ((totalSpans - errorSpanTotal) / totalSpans).toFixed(6),
    );
    const errorBudget = Math.max(1e-6, 1 - input.sloTargetAvailability);
    const actualErrorRate = errorSpanTotal / totalSpans;
    const sloBurnRate = Number((actualErrorRate / errorBudget).toFixed(3));

    const windowDigestSha256 = computeSha256AuditChecksum({
      totalSpans,
      sampledCount,
      errorPreservedCount,
      highLatencyPreservedCount,
      costAnomalyPreservedCount,
      totalCostMicroUsd,
      sloBurnRate,
    });

    return {
      summary: {
        totalSpans,
        sampledCount,
        errorPreservedCount,
        highLatencyPreservedCount,
        costAnomalyPreservedCount,
        totalCostMicroUsd,
        avgCpuOverheadPct,
        withinCpuOverheadSla,
        observedAvailability,
        sloBurnRate,
        windowDigestSha256,
      },
      decisions,
    };
  }

  public async ingestTelemetryWindow(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateTelemetrySloWindowInput,
  ): Promise<F11ExecutionResult> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const degradedFallback = isDegraded
      ? buildSes2FallbackEnvelope(
          'OTel collector degraded; head sampling clamped to 0 while preserving 100% tail errors/anomalies',
          startedAt,
        )
      : null;

    const evaluated = this.evaluateAdaptiveSampling({
      spans: input.spans,
      headSampleRate: isDegraded ? 0 : input.headSampleRate,
      highLatencyThresholdMs: input.highLatencyThresholdMs,
      costAnomalyThresholdMicroUsd: input.costAnomalyThresholdMicroUsd,
      sloTargetAvailability: input.sloTargetAvailability,
      maxCpuOverheadPct: input.maxCpuOverheadPct,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    const payloadJson: Record<string, unknown> = {
      serviceName: input.serviceName,
      windowMinutes: input.windowMinutes,
      headSampleRate: input.headSampleRate,
      highLatencyThresholdMs: input.highLatencyThresholdMs,
      costAnomalyThresholdMicroUsd: input.costAnomalyThresholdMicroUsd,
      sloTargetAvailability: input.sloTargetAvailability,
      maxCpuOverheadPct: input.maxCpuOverheadPct,
      spans: input.spans,
      summary: evaluated.summary,
      decisions: evaluated.decisions,
      latencyMs,
      degradedFallback,
    };

    let upsert: Awaited<ReturnType<typeof this.stateRepo.createIdempotent>>;
    try {
      upsert = await this.stateRepo.createIdempotent('R26-F11', {
        tenantId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        actorId,
        stage: isDegraded ? 'DEGRADED_TAIL_ONLY_RING' : 'OTEL_WINDOW_METERED',
        unitsConsumed: Math.max(1, evaluated.summary.sampledCount),
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    this.resilience.recordSuccess(tenantId);

    const cloudEvent = buildCloudEvent({
      eventType: F11_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26/f11`,
      subject: upsert.record.id,
      data: {
        tenantId,
        recordId: upsert.record.id,
        replayed: upsert.replayed,
        serviceName: input.serviceName,
        sampledCount: evaluated.summary.sampledCount,
        sloBurnRate: evaluated.summary.sloBurnRate,
        windowDigestSha256: evaluated.summary.windowDigestSha256,
        latencyMs,
      },
    });

    return {
      feature: 'R26-F11',
      replayed: upsert.replayed,
      record: upsert.record,
      summary: evaluated.summary,
      decisions: evaluated.decisions,
      latencyMs,
      degradedFallback,
      cloudEvent,
    };
  }

  public async listWindows(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.listByTenant('R26-F11', tenantId, limit);
  }

  public async getWindowById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.findById('R26-F11', tenantId, id);
  }

  public async updateWindow(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateTelemetrySloWindowInput,
  ): Promise<{ feature: 'R26-F11'; record: R26StateRow; latencyMs: number }> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const existing = await this.stateRepo.findById('R26-F11', tenantId, id);
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F11 telemetry window ${id} not found`,
      });
    }

    const prev = existing.payloadJson;
    const spans = input.spans ?? (prev.spans as F11TelemetrySpan[]) ?? [];
    const headSampleRate =
      input.headSampleRate ??
      (typeof prev.headSampleRate === 'number' ? prev.headSampleRate : 0.1);
    const highLatencyThresholdMs =
      input.highLatencyThresholdMs ??
      (typeof prev.highLatencyThresholdMs === 'number'
        ? prev.highLatencyThresholdMs
        : 250);
    const costAnomalyThresholdMicroUsd =
      input.costAnomalyThresholdMicroUsd ??
      (typeof prev.costAnomalyThresholdMicroUsd === 'number'
        ? prev.costAnomalyThresholdMicroUsd
        : 50_000);
    const sloTargetAvailability =
      typeof prev.sloTargetAvailability === 'number'
        ? prev.sloTargetAvailability
        : 0.999;
    const maxCpuOverheadPct =
      typeof prev.maxCpuOverheadPct === 'number' ? prev.maxCpuOverheadPct : 1.5;

    const evaluated =
      spans.length > 0
        ? this.evaluateAdaptiveSampling({
            spans,
            headSampleRate,
            highLatencyThresholdMs,
            costAnomalyThresholdMicroUsd,
            sloTargetAvailability,
            maxCpuOverheadPct,
          })
        : null;

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    const updated = await this.stateRepo.updateOptimistic('R26-F11', {
      tenantId,
      id,
      expectedVersion: input.expectedVersion,
      status: input.status,
      actorId,
      stage: 'OTEL_WINDOW_RECOMPUTED',
      unitsConsumed: 1,
      payloadJson: {
        ...prev,
        headSampleRate,
        highLatencyThresholdMs,
        costAnomalyThresholdMicroUsd,
        spans,
        summary: evaluated?.summary ?? prev.summary,
        decisions: evaluated?.decisions ?? prev.decisions,
        latencyMs,
      },
    });

    return { feature: 'R26-F11', record: updated, latencyMs };
  }

  public async deleteWindow(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.deleteCascading('R26-F11', tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.getUsageSummary('R26-F11', tenantId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    const record = await this.stateRepo.findById('R26-F11', tenantId, id);
    if (!record) {
      return null;
    }
    const checkpoints = await this.stateRepo.listCheckpoints(
      'R26-F11',
      tenantId,
      id,
    );
    const frames: {
      id: string;
      event: string;
      data: Record<string, unknown>;
    }[] = checkpoints.map((ckpt) => ({
      id: `${id}:${ckpt.sequenceNo}`,
      event: 'r26.f11.checkpoint',
      data: {
        feature: 'R26-F11',
        recordId: id,
        sequenceNo: ckpt.sequenceNo,
        stage: ckpt.stage,
        digestSha256: ckpt.digestSha256,
      },
    }));
    frames.push({
      id: `${id}:complete`,
      event: 'r26.f11.complete',
      data: {
        feature: 'R26-F11',
        recordId: id,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    });
    return formatSseStream(frames);
  }
}
