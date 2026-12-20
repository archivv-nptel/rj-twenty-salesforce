import { BadRequestException, Injectable, HttpException } from '@nestjs/common';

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
  type CreateFxSplitCreditInput,
  type FxRateSource,
  type FxSplitItemInput,
  type FxSplitRole,
  type UpdateFxSplitCreditInput,
} from 'src/engine/core-modules/r26-prod/batch10/f47-fx-split-credit/f47-fx-split-credit.schema';
import { TypeOrmR26Batch10StateRepository } from 'src/engine/core-modules/r26-prod/batch10/repositories/r26-batch10-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export const F47_FEATURE_CODE = 'R26-F47' as const;
export const F47_EVENT_TYPE =
  'com.meridian.r26.multi_currency_fx_normalization_split_credit_attribution.v1';
export const F47_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/multi-currency-fx-normalization-split-credit-attribution';
export const F47_ALIAS_ROUTE = 'api/v2/r26/f47/fx-split-credit';

const SPLIT_TOLERANCE = 0.001;

export interface F47AllocatedSplit {
  repId: string;
  role: FxSplitRole;
  creditPct: number;
  allocatedBaseCents: number;
  allocatedBaseAmount: number;
}

export interface F47AttributionResult {
  dealId: string;
  sourceCurrency: string;
  baseCurrency: string;
  amountSource: number;
  lockedFxRate: number;
  fxRateDate: string;
  fxRateSource: FxRateSource;
  normalizedBaseCents: number;
  normalizedBaseAmount: number;
  totalCreditPct: number;
  roundingDiscrepancyCents: number;
  allocations: F47AllocatedSplit[];
  attributionDigest: string;
  attestationSignature: string;
}

export interface F47OperationResponse {
  feature: 'R26-F47';
  record: R26StateRow;
  replayed: boolean;
  attribution: F47AttributionResult;
  cloudEvent: R26CloudEvent;
  latencyMs: number;
  fallback?: R26Ses2FallbackEnvelope;
}

export interface ComputeFxSplitAttributionParams {
  dealId: string;
  sourceCurrency: string;
  baseCurrency: string;
  amountSource: number;
  lockedFxRate: number;
  fxRateDate: string;
  fxRateSource: FxRateSource;
  splits: readonly FxSplitItemInput[];
  signingSecret: string;
}

/**
 * Pure deterministic multi-currency FX normalization & split-credit attribution engine.
 * - Rejects duplicate repIds
 * - Validates sum of split credit percentages equals 100 within 0.001 tolerance
 * - Allocates integer base-currency cents using the largest-remainder method for zero rounding discrepancy
 * - Produces SHA-256 attribution digest and HMAC-SHA256 attestation signature
 */
export function computeFxSplitAttribution(
  params: ComputeFxSplitAttributionParams,
): F47AttributionResult {
  const seenRepIds = new Set<string>();
  let totalCreditPct = 0;

  for (const split of params.splits) {
    const normalizedRepId = split.repId.trim();
    if (seenRepIds.has(normalizedRepId)) {
      throw new BadRequestException({
        code: 'DUPLICATE_SPLIT_REP_ID',
        message: `Duplicate repId detected in split attribution: ${normalizedRepId}`,
      });
    }
    seenRepIds.add(normalizedRepId);
    totalCreditPct += split.creditPct;
  }

  const roundedTotalPct = Number(totalCreditPct.toFixed(6));
  if (Math.abs(roundedTotalPct - 100) > SPLIT_TOLERANCE) {
    throw new BadRequestException({
      code: 'INVALID_SPLIT_PERCENTAGE_SUM',
      message: `Split creditPct sum must equal 100 within ${SPLIT_TOLERANCE} tolerance (got ${roundedTotalPct})`,
      totalCreditPct: roundedTotalPct,
    });
  }

  const sourceCurrency = params.sourceCurrency.trim().toUpperCase();
  const baseCurrency = params.baseCurrency.trim().toUpperCase();
  const normalizedBaseCents = Math.round(
    params.amountSource * params.lockedFxRate * 100,
  );
  const normalizedBaseAmount = Number((normalizedBaseCents / 100).toFixed(2));

  // Largest-remainder (Hamilton) integer-cent allocation for zero rounding discrepancy
  const provisional = params.splits.map((split, index) => {
    const exactCents = (normalizedBaseCents * split.creditPct) / 100;
    const floorCents = Math.floor(exactCents);
    return {
      index,
      repId: split.repId.trim(),
      role: split.role,
      creditPct: split.creditPct,
      floorCents,
      remainder: exactCents - floorCents,
    };
  });

  const floorSum = provisional.reduce((acc, item) => acc + item.floorCents, 0);
  let remainingCents = normalizedBaseCents - floorSum;

  const byRemainder = [...provisional].sort((a, b) => {
    if (b.remainder !== a.remainder) {
      return b.remainder - a.remainder;
    }
    return a.index - b.index;
  });

  const bonusByIndex = new Map<number, number>();
  for (let i = 0; i < byRemainder.length && remainingCents > 0; i += 1) {
    bonusByIndex.set(byRemainder[i].index, 1);
    remainingCents -= 1;
  }

  const allocations: F47AllocatedSplit[] = provisional.map((item) => {
    const allocatedBaseCents =
      item.floorCents + (bonusByIndex.get(item.index) ?? 0);
    return {
      repId: item.repId,
      role: item.role,
      creditPct: item.creditPct,
      allocatedBaseCents,
      allocatedBaseAmount: Number((allocatedBaseCents / 100).toFixed(2)),
    };
  });

  const allocatedSumCents = allocations.reduce(
    (acc, item) => acc + item.allocatedBaseCents,
    0,
  );
  const roundingDiscrepancyCents = normalizedBaseCents - allocatedSumCents;

  const digestPayload = {
    dealId: params.dealId,
    sourceCurrency,
    baseCurrency,
    amountSource: params.amountSource,
    lockedFxRate: params.lockedFxRate,
    fxRateDate: params.fxRateDate,
    fxRateSource: params.fxRateSource,
    normalizedBaseCents,
    totalCreditPct: roundedTotalPct,
    allocations,
  };
  const attributionDigest = computeSha256AuditChecksum(digestPayload);
  const attestationSignature = computeHmacSha256(
    params.signingSecret,
    attributionDigest,
  );

  return {
    dealId: params.dealId,
    sourceCurrency,
    baseCurrency,
    amountSource: params.amountSource,
    lockedFxRate: params.lockedFxRate,
    fxRateDate: params.fxRateDate,
    fxRateSource: params.fxRateSource,
    normalizedBaseCents,
    normalizedBaseAmount,
    totalCreditPct: roundedTotalPct,
    roundingDiscrepancyCents,
    allocations,
    attributionDigest,
    attestationSignature,
  };
}

@Injectable()
export class R26F47FxSplitCreditService {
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

  public async createAttribution(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateFxSplitCreditInput,
  ): Promise<F47OperationResponse> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const attribution = computeFxSplitAttribution({
      dealId: input.dealId,
      sourceCurrency: input.sourceCurrency,
      baseCurrency: input.baseCurrency,
      amountSource: input.amountSource,
      lockedFxRate: input.lockedFxRate,
      fxRateDate: input.fxRateDate,
      fxRateSource: input.fxRateSource,
      splits: input.splits,
      signingSecret,
    });

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'ACTIVE';

    const payloadJson: Record<string, unknown> = {
      dealId: attribution.dealId,
      sourceCurrency: attribution.sourceCurrency,
      baseCurrency: attribution.baseCurrency,
      amountSource: attribution.amountSource,
      lockedFxRate: attribution.lockedFxRate,
      fxRateDate: attribution.fxRateDate,
      fxRateSource: attribution.fxRateSource,
      normalizedBaseCents: attribution.normalizedBaseCents,
      normalizedBaseAmount: attribution.normalizedBaseAmount,
      totalCreditPct: attribution.totalCreditPct,
      roundingDiscrepancyCents: attribution.roundingDiscrepancyCents,
      splits: input.splits,
      allocations: attribution.allocations,
      attributionDigest: attribution.attributionDigest,
      attestationSignature: attribution.attestationSignature,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(F47_FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_CACHED_FX_RATE_ATTRIBUTED'
          : 'FX_SPLIT_CREDIT_ATTRIBUTED',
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
      eventType: F47_EVENT_TYPE,
      source: `/${F47_PRIMARY_ROUTE}`,
      subject: `${tenantId}/${record.id}`,
      data: {
        id: record.id,
        dealId: attribution.dealId,
        status: record.status,
        replayed,
        normalizedBaseAmount: attribution.normalizedBaseAmount,
        baseCurrency: attribution.baseCurrency,
        attributionDigest: attribution.attributionDigest,
        auditChecksum: record.auditChecksum,
      },
    });

    const response: F47OperationResponse = {
      feature: F47_FEATURE_CODE,
      record,
      replayed,
      attribution,
      cloudEvent,
      latencyMs,
    };

    if (isDegraded) {
      response.fallback = buildSes2FallbackEnvelope(
        'FX provider degraded; locked close-date rate and deterministic local split attribution applied',
        startMs,
      );
    }

    return response;
  }

  public async listAttributions(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId);
    return this.store.listByTenant(F47_FEATURE_CODE, tenantId, limit);
  }

  public async getAttributionById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId);
    return this.store.findById(F47_FEATURE_CODE, tenantId, id);
  }

  public async updateAttribution(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateFxSplitCreditInput,
  ): Promise<F47OperationResponse> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const existing = await this.store.findById(F47_FEATURE_CODE, tenantId, id);
    const existingPayload = existing?.payloadJson ?? {};
    const splits =
      input.splits ??
      (existingPayload.splits as FxSplitItemInput[] | undefined) ??
      [];
    const lockedFxRate =
      input.lockedFxRate ??
      (typeof existingPayload.lockedFxRate === 'number'
        ? existingPayload.lockedFxRate
        : 1);
    const amountSource =
      typeof existingPayload.amountSource === 'number'
        ? existingPayload.amountSource
        : 0;
    const dealId =
      typeof existingPayload.dealId === 'string'
        ? existingPayload.dealId
        : 'unknown-deal';
    const sourceCurrency =
      typeof existingPayload.sourceCurrency === 'string'
        ? existingPayload.sourceCurrency
        : 'USD';
    const baseCurrency =
      typeof existingPayload.baseCurrency === 'string'
        ? existingPayload.baseCurrency
        : 'USD';
    const fxRateDate =
      typeof existingPayload.fxRateDate === 'string'
        ? existingPayload.fxRateDate
        : '1970-01-01';
    const fxRateSource = (
      typeof existingPayload.fxRateSource === 'string'
        ? existingPayload.fxRateSource
        : 'LOCKED_CLOSE_DATE'
    ) as FxRateSource;

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const attribution = computeFxSplitAttribution({
      dealId,
      sourceCurrency,
      baseCurrency,
      amountSource: amountSource > 0 ? amountSource : 1,
      lockedFxRate,
      fxRateDate,
      fxRateSource,
      splits:
        splits.length > 0
          ? splits
          : [{ repId: 'default', role: 'AE', creditPct: 100 }],
      signingSecret,
    });

    const nextPayload: Record<string, unknown> = {
      ...existingPayload,
      lockedFxRate: attribution.lockedFxRate,
      normalizedBaseCents: attribution.normalizedBaseCents,
      normalizedBaseAmount: attribution.normalizedBaseAmount,
      totalCreditPct: attribution.totalCreditPct,
      roundingDiscrepancyCents: attribution.roundingDiscrepancyCents,
      splits,
      allocations: attribution.allocations,
      attributionDigest: attribution.attributionDigest,
      attestationSignature: attribution.attestationSignature,
    };

    const updated = await this.store.updateOptimistic(F47_FEATURE_CODE, {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status,
      payloadJson: nextPayload,
      stage: 'FX_SPLIT_CREDIT_UPDATED',
      unitsConsumed: 1,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startMs).toFixed(3)),
    );
    const cloudEvent = buildCloudEvent({
      eventType: F47_EVENT_TYPE,
      source: `/${F47_PRIMARY_ROUTE}`,
      subject: `${tenantId}/${updated.id}`,
      data: {
        id: updated.id,
        dealId: attribution.dealId,
        version: updated.version,
        normalizedBaseAmount: attribution.normalizedBaseAmount,
        attributionDigest: attribution.attributionDigest,
        auditChecksum: updated.auditChecksum,
      },
    });

    return {
      feature: F47_FEATURE_CODE,
      record: updated,
      replayed: false,
      attribution,
      cloudEvent,
      latencyMs,
    };
  }

  public async deleteAttribution(
    tenantId: string,
    actorId: string,
    id: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    this.resilience.assertRateLimit(tenantId);
    return this.store.deleteCascading(F47_FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F47_FEATURE_CODE, tenantId, id);
    if (!record) {
      return null;
    }
    const checkpoints = await this.store.listCheckpoints(
      F47_FEATURE_CODE,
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
    return this.store.getUsageSummary(F47_FEATURE_CODE, tenantId);
  }
}
