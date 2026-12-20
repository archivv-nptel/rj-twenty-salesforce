import { createHash } from 'node:crypto';
import {
  BadRequestException,
  HttpException,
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
  F58_EVENT_TYPE,
  type CreateUsageTierEstimatorInput,
  type UpdateUsageTierEstimatorInput,
  type UsageTier,
} from 'src/engine/core-modules/r26-prod/batch12/f58-usage-tier-estimator/f58-usage-tier-estimator.schema';
import { TypeOrmR26Batch12StateRepository } from 'src/engine/core-modules/r26-prod/batch12/repositories/r26-batch12-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F58' as const;

export type HybridConsumptionEstimate = {
  dealId: string;
  r07MeterId: string;
  currency: string;
  seatCount: number;
  seatUnitAnnualCents: number;
  committedMonthlyUnits: number;
  projectedMonthlyUnits: number;
  overageMultiplier: number;
  seatAnnualCents: number;
  committedMonthlyUsageCents: number;
  projectedMonthlyUsageCents: number;
  committedUsageAnnualCents: number;
  overageMonthlyUnits: number;
  projectedOverageAnnualCents: number;
  totalCommittedAcvCents: number;
  totalProjectedAcvCents: number;
  r07MeterSyncRequired: boolean;
  estimateDigestSha256: string;
  attestationHmac: string;
};

function validateAscendingTiers(tiers: readonly UsageTier[]): void {
  let previousUpperBound = 0;
  let seenUnbounded = false;

  for (let i = 0; i < tiers.length; i += 1) {
    const tier = tiers[i];
    if (seenUnbounded) {
      throw new BadRequestException({
        code: 'INVALID_USAGE_TIER_ORDER',
        message: 'No tier may follow an unbounded (null) tier',
      });
    }
    if (tier.upToUnits === null) {
      seenUnbounded = true;
      continue;
    }
    if (tier.upToUnits <= previousUpperBound) {
      throw new BadRequestException({
        code: 'INVALID_USAGE_TIER_ORDER',
        message: `Tier upToUnits (${tier.upToUnits}) must be strictly greater than previous bound (${previousUpperBound})`,
      });
    }
    previousUpperBound = tier.upToUnits;
  }
}

function computeGraduatedMonthlyCents(
  units: number,
  tiers: readonly UsageTier[],
): number {
  let remaining = units;
  let prevBound = 0;
  let total = 0;

  for (const tier of tiers) {
    if (remaining <= 0) {
      break;
    }
    const bandCapacity =
      tier.upToUnits === null ? remaining : tier.upToUnits - prevBound;
    const unitsInBand = Math.min(remaining, bandCapacity);
    total += unitsInBand * tier.unitPriceCents;
    remaining -= unitsInBand;
    if (tier.upToUnits !== null) {
      prevBound = tier.upToUnits;
    }
  }

  if (remaining > 0 && tiers.length > 0) {
    total += remaining * tiers[tiers.length - 1].unitPriceCents;
  }

  return total;
}

export function computeHybridConsumptionEstimate(params: {
  tenantId: string;
  dealId: string;
  r07MeterId: string;
  currency: string;
  seatCount: number;
  seatUnitAnnualCents: number;
  committedMonthlyUnits: number;
  projectedMonthlyUnits: number;
  tiers: readonly UsageTier[];
  overageMultiplier: number;
  signingSecret: string;
}): HybridConsumptionEstimate {
  validateAscendingTiers(params.tiers);

  const seatAnnualCents = params.seatCount * params.seatUnitAnnualCents;
  const committedMonthlyUsageCents = computeGraduatedMonthlyCents(
    params.committedMonthlyUnits,
    params.tiers,
  );
  const projectedMonthlyUsageCents = computeGraduatedMonthlyCents(
    params.projectedMonthlyUnits,
    params.tiers,
  );
  const committedUsageAnnualCents = committedMonthlyUsageCents * 12;
  const overageMonthlyUnits = Math.max(
    0,
    params.projectedMonthlyUnits - params.committedMonthlyUnits,
  );
  const projectedOverageAnnualCents =
    overageMonthlyUnits > 0
      ? Math.round(
          (projectedMonthlyUsageCents - committedMonthlyUsageCents) *
            params.overageMultiplier *
            12,
        )
      : 0;

  const totalCommittedAcvCents = seatAnnualCents + committedUsageAnnualCents;
  const totalProjectedAcvCents =
    totalCommittedAcvCents + projectedOverageAnnualCents;
  const r07MeterSyncRequired = overageMonthlyUnits > 0;

  const canonical = JSON.stringify({
    dealId: params.dealId,
    r07MeterId: params.r07MeterId,
    currency: params.currency,
    seatCount: params.seatCount,
    seatUnitAnnualCents: params.seatUnitAnnualCents,
    committedMonthlyUnits: params.committedMonthlyUnits,
    projectedMonthlyUnits: params.projectedMonthlyUnits,
    overageMultiplier: params.overageMultiplier,
    tiers: params.tiers,
    seatAnnualCents,
    committedUsageAnnualCents,
    overageMonthlyUnits,
    projectedOverageAnnualCents,
    totalCommittedAcvCents,
    totalProjectedAcvCents,
    r07MeterSyncRequired,
  });

  const estimateDigestSha256 = createHash('sha256')
    .update(canonical, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `usage-tier-estimator:${params.tenantId}:${params.dealId}:${estimateDigestSha256}`,
  );

  return {
    dealId: params.dealId,
    r07MeterId: params.r07MeterId,
    currency: params.currency,
    seatCount: params.seatCount,
    seatUnitAnnualCents: params.seatUnitAnnualCents,
    committedMonthlyUnits: params.committedMonthlyUnits,
    projectedMonthlyUnits: params.projectedMonthlyUnits,
    overageMultiplier: params.overageMultiplier,
    seatAnnualCents,
    committedMonthlyUsageCents,
    projectedMonthlyUsageCents,
    committedUsageAnnualCents,
    overageMonthlyUnits,
    projectedOverageAnnualCents,
    totalCommittedAcvCents,
    totalProjectedAcvCents,
    r07MeterSyncRequired,
    estimateDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F58UsageTierEstimatorService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly store: TypeOrmR26Batch12StateRepository,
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

  public async createEstimate(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateUsageTierEstimatorInput,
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
          'Usage tier pricing degraded; serving cached estimate envelope',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F58_EVENT_TYPE,
          source: '/api/v2/r26/f58/usage-tier-estimator',
          subject: idempotencyKey,
          data: {
            tenantId,
            degraded: true,
            dealId: input.dealId,
          },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const estimate = computeHybridConsumptionEstimate({
      tenantId,
      dealId: input.dealId,
      r07MeterId: input.r07MeterId,
      currency: input.currency,
      seatCount: input.seatCount,
      seatUnitAnnualCents: input.seatUnitAnnualCents,
      committedMonthlyUnits: input.committedMonthlyUnits,
      projectedMonthlyUnits: input.projectedMonthlyUnits,
      tiers: input.tiers,
      overageMultiplier: input.overageMultiplier,
      signingSecret: secret,
    });

    const payloadJson = {
      dealId: input.dealId,
      r07MeterId: input.r07MeterId,
      currency: input.currency,
      seatCount: input.seatCount,
      seatUnitAnnualCents: input.seatUnitAnnualCents,
      committedMonthlyUnits: input.committedMonthlyUnits,
      projectedMonthlyUnits: input.projectedMonthlyUnits,
      tiers: input.tiers,
      overageMultiplier: input.overageMultiplier,
      estimate,
    };

    let result: Awaited<ReturnType<typeof this.store.createIdempotent>>;
    try {
      result = await this.store.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: 'ACTIVE',
        payloadJson,
        stage: 'ESTIMATE_COMPUTED',
        unitsConsumed: input.tiers.length,
      });
    } catch (error: unknown) {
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
      estimate,
      event: buildCloudEvent({
        eventType: F58_EVENT_TYPE,
        source: '/api/v2/r26/f58/usage-tier-estimator',
        subject: result.record.id,
        data: {
          tenantId,
          dealId: estimate.dealId,
          r07MeterId: estimate.r07MeterId,
          totalCommittedAcvCents: estimate.totalCommittedAcvCents,
          totalProjectedAcvCents: estimate.totalProjectedAcvCents,
          r07MeterSyncRequired: estimate.r07MeterSyncRequired,
          estimateDigestSha256: estimate.estimateDigestSha256,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listEstimates(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.store.listByTenant(FEATURE_CODE, tenantId, limit);
    return {
      featureCode: FEATURE_CODE,
      items,
      total: items.length,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async getEstimate(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const found = await this.store.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} usage tier estimate ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updateEstimate(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateUsageTierEstimatorInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getEstimate(tenantId, id);
    const current = existing.payloadJson;

    const nextSeatCount =
      input.seatCount ?? (current['seatCount'] as number | undefined) ?? 0;
    const nextProjectedMonthlyUnits =
      input.projectedMonthlyUnits ??
      (current['projectedMonthlyUnits'] as number | undefined) ??
      0;
    const tiers = (current['tiers'] as UsageTier[] | undefined) ?? [];

    const secret = this.envService.getValidatedConfig().signingSecret;
    const estimate = computeHybridConsumptionEstimate({
      tenantId,
      dealId: String(current['dealId'] ?? 'deal-unknown'),
      r07MeterId: String(current['r07MeterId'] ?? 'meter-unknown'),
      currency: String(current['currency'] ?? 'USD'),
      seatCount: nextSeatCount,
      seatUnitAnnualCents:
        (current['seatUnitAnnualCents'] as number | undefined) ?? 0,
      committedMonthlyUnits:
        (current['committedMonthlyUnits'] as number | undefined) ?? 1,
      projectedMonthlyUnits: nextProjectedMonthlyUnits,
      tiers,
      overageMultiplier:
        (current['overageMultiplier'] as number | undefined) ?? 1.25,
      signingSecret: secret,
    });

    const updated = await this.store.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      payloadJson: {
        ...current,
        seatCount: nextSeatCount,
        projectedMonthlyUnits: nextProjectedMonthlyUnits,
        estimate,
      },
      stage: 'ESTIMATE_UPDATED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      estimate,
      event: buildCloudEvent({
        eventType: F58_EVENT_TYPE,
        source: '/api/v2/r26/f58/usage-tier-estimator',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          totalCommittedAcvCents: estimate.totalCommittedAcvCents,
          totalProjectedAcvCents: estimate.totalProjectedAcvCents,
          r07MeterSyncRequired: estimate.r07MeterSyncRequired,
          estimateDigestSha256: estimate.estimateDigestSha256,
        },
      }),
    };
  }

  public async deleteEstimate(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.store.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.store.getUsageSummary(FEATURE_CODE, tenantId);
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
    const existing = await this.getEstimate(tenantId, id);
    const checkpoints = await this.store.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      existing.id,
    );
    const events: Array<{
      id: string;
      event: string;
      data: Record<string, unknown>;
    }> = checkpoints.map((cp) => ({
      id: String(cp.sequenceNo),
      event: 'r26.f58.checkpoint',
      data: {
        id: cp.id,
        stage: cp.stage,
        sequenceNo: cp.sequenceNo,
        digestSha256: cp.digestSha256,
      },
    }));
    return formatSseStream(events);
  }
}
