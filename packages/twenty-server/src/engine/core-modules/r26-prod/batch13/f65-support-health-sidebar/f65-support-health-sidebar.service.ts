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
  F65_EVENT_TYPE,
  F65_FEATURE_CODE,
  type CreateSupportHealthSidebarInput,
  type UpdateSupportHealthSidebarInput,
} from 'src/engine/core-modules/r26-prod/batch13/f65-support-health-sidebar/f65-support-health-sidebar.schema';
import { TypeOrmR26Batch13StateRepository } from 'src/engine/core-modules/r26-prod/batch13/repositories/r26-batch13-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export type SupportHealthAssessment = {
  accountId: string;
  r21OrgId: string;
  readOnlyView: true;
  openP0Count: number;
  openP1Count: number;
  slaBreachedCount: number;
  healthScore: number;
  churnRiskTier: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  upsellBlocked: boolean;
  cachedBadgeUsed: boolean;
  healthDigestSha256: string;
  attestationHmac: string;
};

export function evaluateSupportHealth(
  tenantId: string,
  input: CreateSupportHealthSidebarInput,
  signingSecret: string,
  cachedBadgeUsed = false,
): SupportHealthAssessment {
  const seen = new Set<string>();
  for (const t of input.tickets) {
    if (seen.has(t.ticketId)) {
      throw new BadRequestException(
        `Duplicate ticketId '${t.ticketId}' in support health snapshot`,
      );
    }
    seen.add(t.ticketId);
  }

  const activeTickets = input.tickets.filter((t) => t.status !== 'RESOLVED');
  const openP0Count = activeTickets.filter((t) => t.severity === 'P0').length;
  const openP1Count = activeTickets.filter((t) => t.severity === 'P1').length;
  const slaBreachedCount = activeTickets.filter((t) => t.slaBreached).length;

  const csatPenalty = Math.max(0, (5 - input.csatScore) * 8);
  const ticketPenalty =
    openP0Count * 22 + openP1Count * 10 + slaBreachedCount * 8;
  const healthScore = Math.max(
    0,
    Math.min(100, Math.round(100 - ticketPenalty - csatPenalty)),
  );

  const churnRiskTier: SupportHealthAssessment['churnRiskTier'] =
    openP0Count >= 2 || healthScore < 35
      ? 'CRITICAL'
      : openP0Count >= 1 || healthScore < 55
        ? 'HIGH'
        : healthScore < 75
          ? 'MEDIUM'
          : 'LOW';

  const upsellBlocked =
    churnRiskTier === 'CRITICAL' || churnRiskTier === 'HIGH';

  const healthDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        tenantId,
        accountId: input.accountId,
        r21OrgId: input.r21OrgId,
        openP0Count,
        openP1Count,
        slaBreachedCount,
        healthScore,
        churnRiskTier,
        cachedBadgeUsed,
      }),
      'utf8',
    )
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    signingSecret,
    `${F65_FEATURE_CODE}:${tenantId}:${healthDigestSha256}`,
  );

  return {
    accountId: input.accountId,
    r21OrgId: input.r21OrgId,
    readOnlyView: true,
    openP0Count,
    openP1Count,
    slaBreachedCount,
    healthScore,
    churnRiskTier,
    upsellBlocked,
    cachedBadgeUsed,
    healthDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F65SupportHealthSidebarService {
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
      feature: F65_FEATURE_CODE,
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createSupportHealthSnapshot(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateSupportHealthSidebarInput,
  ): Promise<{
    feature: typeof F65_FEATURE_CODE;
    replayed: boolean;
    record: R26StateRow;
    assessment: SupportHealthAssessment;
    slaWithin150ms: boolean;
    cloudEvent: ReturnType<typeof buildCloudEvent>;
    measuredLatencyMs: number;
    fallback?: R26Ses2FallbackEnvelope;
  }> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const assessment = evaluateSupportHealth(
      tenantId,
      input,
      signingSecret,
      isDegraded,
    );

    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'COMPLETED';
    const payloadJson: Record<string, unknown> = {
      ...input,
      assessment,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(F65_FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_CACHED_HEALTH_BADGE'
          : `HEALTH_${assessment.churnRiskTier}`,
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const { record, replayed } = idempotentResult;
    const measuredLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const slaWithin150ms = measuredLatencyMs <= input.slaBudgetMs;

    const cloudEvent = buildCloudEvent({
      eventType: F65_EVENT_TYPE,
      source: '/api/v2/r26/f65/support-health-sidebar',
      subject: record.id,
      data: {
        tenantId,
        accountId: assessment.accountId,
        healthScore: assessment.healthScore,
        churnRiskTier: assessment.churnRiskTier,
        upsellBlocked: assessment.upsellBlocked,
        healthDigestSha256: assessment.healthDigestSha256,
        replayed,
      },
    });

    if (isDegraded) {
      return {
        feature: F65_FEATURE_CODE,
        replayed,
        record,
        assessment,
        slaWithin150ms,
        cloudEvent,
        measuredLatencyMs,
        fallback: buildSes2FallbackEnvelope(
          'R21 support feed unavailable; serving cached health badge',
          startMs,
        ),
      };
    }

    return {
      feature: F65_FEATURE_CODE,
      replayed,
      record,
      assessment,
      slaWithin150ms,
      cloudEvent,
      measuredLatencyMs,
    };
  }

  public async listSupportHealthSnapshots(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.store.listByTenant(F65_FEATURE_CODE, tenantId);
    return {
      feature: F65_FEATURE_CODE,
      tenantId,
      count: items.length,
      items,
    };
  }

  public async getSupportHealthSnapshot(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F65_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Support health snapshot '${id}' not found`);
    }
    return { feature: F65_FEATURE_CODE, record };
  }

  public async streamSupportHealthSnapshot(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F65_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Support health snapshot '${id}' not found`);
    }
    const checkpoints = await this.store.listCheckpoints(
      F65_FEATURE_CODE,
      tenantId,
      id,
    );
    const events = checkpoints.map((cp) => ({
      id: cp.id,
      event: cp.stage,
      data: {
        feature: F65_FEATURE_CODE,
        stateId: id,
        digestSha256: cp.digestSha256,
        createdAt: cp.createdAt.toISOString(),
      },
    }));
    return formatSseStream(events);
  }

  public async updateSupportHealthSnapshot(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateSupportHealthSidebarInput,
  ) {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.store.findById(F65_FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException(`Support health snapshot '${id}' not found`);
    }

    const prev =
      existing.payloadJson as unknown as CreateSupportHealthSidebarInput;
    const merged: CreateSupportHealthSidebarInput = {
      accountId: prev.accountId,
      r21OrgId: prev.r21OrgId,
      renewalDateIso: prev.renewalDateIso,
      arrCents: prev.arrCents,
      slaBudgetMs: prev.slaBudgetMs,
      csatScore: input.csatScore ?? prev.csatScore,
      tickets: input.tickets ?? prev.tickets,
    };

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const assessment = evaluateSupportHealth(
      tenantId,
      merged,
      signingSecret,
      this.resilience.isTenantDegraded(tenantId),
    );

    const updated = await this.store.updateOptimistic(F65_FEATURE_CODE, {
      tenantId,
      id,
      expectedVersion: input.expectedVersion,
      status: input.status ?? 'COMPLETED',
      payloadJson: {
        ...merged,
        assessment,
        degradedFallbackUsed: this.resilience.isTenantDegraded(tenantId),
      },
      stage: `REFRESHED_${assessment.churnRiskTier}`,
      actorId,
      unitsConsumed: 1,
    });

    return {
      feature: F65_FEATURE_CODE,
      record: updated,
      assessment,
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async deleteSupportHealthSnapshot(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.store.deleteCascading(
      F65_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
    return {
      feature: F65_FEATURE_CODE,
      ...result,
    };
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.store.getUsageSummary(
      F65_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F65_FEATURE_CODE,
      tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
  }
}
