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
  F45_EVENT_TYPE,
  F45_MAX_VARIANCE_PCT,
  type CreateHierarchicalForecastInput,
  type ForecastNodeEntry,
  type UpdateHierarchicalForecastInput,
} from 'src/engine/core-modules/r26-prod/batch9/f45-hierarchical-forecasting/f45-hierarchical-forecasting.schema';
import { TypeOrmR26Batch9StateRepository } from 'src/engine/core-modules/r26-prod/batch9/repositories/r26-batch9-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F45' as const;

export type HierarchicalForecastManifest = {
  fiscalQuarter: string;
  currency: string;
  totalCommitUsd: number;
  biasAdjustedCommitUsd: number;
  totalBestCaseUsd: number;
  totalUpsideUsd: number;
  quotaAttainmentPct: number;
  variancePct: number;
  varianceSlaMet: boolean;
  forecastDigestSha256: string;
  attestationHmac: string;
};

export function computeHierarchicalForecastRollup(params: {
  tenantId: string;
  fiscalQuarter: string;
  currency: string;
  quotaTargetUsd: number;
  nodes: readonly ForecastNodeEntry[];
  applyBiasAdjustment: boolean;
  actualClosedUsd?: number;
  maxVariancePct: number;
  signingSecret: string;
}): HierarchicalForecastManifest {
  const seen = new Set<string>();
  for (const node of params.nodes) {
    if (seen.has(node.nodeId)) {
      throw new BadRequestException({
        code: 'DUPLICATE_FORECAST_NODE',
        message: `Duplicate hierarchy node '${node.nodeId}'`,
      });
    }
    if (node.parentNodeId === node.nodeId) {
      throw new BadRequestException({
        code: 'FORECAST_HIERARCHY_SELF_CYCLE',
        message: `Hierarchy node '${node.nodeId}' cannot be its own parent`,
      });
    }
    seen.add(node.nodeId);
  }

  let totalCommitUsd = 0;
  let biasAdjustedCommitUsd = 0;
  let totalBestCaseUsd = 0;
  let totalUpsideUsd = 0;

  for (const node of params.nodes) {
    const effectiveCommit = node.managerOverrideUsd ?? node.commitUsd;
    totalCommitUsd += effectiveCommit;
    biasAdjustedCommitUsd += params.applyBiasAdjustment
      ? effectiveCommit * node.repAccuracyScore
      : effectiveCommit;
    totalBestCaseUsd += node.bestCaseUsd;
    totalUpsideUsd += node.upsideUsd;
  }

  const roundedCommit = Number(totalCommitUsd.toFixed(2));
  const roundedBiasCommit = Number(biasAdjustedCommitUsd.toFixed(2));
  const roundedBestCase = Number(totalBestCaseUsd.toFixed(2));
  const roundedUpside = Number(totalUpsideUsd.toFixed(2));
  const quotaAttainmentPct = Number(
    ((roundedBiasCommit / params.quotaTargetUsd) * 100).toFixed(2),
  );

  const variancePct =
    typeof params.actualClosedUsd === 'number' && params.actualClosedUsd > 0
      ? Number(
          (
            (Math.abs(roundedBiasCommit - params.actualClosedUsd) /
              params.actualClosedUsd) *
            100
          ).toFixed(2),
        )
      : 0;

  const canonicalPayload = JSON.stringify({
    fiscalQuarter: params.fiscalQuarter.toUpperCase(),
    currency: params.currency.toUpperCase(),
    totalCommitUsd: roundedCommit,
    biasAdjustedCommitUsd: roundedBiasCommit,
    totalBestCaseUsd: roundedBestCase,
    totalUpsideUsd: roundedUpside,
    nodeCount: params.nodes.length,
  });

  const forecastDigestSha256 = createHash('sha256')
    .update(canonicalPayload, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `forecast:${params.tenantId}:${params.fiscalQuarter.toUpperCase()}:${forecastDigestSha256}`,
  );

  return {
    fiscalQuarter: params.fiscalQuarter.toUpperCase(),
    currency: params.currency.toUpperCase(),
    totalCommitUsd: roundedCommit,
    biasAdjustedCommitUsd: roundedBiasCommit,
    totalBestCaseUsd: roundedBestCase,
    totalUpsideUsd: roundedUpside,
    quotaAttainmentPct,
    variancePct,
    varianceSlaMet: variancePct < params.maxVariancePct,
    forecastDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F45HierarchicalForecastingService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch9StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      featureCode: FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createForecast(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateHierarchicalForecastInput,
  ) {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    if (this.resilience.isTenantDegraded(tenantId)) {
      return {
        featureCode: FEATURE_CODE,
        record: null,
        replayed: false,
        degradedMode: true,
        fallback: buildSes2FallbackEnvelope(
          'Forecast materialized view degraded; serving deterministic unadjusted rep commit rollup',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F45_EVENT_TYPE,
          source: '/api/v2/r26/f45/hierarchical-forecasting',
          subject: idempotencyKey,
          data: {
            tenantId,
            degraded: true,
            fiscalQuarter: input.fiscalQuarter,
          },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = computeHierarchicalForecastRollup({
      tenantId,
      fiscalQuarter: input.fiscalQuarter,
      currency: input.currency,
      quotaTargetUsd: input.quotaTargetUsd,
      nodes: input.nodes,
      applyBiasAdjustment: input.applyBiasAdjustment,
      actualClosedUsd: input.actualClosedUsd,
      maxVariancePct: input.maxVariancePct,
      signingSecret: secret,
    });

    const payloadJson = {
      fiscalQuarter: manifest.fiscalQuarter,
      currency: manifest.currency,
      quotaTargetUsd: input.quotaTargetUsd,
      nodes: input.nodes,
      applyBiasAdjustment: input.applyBiasAdjustment,
      actualClosedUsd: input.actualClosedUsd ?? null,
      maxVariancePct: input.maxVariancePct,
      manifest,
      slaMet: manifest.varianceSlaMet,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: manifest.varianceSlaMet ? 'ACTIVE' : 'DEGRADED',
        payloadJson,
        stage: 'FORECAST_ROLLED_UP',
        unitsConsumed: input.nodes.length,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    this.resilience.recordSuccess(tenantId);

    return {
      featureCode: FEATURE_CODE,
      record: result.record,
      replayed: result.replayed,
      checkpointId: result.checkpointId,
      degradedMode: false,
      manifest,
      event: buildCloudEvent({
        eventType: F45_EVENT_TYPE,
        source: '/api/v2/r26/f45/hierarchical-forecasting',
        subject: result.record.id,
        data: {
          tenantId,
          fiscalQuarter: manifest.fiscalQuarter,
          biasAdjustedCommitUsd: manifest.biasAdjustedCommitUsd,
          forecastDigestSha256: manifest.forecastDigestSha256,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listForecasts(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return {
      featureCode: FEATURE_CODE,
      items,
      total: items.length,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async getForecast(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const found = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} forecast ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updateForecast(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateHierarchicalForecastInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getForecast(tenantId, id);
    const current = existing.payloadJson;

    const nextNodes =
      input.nodes ??
      (current['nodes'] as ForecastNodeEntry[] | undefined) ??
      [];
    const nextActual =
      input.actualClosedUsd ??
      (typeof current['actualClosedUsd'] === 'number'
        ? current['actualClosedUsd']
        : undefined);

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = computeHierarchicalForecastRollup({
      tenantId,
      fiscalQuarter: String(current['fiscalQuarter'] ?? 'FY27-Q1'),
      currency: String(current['currency'] ?? 'USD'),
      quotaTargetUsd: Number(current['quotaTargetUsd'] ?? 1_000_000),
      nodes: nextNodes,
      applyBiasAdjustment: Boolean(current['applyBiasAdjustment'] ?? true),
      actualClosedUsd: nextActual,
      maxVariancePct: Number(current['maxVariancePct'] ?? F45_MAX_VARIANCE_PCT),
      signingSecret: secret,
    });

    const nextPayload: Record<string, unknown> = {
      ...current,
      nodes: nextNodes,
      actualClosedUsd: nextActual ?? null,
      manifest,
      slaMet: manifest.varianceSlaMet,
    };

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? (manifest.varianceSlaMet ? 'ACTIVE' : 'DEGRADED'),
      payloadJson: nextPayload,
      stage: 'FORECAST_OVERRIDE_APPLIED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      manifest,
      event: buildCloudEvent({
        eventType: F45_EVENT_TYPE,
        source: '/api/v2/r26/f45/hierarchical-forecasting',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          biasAdjustedCommitUsd: manifest.biasAdjustedCommitUsd,
          forecastDigestSha256: manifest.forecastDigestSha256,
        },
      }),
    };
  }

  public async deleteForecast(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.repository.getUsageSummary(
      FEATURE_CODE,
      tenantId,
    );
    return {
      featureCode: FEATURE_CODE,
      tenantId,
      ...summary,
    };
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getForecast(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      existing.id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: 'r26.f45.checkpoint',
        data: {
          id: cp.id,
          stage: cp.stage,
          sequenceNo: cp.sequenceNo,
          digestSha256: cp.digestSha256,
        },
      })),
    );
  }
}
