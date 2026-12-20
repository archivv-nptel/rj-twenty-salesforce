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
  F60_EVENT_TYPE,
  F60_FEATURE_CODE,
  type CreateSpeedToLeadRouterInput,
  type RepPoolCandidate,
  type UpdateSpeedToLeadRouterInput,
} from 'src/engine/core-modules/r26-prod/batch12/f60-speed-to-lead-router/f60-speed-to-lead-router.schema';
import { TypeOrmR26Batch12StateRepository } from 'src/engine/core-modules/r26-prod/batch12/repositories/r26-batch12-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export type SpeedToLeadAssignment = {
  leadId: string;
  companyDomain: string;
  assignedRepId: string;
  routingStrategy:
    | 'ACCOUNT_OWNER_MATCH'
    | 'WEIGHTED_ROUND_ROBIN'
    | 'PG_FALLBACK_ROUND_ROBIN';
  icpTier: 'A_PRIORITY' | 'B_STANDARD' | 'C_NURTURE';
  cacheInvalidationTriggered: boolean;
  eligibleRepCount: number;
  routingAuditDigestSha256: string;
  attestationHmac: string;
};

export function resolveSpeedToLeadOwner(
  tenantId: string,
  input: CreateSpeedToLeadRouterInput,
  signingSecret: string,
): SpeedToLeadAssignment {
  const seenReps = new Set<string>();
  for (const rep of input.repPool) {
    if (seenReps.has(rep.repId)) {
      throw new BadRequestException(`Duplicate repId '${rep.repId}' in pool`);
    }
    seenReps.add(rep.repId);
  }

  const icpTier: SpeedToLeadAssignment['icpTier'] =
    input.icpFitScore >= 80
      ? 'A_PRIORITY'
      : input.icpFitScore >= 50
        ? 'B_STANDARD'
        : 'C_NURTURE';

  const regionalAvailable = input.repPool.filter(
    (r) =>
      r.available &&
      r.activeLeadCount < r.maxDailyCap &&
      r.region.toLowerCase() === input.region.toLowerCase(),
  );
  const anyAvailable = input.repPool.filter(
    (r) => r.available && r.activeLeadCount < r.maxDailyCap,
  );
  const candidates =
    regionalAvailable.length > 0 ? regionalAvailable : anyAvailable;

  let assignedRepId: string;
  let routingStrategy: SpeedToLeadAssignment['routingStrategy'];

  if (input.matchedAccountOwnerId && input.cacheFresh) {
    assignedRepId = input.matchedAccountOwnerId;
    routingStrategy = 'ACCOUNT_OWNER_MATCH';
  } else {
    if (candidates.length === 0) {
      throw new BadRequestException(
        'No available sales reps below daily capacity in repPool',
      );
    }
    const sorted = [...candidates].sort((a, b) => {
      const loadA = a.activeLeadCount / a.weight;
      const loadB = b.activeLeadCount / b.weight;
      if (loadA !== loadB) {
        return loadA - loadB;
      }
      return a.repId.localeCompare(b.repId);
    });
    assignedRepId = sorted[0].repId;
    routingStrategy = input.cacheFresh
      ? 'WEIGHTED_ROUND_ROBIN'
      : 'PG_FALLBACK_ROUND_ROBIN';
  }

  const routingAuditDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        tenantId,
        leadId: input.leadId,
        companyDomain: input.companyDomain.toLowerCase(),
        assignedRepId,
        routingStrategy,
        icpTier,
      }),
      'utf8',
    )
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    signingSecret,
    `${F60_FEATURE_CODE}:${tenantId}:${routingAuditDigestSha256}`,
  );

  return {
    leadId: input.leadId,
    companyDomain: input.companyDomain.toLowerCase(),
    assignedRepId,
    routingStrategy,
    icpTier,
    cacheInvalidationTriggered: !input.cacheFresh,
    eligibleRepCount: candidates.length,
    routingAuditDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F60SpeedToLeadRouterService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch12StateRepository)
    private readonly store: TypeOrmR26Batch12StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F60_FEATURE_CODE,
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async routeLead(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateSpeedToLeadRouterInput,
  ): Promise<{
    feature: typeof F60_FEATURE_CODE;
    replayed: boolean;
    record: R26StateRow;
    assignment: SpeedToLeadAssignment;
    slaWithin120ms: boolean;
    cloudEvent: ReturnType<typeof buildCloudEvent>;
    measuredLatencyMs: number;
    fallback?: R26Ses2FallbackEnvelope;
  }> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const assignment = resolveSpeedToLeadOwner(
      tenantId,
      isDegraded ? { ...input, cacheFresh: false } : input,
      signingSecret,
    );

    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'COMPLETED';
    const payloadJson: Record<string, unknown> = {
      ...input,
      assignment,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(F60_FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_PG_FALLBACK_ROUTE'
          : `ROUTED_${assignment.routingStrategy}`,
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
    const slaWithin120ms = measuredLatencyMs <= input.slaBudgetMs;

    const cloudEvent = buildCloudEvent({
      eventType: F60_EVENT_TYPE,
      source: '/api/v2/r26/f60/speed-to-lead-router',
      subject: record.id,
      data: {
        tenantId,
        leadId: assignment.leadId,
        assignedRepId: assignment.assignedRepId,
        routingStrategy: assignment.routingStrategy,
        icpTier: assignment.icpTier,
        routingAuditDigestSha256: assignment.routingAuditDigestSha256,
        replayed,
      },
    });

    if (isDegraded) {
      return {
        feature: F60_FEATURE_CODE,
        replayed,
        record,
        assignment,
        slaWithin120ms,
        cloudEvent,
        measuredLatencyMs,
        fallback: buildSes2FallbackEnvelope(
          'Redis owner cache degraded; routed deterministically via PG fallback',
          startMs,
        ),
      };
    }

    return {
      feature: F60_FEATURE_CODE,
      replayed,
      record,
      assignment,
      slaWithin120ms,
      cloudEvent,
      measuredLatencyMs,
    };
  }

  public async listRoutes(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.store.listByTenant(F60_FEATURE_CODE, tenantId);
    return {
      feature: F60_FEATURE_CODE,
      tenantId,
      count: items.length,
      items,
    };
  }

  public async getRoute(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F60_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Speed-to-lead route '${id}' not found`);
    }
    return { feature: F60_FEATURE_CODE, record };
  }

  public async streamRoute(tenantId: string, id: string): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F60_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Speed-to-lead route '${id}' not found`);
    }
    const checkpoints = await this.store.listCheckpoints(
      F60_FEATURE_CODE,
      tenantId,
      id,
    );
    const events: Array<{
      id: string;
      event: string;
      data: Record<string, unknown>;
    }> = checkpoints.map((cp) => ({
      id: cp.id,
      event: cp.stage,
      data: {
        feature: F60_FEATURE_CODE,
        stateId: id,
        digestSha256: cp.digestSha256,
        createdAt: cp.createdAt.toISOString(),
      },
    }));
    return formatSseStream(events);
  }

  public async updateRoute(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateSpeedToLeadRouterInput,
  ) {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.store.findById(F60_FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException(`Speed-to-lead route '${id}' not found`);
    }

    const prev =
      existing.payloadJson as unknown as CreateSpeedToLeadRouterInput;
    const merged: CreateSpeedToLeadRouterInput = {
      leadId: prev.leadId,
      leadEmail: prev.leadEmail,
      companyDomain: prev.companyDomain,
      region: prev.region,
      icpFitScore: input.icpFitScore ?? prev.icpFitScore,
      matchedAccountOwnerId:
        input.matchedAccountOwnerId ?? prev.matchedAccountOwnerId,
      cacheFresh: prev.cacheFresh,
      repPool: (input.repPool ?? prev.repPool) as RepPoolCandidate[],
      slaBudgetMs: prev.slaBudgetMs,
    };

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const assignment = resolveSpeedToLeadOwner(tenantId, merged, signingSecret);

    const updated = await this.store.updateOptimistic(F60_FEATURE_CODE, {
      tenantId,
      id,
      expectedVersion: input.expectedVersion,
      status: input.status ?? 'COMPLETED',
      payloadJson: {
        ...merged,
        assignment,
        degradedFallbackUsed: this.resilience.isTenantDegraded(tenantId),
      },
      stage: `REASSIGNED_${assignment.routingStrategy}`,
      actorId,
      unitsConsumed: 1,
    });

    return {
      feature: F60_FEATURE_CODE,
      record: updated,
      assignment,
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async deleteRoute(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.store.deleteCascading(
      F60_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
    return {
      feature: F60_FEATURE_CODE,
      ...result,
    };
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.store.getUsageSummary(
      F60_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F60_FEATURE_CODE,
      tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
  }
}
