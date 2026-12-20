import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F61_EVENT_TYPE,
  F61_FEATURE_CODE,
  type AttributionModel,
  type AttributionTouchpoint,
  type CreateMultiTouchAttributionInput,
  type UpdateMultiTouchAttributionInput,
} from 'src/engine/core-modules/r26-prod/batch13/f61-multi-touch-attribution/f61-multi-touch-attribution.schema';
import { TypeOrmR26Batch13StateRepository } from 'src/engine/core-modules/r26-prod/batch13/repositories/r26-batch13-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export type AttributedTouchAllocation = {
  touchId: string;
  source: string;
  channel: string;
  milestone: string;
  creditPct: number;
  attributedRevenueCents: number;
  isDarkSocialSelfReported: boolean;
};

export type MultiTouchAttributionResult = {
  dealId: string;
  accountId: string;
  currency: string;
  revenueCents: number;
  model: AttributionModel;
  touchCount: number;
  darkSocialCount: number;
  dealToTouchLinkedPct: number;
  allocations: AttributedTouchAllocation[];
  channelBreakdownCents: Record<string, number>;
  attributionDigestSha256: string;
  attestationHmac: string;
};

function computeWeights(
  touchpoints: readonly AttributionTouchpoint[],
  model: AttributionModel,
): number[] {
  const n = touchpoints.length;
  if (n === 1) {
    return [1];
  }
  switch (model) {
    case 'FIRST_TOUCH':
      return touchpoints.map((_, idx) => (idx === 0 ? 1 : 0));
    case 'LAST_TOUCH':
      return touchpoints.map((_, idx) => (idx === n - 1 ? 1 : 0));
    case 'LINEAR':
      return touchpoints.map(() => 1 / n);
    case 'U_SHAPED': {
      if (n === 2) {
        return [0.5, 0.5];
      }
      const middleWeight = 0.2 / (n - 2);
      return touchpoints.map((_, idx) =>
        idx === 0 || idx === n - 1 ? 0.4 : middleWeight,
      );
    }
    case 'W_SHAPED': {
      if (n === 2) {
        return [0.5, 0.5];
      }
      const oppIdx = touchpoints.findIndex(
        (t) => t.milestone === 'OPP_CREATION',
      );
      const midAnchor =
        oppIdx > 0 && oppIdx < n - 1 ? oppIdx : Math.floor(n / 2);
      if (n === 3) {
        return touchpoints.map((_, idx) =>
          idx === 0 || idx === midAnchor || idx === n - 1 ? 0.3 : 0.05,
        );
      }
      const remainingCount = n - 3;
      const nurtureWeight = remainingCount > 0 ? 0.1 / remainingCount : 0;
      return touchpoints.map((_, idx) =>
        idx === 0 || idx === midAnchor || idx === n - 1 ? 0.3 : nurtureWeight,
      );
    }
  }
}

export function computeMultiTouchAttribution(
  tenantId: string,
  input: CreateMultiTouchAttributionInput,
  signingSecret: string,
): MultiTouchAttributionResult {
  const seen = new Set<string>();
  for (const touch of input.touchpoints) {
    if (seen.has(touch.touchId)) {
      throw new BadRequestException(
        `Duplicate touchId '${touch.touchId}' in attribution ledger`,
      );
    }
    seen.add(touch.touchId);
  }

  const ordered = [...input.touchpoints].sort((a, b) =>
    a.occurredAtIso.localeCompare(b.occurredAtIso),
  );
  const rawWeights = computeWeights(ordered, input.model);
  const weightSum = rawWeights.reduce((acc, w) => acc + w, 0);
  const normalizedWeights = rawWeights.map((w) => w / (weightSum || 1));

  let allocatedTotal = 0;
  const channelBreakdownCents: Record<string, number> = {};
  const allocations: AttributedTouchAllocation[] = ordered.map((touch, idx) => {
    const isLast = idx === ordered.length - 1;
    const revenueCents = isLast
      ? input.revenueCents - allocatedTotal
      : Math.round(input.revenueCents * normalizedWeights[idx]);
    allocatedTotal += revenueCents;

    const creditPct = Number((normalizedWeights[idx] * 100).toFixed(2));
    channelBreakdownCents[touch.source] =
      (channelBreakdownCents[touch.source] ?? 0) + revenueCents;

    return {
      touchId: touch.touchId,
      source: touch.source,
      channel: touch.channel,
      milestone: touch.milestone,
      creditPct,
      attributedRevenueCents: revenueCents,
      isDarkSocialSelfReported: touch.source === 'SELF_REPORTED_DARK_SOCIAL',
    };
  });

  const darkSocialCount = allocations.filter(
    (a) => a.isDarkSocialSelfReported,
  ).length;
  const dealToTouchLinkedPct = allocations.length > 0 ? 100 : 0;

  const attributionDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        tenantId,
        dealId: input.dealId,
        accountId: input.accountId,
        revenueCents: input.revenueCents,
        model: input.model,
        allocations: allocations.map((a) => ({
          touchId: a.touchId,
          attributedRevenueCents: a.attributedRevenueCents,
        })),
      }),
      'utf8',
    )
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    signingSecret,
    `${F61_FEATURE_CODE}:${tenantId}:${attributionDigestSha256}`,
  );

  return {
    dealId: input.dealId,
    accountId: input.accountId,
    currency: input.currency,
    revenueCents: input.revenueCents,
    model: input.model,
    touchCount: allocations.length,
    darkSocialCount,
    dealToTouchLinkedPct,
    allocations,
    channelBreakdownCents,
    attributionDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F61MultiTouchAttributionService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch13StateRepository)
    private readonly store: TypeOrmR26Batch13StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F61_FEATURE_CODE,
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createAttributionLedger(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateMultiTouchAttributionInput,
  ): Promise<{
    feature: typeof F61_FEATURE_CODE;
    replayed: boolean;
    record: R26StateRow;
    attribution: MultiTouchAttributionResult;
    cloudEvent: ReturnType<typeof buildCloudEvent>;
    measuredLatencyMs: number;
    fallback?: R26Ses2FallbackEnvelope;
  }> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const attribution = computeMultiTouchAttribution(
      tenantId,
      input,
      signingSecret,
    );

    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'COMPLETED';
    const payloadJson: Record<string, unknown> = {
      ...input,
      attribution,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(F61_FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_ATTRIBUTION_LOCAL'
          : `ATTRIBUTED_${input.model}`,
        unitsConsumed: input.touchpoints.length,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const { record, replayed } = idempotentResult;
    const measuredLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const cloudEvent = buildCloudEvent({
      eventType: F61_EVENT_TYPE,
      source: '/api/v2/r26/f61/multi-touch-attribution',
      subject: record.id,
      data: {
        tenantId,
        dealId: attribution.dealId,
        model: attribution.model,
        revenueCents: attribution.revenueCents,
        touchCount: attribution.touchCount,
        attributionDigestSha256: attribution.attributionDigestSha256,
        replayed,
      },
    });

    if (isDegraded) {
      return {
        feature: F61_FEATURE_CODE,
        replayed,
        record,
        attribution,
        cloudEvent,
        measuredLatencyMs,
        fallback: buildSes2FallbackEnvelope(
          'R12/R05/R07 upstream telemetry degraded; attributed from submitted touchpoints',
          startMs,
        ),
      };
    }

    return {
      feature: F61_FEATURE_CODE,
      replayed,
      record,
      attribution,
      cloudEvent,
      measuredLatencyMs,
    };
  }

  public async listAttributionLedgers(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.store.listByTenant(F61_FEATURE_CODE, tenantId);
    return {
      feature: F61_FEATURE_CODE,
      tenantId,
      count: items.length,
      items,
    };
  }

  public async getAttributionLedger(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F61_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Attribution ledger '${id}' not found`);
    }
    return { feature: F61_FEATURE_CODE, record };
  }

  public async streamAttributionLedger(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F61_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Attribution ledger '${id}' not found`);
    }
    const checkpoints = await this.store.listCheckpoints(
      F61_FEATURE_CODE,
      tenantId,
      id,
    );
    const events = checkpoints.map((cp) => ({
      id: cp.id,
      event: cp.stage,
      data: {
        feature: F61_FEATURE_CODE,
        stateId: id,
        digestSha256: cp.digestSha256,
        createdAt: cp.createdAt.toISOString(),
      },
    }));
    return formatSseStream(events);
  }

  public async updateAttributionLedger(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateMultiTouchAttributionInput,
  ) {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.store.findById(F61_FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException(`Attribution ledger '${id}' not found`);
    }

    const prev =
      existing.payloadJson as unknown as CreateMultiTouchAttributionInput;
    const merged: CreateMultiTouchAttributionInput = {
      dealId: prev.dealId,
      accountId: prev.accountId,
      currency: prev.currency,
      model: input.model ?? prev.model,
      revenueCents: input.revenueCents ?? prev.revenueCents,
      touchpoints: input.touchpoints ?? prev.touchpoints,
    };

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const attribution = computeMultiTouchAttribution(
      tenantId,
      merged,
      signingSecret,
    );

    const updated = await this.store.updateOptimistic(F61_FEATURE_CODE, {
      tenantId,
      id,
      expectedVersion: input.expectedVersion,
      status: input.status ?? 'COMPLETED',
      payloadJson: {
        ...merged,
        attribution,
        degradedFallbackUsed: this.resilience.isTenantDegraded(tenantId),
      },
      stage: `REATTRIBUTED_${merged.model}`,
      actorId,
      unitsConsumed: 1,
    });

    return {
      feature: F61_FEATURE_CODE,
      record: updated,
      attribution,
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async deleteAttributionLedger(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.store.deleteCascading(
      F61_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
    return {
      feature: F61_FEATURE_CODE,
      ...result,
    };
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.store.getUsageSummary(
      F61_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F61_FEATURE_CODE,
      tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
  }
}
