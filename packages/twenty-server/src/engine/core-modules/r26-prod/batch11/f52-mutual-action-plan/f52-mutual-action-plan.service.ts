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
  F52_EVENT_TYPE,
  type CreateMutualActionPlanInput,
  type MapDependency,
  type MapMilestone,
  type UpdateMutualActionPlanInput,
} from 'src/engine/core-modules/r26-prod/batch11/f52-mutual-action-plan/f52-mutual-action-plan.schema';
import { TypeOrmR26Batch11StateRepository } from 'src/engine/core-modules/r26-prod/batch11/repositories/r26-batch11-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F52' as const;

export type MutualActionPlanManifest = {
  opportunityId: string;
  dealRoomTitle: string;
  targetCloseDate: string;
  topologicalOrder: string[];
  completionPct: number;
  blockedCount: number;
  guestBuyerCount: number;
  guestAclScope: 'READ_ONLY' | 'COMMENT_AND_SIGN';
  magicLinkTokenDigest: string;
  planDigestSha256: string;
  attestationHmac: string;
};

/**
 * Kahn's algorithm cycle check for Mutual Action Plan milestone DAG.
 */
export function validateMilestoneDag(
  milestones: readonly MapMilestone[],
  dependencies: readonly MapDependency[],
): string[] {
  const adjacency = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const milestone of milestones) {
    if (adjacency.has(milestone.milestoneId)) {
      throw new BadRequestException({
        code: 'DUPLICATE_MILESTONE_ID',
        message: `Duplicate milestone ID '${milestone.milestoneId}'`,
      });
    }
    adjacency.set(milestone.milestoneId, []);
    inDegree.set(milestone.milestoneId, 0);
  }

  for (const dep of dependencies) {
    if (dep.prerequisiteMilestoneId === dep.dependentMilestoneId) {
      throw new BadRequestException({
        code: 'MILESTONE_SELF_CYCLE',
        message: `Self-cycle on milestone '${dep.prerequisiteMilestoneId}'`,
      });
    }
    if (
      !adjacency.has(dep.prerequisiteMilestoneId) ||
      !adjacency.has(dep.dependentMilestoneId)
    ) {
      throw new BadRequestException({
        code: 'UNKNOWN_MILESTONE_DEPENDENCY',
        message: 'Dependency references an unknown milestone ID',
      });
    }
    adjacency.get(dep.prerequisiteMilestoneId)!.push(dep.dependentMilestoneId);
    inDegree.set(
      dep.dependentMilestoneId,
      (inDegree.get(dep.dependentMilestoneId) ?? 0) + 1,
    );
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) {
      queue.push(id);
    }
  }
  queue.sort();

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    order.push(current);
    for (const next of adjacency.get(current) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
        queue.sort();
      }
    }
  }

  if (order.length !== milestones.length) {
    throw new BadRequestException({
      code: 'MILESTONE_CYCLE_DETECTED',
      message: 'Circular dependency detected among MAP milestones',
    });
  }

  return order;
}

export function buildMutualActionPlanManifest(params: {
  tenantId: string;
  opportunityId: string;
  dealRoomTitle: string;
  targetCloseDate: string;
  milestones: readonly MapMilestone[];
  dependencies: readonly MapDependency[];
  guestBuyerEmails: readonly string[];
  guestAclScope: 'READ_ONLY' | 'COMMENT_AND_SIGN';
  signingSecret: string;
}): MutualActionPlanManifest {
  const topologicalOrder = validateMilestoneDag(
    params.milestones,
    params.dependencies,
  );

  const completedCount = params.milestones.filter(
    (m) => m.status === 'COMPLETED',
  ).length;
  const blockedCount = params.milestones.filter(
    (m) => m.status === 'BLOCKED',
  ).length;
  const completionPct =
    params.milestones.length > 0
      ? Number(((completedCount / params.milestones.length) * 100).toFixed(2))
      : 0;

  const normalizedGuestEmails = Array.from(
    new Set(params.guestBuyerEmails.map((email) => email.trim().toLowerCase())),
  ).sort();
  const guestBuyerCount = normalizedGuestEmails.length;

  const magicLinkTokenDigest = computeHmacSha256(
    params.signingSecret,
    `map-magic-link:${params.tenantId}:${params.opportunityId}:${params.guestAclScope}:${normalizedGuestEmails.join(',')}`,
  );

  const canonical = JSON.stringify({
    opportunityId: params.opportunityId,
    dealRoomTitle: params.dealRoomTitle,
    targetCloseDate: params.targetCloseDate,
    topologicalOrder,
    completionPct,
    blockedCount,
    guestBuyerCount,
    guestAclScope: params.guestAclScope,
    magicLinkTokenDigest,
  });

  const planDigestSha256 = createHash('sha256')
    .update(canonical, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `mutual-action-plan:${params.tenantId}:${params.opportunityId}:${planDigestSha256}`,
  );

  return {
    opportunityId: params.opportunityId,
    dealRoomTitle: params.dealRoomTitle,
    targetCloseDate: params.targetCloseDate,
    topologicalOrder,
    completionPct,
    blockedCount,
    guestBuyerCount,
    guestAclScope: params.guestAclScope,
    magicLinkTokenDigest,
    planDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F52MutualActionPlanService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch11StateRepository,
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

  public async createPlan(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateMutualActionPlanInput,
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
          'Deal room portal degraded; queuing Mutual Action Plan sync for offline delivery',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F52_EVENT_TYPE,
          source: '/api/v2/r26/f52/mutual-action-plan',
          subject: idempotencyKey,
          data: {
            tenantId,
            degraded: true,
            opportunityId: input.opportunityId,
          },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildMutualActionPlanManifest({
      tenantId,
      opportunityId: input.opportunityId,
      dealRoomTitle: input.dealRoomTitle,
      targetCloseDate: input.targetCloseDate,
      milestones: input.milestones,
      dependencies: input.dependencies,
      guestBuyerEmails: input.guestBuyerEmails,
      guestAclScope: input.guestAclScope,
      signingSecret: secret,
    });

    const payloadJson = {
      opportunityId: input.opportunityId,
      dealRoomTitle: input.dealRoomTitle,
      targetCloseDate: input.targetCloseDate,
      milestones: input.milestones,
      dependencies: input.dependencies,
      guestBuyerEmails: input.guestBuyerEmails,
      guestAclScope: input.guestAclScope,
      manifest,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: 'ACTIVE',
        payloadJson,
        stage: 'MAP_DEAL_ROOM_COMMITTED',
        unitsConsumed: input.milestones.length,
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
        eventType: F52_EVENT_TYPE,
        source: '/api/v2/r26/f52/mutual-action-plan',
        subject: result.record.id,
        data: {
          tenantId,
          opportunityId: manifest.opportunityId,
          completionPct: manifest.completionPct,
          blockedCount: manifest.blockedCount,
          planDigestSha256: manifest.planDigestSha256,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listPlans(tenantId: string, limit = 50) {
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

  public async getPlan(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const found = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} mutual action plan ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updatePlan(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateMutualActionPlanInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getPlan(tenantId, id);
    const current = existing.payloadJson;

    const nextMilestones =
      input.milestones ??
      (current['milestones'] as MapMilestone[] | undefined) ??
      [];
    const nextDependencies =
      input.dependencies ??
      (current['dependencies'] as MapDependency[] | undefined) ??
      [];
    const nextGuestBuyerEmails =
      input.guestBuyerEmails ??
      (current['guestBuyerEmails'] as string[] | undefined) ??
      [];
    const nextGuestAclScope =
      (current['guestAclScope'] as
        | 'READ_ONLY'
        | 'COMMENT_AND_SIGN'
        | undefined) ?? 'COMMENT_AND_SIGN';

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildMutualActionPlanManifest({
      tenantId,
      opportunityId: String(current['opportunityId'] ?? 'opp-unknown'),
      dealRoomTitle: String(current['dealRoomTitle'] ?? 'Deal Room'),
      targetCloseDate: String(current['targetCloseDate'] ?? '2026-12-31'),
      milestones: nextMilestones,
      dependencies: nextDependencies,
      guestBuyerEmails: nextGuestBuyerEmails,
      guestAclScope: nextGuestAclScope,
      signingSecret: secret,
    });

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      payloadJson: {
        ...current,
        milestones: nextMilestones,
        dependencies: nextDependencies,
        guestBuyerEmails: nextGuestBuyerEmails,
        manifest,
      },
      stage: 'MAP_DEAL_ROOM_UPDATED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      manifest,
      event: buildCloudEvent({
        eventType: F52_EVENT_TYPE,
        source: '/api/v2/r26/f52/mutual-action-plan',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          completionPct: manifest.completionPct,
          blockedCount: manifest.blockedCount,
          planDigestSha256: manifest.planDigestSha256,
        },
      }),
    };
  }

  public async deletePlan(tenantId: string, actorId: string, id: string) {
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
    const existing = await this.getPlan(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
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
      event: 'r26.f52.checkpoint',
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
