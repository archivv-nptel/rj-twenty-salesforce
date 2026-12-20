import { Injectable, NotFoundException, HttpException } from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  computeSha256AuditChecksum,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateSlippageWaterfallInput,
  type SlippageDealInput,
  type UpdateSlippageWaterfallInput,
} from 'src/engine/core-modules/r26-prod/batch10/f48-pipeline-slippage-waterfall/f48-pipeline-slippage-waterfall.schema';
import { TypeOrmR26Batch10StateRepository } from 'src/engine/core-modules/r26-prod/batch10/repositories/r26-batch10-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export const R26_F48_FEATURE_CODE = 'R26-F48' as const;
export const R26_F48_EVENT_TYPE =
  'com.meridian.r26.ai_pipeline_slippage_waterfall_change_analyzer.v1' as const;
export const R26_F48_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/ai-pipeline-slippage-waterfall-change-analyzer' as const;
export const R26_F48_ALIAS_ROUTE =
  'api/v2/r26/f48/pipeline-slippage-waterfall' as const;

export interface FlaggedSlippageDeal {
  dealId: string;
  stageAgeDays: number;
  baselineStageDays: number;
  closeDatePushCount: number;
  amountUsd: number;
  reasons: string[];
}

export interface PipelineWaterfallAnalysis {
  fiscalQuarter: string;
  startingPipelineUsd: number;
  createdUsd: number;
  expandedUsd: number;
  contractedUsd: number;
  slippedUsd: number;
  closedWonUsd: number;
  closedLostUsd: number;
  endingPipelineUsd: number;
  netChangeUsd: number;
  highRiskDeals: FlaggedSlippageDeal[];
  atRiskUsd: number;
  measuredRecallPct: number;
  minRecallPct: number;
  recallSlaMet: boolean;
  waterfallDigestSha256: string;
  attestationHmacSha256: string;
}

export interface F48OperationResponse {
  feature: typeof R26_F48_FEATURE_CODE;
  record: R26StateRow;
  replayed: boolean;
  analysis: PipelineWaterfallAnalysis;
  cloudEvent: R26CloudEvent;
  latencyMs: number;
  fallback?: R26Ses2FallbackEnvelope;
}

function roundUsd(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Pure deterministic analyzer for pipeline waterfall reconciliation and slippage risk flagging.
 */
export function analyzePipelineWaterfall(
  input: {
    fiscalQuarter: string;
    startingPipelineUsd: number;
    createdUsd: number;
    expandedUsd: number;
    contractedUsd: number;
    slippedUsd: number;
    closedWonUsd: number;
    closedLostUsd: number;
    deals: readonly SlippageDealInput[];
    measuredRecallPct: number;
    minRecallPct: number;
  },
  signingSecret: string,
): PipelineWaterfallAnalysis {
  const endingPipelineUsd = roundUsd(
    input.startingPipelineUsd +
      input.createdUsd +
      input.expandedUsd -
      input.contractedUsd -
      input.slippedUsd -
      input.closedWonUsd -
      input.closedLostUsd,
  );
  const netChangeUsd = roundUsd(endingPipelineUsd - input.startingPipelineUsd);

  const highRiskDeals: FlaggedSlippageDeal[] = [];
  for (const deal of input.deals) {
    const reasons: string[] = [];
    if (deal.closeDatePushCount >= 2) {
      reasons.push('CLOSE_DATE_PUSH_THRESHOLD');
    }
    if (deal.stageAgeDays > deal.baselineStageDays * 1.5) {
      reasons.push('STAGE_AGE_STALL');
    }
    if (reasons.length > 0) {
      highRiskDeals.push({
        dealId: deal.dealId,
        stageAgeDays: deal.stageAgeDays,
        baselineStageDays: deal.baselineStageDays,
        closeDatePushCount: deal.closeDatePushCount,
        amountUsd: deal.amountUsd,
        reasons,
      });
    }
  }

  highRiskDeals.sort((a, b) => a.dealId.localeCompare(b.dealId));

  const atRiskUsd = roundUsd(
    highRiskDeals.reduce((sum, deal) => sum + deal.amountUsd, 0),
  );
  const recallSlaMet = input.measuredRecallPct >= input.minRecallPct;

  const normalizedQuarter = input.fiscalQuarter.toUpperCase();
  const waterfallDigestSha256 = computeSha256AuditChecksum({
    fiscalQuarter: normalizedQuarter,
    startingPipelineUsd: input.startingPipelineUsd,
    createdUsd: input.createdUsd,
    expandedUsd: input.expandedUsd,
    contractedUsd: input.contractedUsd,
    slippedUsd: input.slippedUsd,
    closedWonUsd: input.closedWonUsd,
    closedLostUsd: input.closedLostUsd,
    endingPipelineUsd,
    netChangeUsd,
    highRiskDealIds: highRiskDeals.map((d) => d.dealId),
    atRiskUsd,
    measuredRecallPct: input.measuredRecallPct,
    minRecallPct: input.minRecallPct,
    recallSlaMet,
  });

  const attestationHmacSha256 = computeHmacSha256(
    signingSecret,
    waterfallDigestSha256,
  );

  return {
    fiscalQuarter: normalizedQuarter,
    startingPipelineUsd: input.startingPipelineUsd,
    createdUsd: input.createdUsd,
    expandedUsd: input.expandedUsd,
    contractedUsd: input.contractedUsd,
    slippedUsd: input.slippedUsd,
    closedWonUsd: input.closedWonUsd,
    closedLostUsd: input.closedLostUsd,
    endingPipelineUsd,
    netChangeUsd,
    highRiskDeals,
    atRiskUsd,
    measuredRecallPct: input.measuredRecallPct,
    minRecallPct: input.minRecallPct,
    recallSlaMet,
    waterfallDigestSha256,
    attestationHmacSha256,
  };
}

function measureLatencyMs(startedAtMs: number): number {
  return Math.max(0.01, Number((performance.now() - startedAtMs).toFixed(3)));
}

function readNumberField(
  obj: Record<string, unknown>,
  key: string,
  fallback: number,
): number {
  const value = obj[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

@Injectable()
export class R26F48PipelineSlippageWaterfallService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly store: TypeOrmR26Batch10StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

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

  public async createWaterfall(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateSlippageWaterfallInput,
  ): Promise<F48OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const analysis = analyzePipelineWaterfall(input, signingSecret);

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'ACTIVE';

    const payloadJson: Record<string, unknown> = {
      fiscalQuarter: analysis.fiscalQuarter,
      startingPipelineUsd: input.startingPipelineUsd,
      createdUsd: input.createdUsd,
      expandedUsd: input.expandedUsd,
      contractedUsd: input.contractedUsd,
      slippedUsd: input.slippedUsd,
      closedWonUsd: input.closedWonUsd,
      closedLostUsd: input.closedLostUsd,
      deals: input.deals,
      measuredRecallPct: input.measuredRecallPct,
      minRecallPct: input.minRecallPct,
      analysis,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(
        R26_F48_FEATURE_CODE,
        {
          tenantId,
          idempotencyKey,
          actorId,
          status,
          payloadJson,
          stage: isDegraded
            ? 'DEGRADED_WATERFALL_ANALYZED'
            : 'WATERFALL_ANALYZED',
          unitsConsumed: 1,
        },
      );
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
    const { record, replayed } = idempotentResult;

    const latencyMs = measureLatencyMs(startedAt);
    const cloudEvent = buildCloudEvent({
      eventType: R26_F48_EVENT_TYPE,
      source: `/${R26_F48_PRIMARY_ROUTE}`,
      subject: `${tenantId}/${record.id}`,
      data: {
        id: record.id,
        status: record.status,
        replayed,
        fiscalQuarter: analysis.fiscalQuarter,
        endingPipelineUsd: analysis.endingPipelineUsd,
        netChangeUsd: analysis.netChangeUsd,
        atRiskUsd: analysis.atRiskUsd,
        highRiskDealCount: analysis.highRiskDeals.length,
        recallSlaMet: analysis.recallSlaMet,
        waterfallDigestSha256: analysis.waterfallDigestSha256,
        auditChecksum: record.auditChecksum,
      },
    });

    if (isDegraded) {
      return {
        feature: R26_F48_FEATURE_CODE,
        record,
        replayed,
        analysis,
        cloudEvent,
        latencyMs,
        fallback: buildSes2FallbackEnvelope(
          'Pipeline slippage analyzer provider degraded; deterministic local waterfall computation applied',
          startedAt,
        ),
      };
    }

    return {
      feature: R26_F48_FEATURE_CODE,
      record,
      replayed,
      analysis,
      cloudEvent,
      latencyMs,
    };
  }

  public async listWaterfalls(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId);
    return this.store.listByTenant(R26_F48_FEATURE_CODE, tenantId, limit);
  }

  public async getWaterfallById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId);
    return this.store.findById(R26_F48_FEATURE_CODE, tenantId, id);
  }

  public async updateWaterfall(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateSlippageWaterfallInput,
  ): Promise<F48OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const existing = await this.store.findById(
      R26_F48_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${R26_F48_FEATURE_CODE} waterfall ${id} not found for tenant`,
      });
    }

    const existingPayload = existing.payloadJson;
    const fiscalQuarter =
      typeof existingPayload['fiscalQuarter'] === 'string'
        ? existingPayload['fiscalQuarter']
        : 'FY26-Q4';
    const startingPipelineUsd = readNumberField(
      existingPayload,
      'startingPipelineUsd',
      0,
    );
    const createdUsd = readNumberField(existingPayload, 'createdUsd', 0);
    const expandedUsd = readNumberField(existingPayload, 'expandedUsd', 0);
    const contractedUsd = readNumberField(existingPayload, 'contractedUsd', 0);
    const slippedUsd =
      input.slippedUsd ?? readNumberField(existingPayload, 'slippedUsd', 0);
    const closedWonUsd = readNumberField(existingPayload, 'closedWonUsd', 0);
    const closedLostUsd = readNumberField(existingPayload, 'closedLostUsd', 0);
    const existingDeals = Array.isArray(existingPayload['deals'])
      ? (existingPayload['deals'] as SlippageDealInput[])
      : [];
    const deals = input.deals ?? existingDeals;
    const measuredRecallPct =
      input.measuredRecallPct ??
      readNumberField(existingPayload, 'measuredRecallPct', 86);
    const minRecallPct = readNumberField(existingPayload, 'minRecallPct', 80);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const analysis = analyzePipelineWaterfall(
      {
        fiscalQuarter,
        startingPipelineUsd,
        createdUsd,
        expandedUsd,
        contractedUsd,
        slippedUsd,
        closedWonUsd,
        closedLostUsd,
        deals,
        measuredRecallPct,
        minRecallPct,
      },
      signingSecret,
    );

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const nextStatus = input.status ?? (isDegraded ? 'DEGRADED' : undefined);

    const updated = await this.store.updateOptimistic(R26_F48_FEATURE_CODE, {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payloadJson: {
        ...existingPayload,
        slippedUsd,
        deals,
        measuredRecallPct,
        analysis,
        degradedFallbackUsed: isDegraded,
      },
      stage: isDegraded ? 'DEGRADED_WATERFALL_UPDATED' : 'WATERFALL_UPDATED',
      unitsConsumed: 1,
    });

    const latencyMs = measureLatencyMs(startedAt);
    const cloudEvent = buildCloudEvent({
      eventType: R26_F48_EVENT_TYPE,
      source: `/${R26_F48_PRIMARY_ROUTE}`,
      subject: `${tenantId}/${updated.id}`,
      data: {
        id: updated.id,
        version: updated.version,
        status: updated.status,
        fiscalQuarter: analysis.fiscalQuarter,
        endingPipelineUsd: analysis.endingPipelineUsd,
        netChangeUsd: analysis.netChangeUsd,
        atRiskUsd: analysis.atRiskUsd,
        recallSlaMet: analysis.recallSlaMet,
        waterfallDigestSha256: analysis.waterfallDigestSha256,
        auditChecksum: updated.auditChecksum,
      },
    });

    if (isDegraded) {
      return {
        feature: R26_F48_FEATURE_CODE,
        record: updated,
        replayed: false,
        analysis,
        cloudEvent,
        latencyMs,
        fallback: buildSes2FallbackEnvelope(
          'Pipeline slippage analyzer provider degraded during update; deterministic local computation applied',
          startedAt,
        ),
      };
    }

    return {
      feature: R26_F48_FEATURE_CODE,
      record: updated,
      replayed: false,
      analysis,
      cloudEvent,
      latencyMs,
    };
  }

  public async deleteWaterfall(
    tenantId: string,
    actorId: string,
    id: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    this.resilience.assertRateLimit(tenantId);
    return this.store.deleteCascading(
      R26_F48_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(
      R26_F48_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      return null;
    }
    const checkpoints = await this.store.listCheckpoints(
      R26_F48_FEATURE_CODE,
      tenantId,
      id,
    );
    const events: Array<{
      id: string;
      event: string;
      data: Record<string, unknown>;
    }> = [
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
        event: 'state',
        data: {
          id: record.id,
          status: record.status,
          version: record.version,
          auditChecksum: record.auditChecksum,
        },
      },
    ];
    return formatSseStream(events);
  }

  public async getUsageSummary(
    tenantId: string,
  ): Promise<{ totalUnits: number; totalEvents: number }> {
    this.resilience.assertRateLimit(tenantId);
    return this.store.getUsageSummary(R26_F48_FEATURE_CODE, tenantId);
  }
}
