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
  F51_EVENT_TYPE,
  type CreateBuyerCommitteeInput,
  type ReportingEdge,
  type StakeholderNode,
  type UpdateBuyerCommitteeInput,
} from 'src/engine/core-modules/r26-prod/batch11/f51-buyer-committee-org-chart/f51-buyer-committee-org-chart.schema';
import { TypeOrmR26Batch11StateRepository } from 'src/engine/core-modules/r26-prod/batch11/repositories/r26-batch11-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F51' as const;

export type BuyerCommitteeManifest = {
  accountId: string;
  opportunityId: string;
  hierarchyOrder: string[];
  activeThreadCount: number;
  isMultiThreaded: boolean;
  championRiskLevel: 'LOW' | 'MEDIUM' | 'CRITICAL';
  atRiskStakeholderIds: string[];
  staleOrBouncedIds: string[];
  graphDigestSha256: string;
  attestationHmac: string;
};

export function validateOrgHierarchyDag(
  stakeholders: readonly StakeholderNode[],
  edges: readonly ReportingEdge[],
): string[] {
  const adjacency = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const node of stakeholders) {
    if (adjacency.has(node.stakeholderId)) {
      throw new BadRequestException({
        code: 'DUPLICATE_STAKEHOLDER',
        message: `Duplicate stakeholder '${node.stakeholderId}'`,
      });
    }
    adjacency.set(node.stakeholderId, []);
    inDegree.set(node.stakeholderId, 0);
  }

  for (const edge of edges) {
    if (edge.managerStakeholderId === edge.directReportStakeholderId) {
      throw new BadRequestException({
        code: 'ORG_GRAPH_SELF_CYCLE',
        message: `Self-reporting cycle on stakeholder '${edge.managerStakeholderId}'`,
      });
    }
    if (
      !adjacency.has(edge.managerStakeholderId) ||
      !adjacency.has(edge.directReportStakeholderId)
    ) {
      throw new BadRequestException({
        code: 'UNKNOWN_STAKEHOLDER_EDGE',
        message: 'Reporting edge references unknown stakeholder',
      });
    }
    adjacency
      .get(edge.managerStakeholderId)!
      .push(edge.directReportStakeholderId);
    inDegree.set(
      edge.directReportStakeholderId,
      (inDegree.get(edge.directReportStakeholderId) ?? 0) + 1,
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

  if (order.length !== stakeholders.length) {
    throw new BadRequestException({
      code: 'ORG_GRAPH_CYCLE_DETECTED',
      message: 'Circular reporting hierarchy detected in buyer committee graph',
    });
  }

  return order;
}

export function buildBuyerCommitteeManifest(params: {
  tenantId: string;
  accountId: string;
  opportunityId: string;
  stakeholders: readonly StakeholderNode[];
  reportingEdges: readonly ReportingEdge[];
  signingSecret: string;
}): BuyerCommitteeManifest {
  const hierarchyOrder = validateOrgHierarchyDag(
    params.stakeholders,
    params.reportingEdges,
  );

  const activeThreads = params.stakeholders.filter(
    (s) => !s.emailBounced && s.engagementScore >= 40,
  );
  const champions = params.stakeholders.filter(
    (s) => s.buyingRole === 'CHAMPION',
  );
  const staleOrBouncedIds = params.stakeholders
    .filter((s) => s.emailBounced || s.titleStaleDays >= 180)
    .map((s) => s.stakeholderId);

  const atRiskStakeholderIds = params.stakeholders
    .filter(
      (s) =>
        s.buyingRole === 'CHAMPION' &&
        (s.emailBounced || s.titleStaleDays >= 180 || s.engagementScore < 40),
    )
    .map((s) => s.stakeholderId);

  const isMultiThreaded = activeThreads.length >= 3;
  const championRiskLevel: 'LOW' | 'MEDIUM' | 'CRITICAL' =
    champions.length === 0 || atRiskStakeholderIds.length === champions.length
      ? 'CRITICAL'
      : !isMultiThreaded || atRiskStakeholderIds.length > 0
        ? 'MEDIUM'
        : 'LOW';

  const canonical = JSON.stringify({
    accountId: params.accountId,
    opportunityId: params.opportunityId,
    hierarchyOrder,
    activeThreadCount: activeThreads.length,
    championRiskLevel,
    staleOrBouncedIds,
  });

  const graphDigestSha256 = createHash('sha256')
    .update(canonical, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `buyer-committee:${params.tenantId}:${params.opportunityId}:${graphDigestSha256}`,
  );

  return {
    accountId: params.accountId,
    opportunityId: params.opportunityId,
    hierarchyOrder,
    activeThreadCount: activeThreads.length,
    isMultiThreaded,
    championRiskLevel,
    atRiskStakeholderIds,
    staleOrBouncedIds,
    graphDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F51BuyerCommitteeOrgChartService {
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

  public async createOrgGraph(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateBuyerCommitteeInput,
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
          'Buyer committee enrichment degraded; serving cached contact roster',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F51_EVENT_TYPE,
          source: '/api/v2/r26/f51/buyer-committee-org-chart',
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
    const manifest = buildBuyerCommitteeManifest({
      tenantId,
      accountId: input.accountId,
      opportunityId: input.opportunityId,
      stakeholders: input.stakeholders,
      reportingEdges: input.reportingEdges,
      signingSecret: secret,
    });

    const payloadJson = {
      accountId: input.accountId,
      opportunityId: input.opportunityId,
      stakeholders: input.stakeholders,
      reportingEdges: input.reportingEdges,
      manifest,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status:
          manifest.championRiskLevel === 'CRITICAL' ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        stage: 'BUYER_COMMITTEE_ANALYZED',
        unitsConsumed: input.stakeholders.length,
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
        eventType: F51_EVENT_TYPE,
        source: '/api/v2/r26/f51/buyer-committee-org-chart',
        subject: result.record.id,
        data: {
          tenantId,
          opportunityId: manifest.opportunityId,
          championRiskLevel: manifest.championRiskLevel,
          isMultiThreaded: manifest.isMultiThreaded,
          graphDigestSha256: manifest.graphDigestSha256,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listOrgGraphs(tenantId: string, limit = 50) {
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

  public async getOrgGraph(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const found = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} buyer committee graph ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updateOrgGraph(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateBuyerCommitteeInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getOrgGraph(tenantId, id);
    const current = existing.payloadJson;

    const nextStakeholders =
      input.stakeholders ??
      (current['stakeholders'] as StakeholderNode[] | undefined) ??
      [];
    const nextEdges =
      input.reportingEdges ??
      (current['reportingEdges'] as ReportingEdge[] | undefined) ??
      [];

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildBuyerCommitteeManifest({
      tenantId,
      accountId: String(current['accountId'] ?? 'acct-unknown'),
      opportunityId: String(current['opportunityId'] ?? 'opp-unknown'),
      stakeholders: nextStakeholders,
      reportingEdges: nextEdges,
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
        stakeholders: nextStakeholders,
        reportingEdges: nextEdges,
        manifest,
      },
      stage: 'BUYER_COMMITTEE_UPDATED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      manifest,
      event: buildCloudEvent({
        eventType: F51_EVENT_TYPE,
        source: '/api/v2/r26/f51/buyer-committee-org-chart',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          championRiskLevel: manifest.championRiskLevel,
          graphDigestSha256: manifest.graphDigestSha256,
        },
      }),
    };
  }

  public async deleteOrgGraph(tenantId: string, actorId: string, id: string) {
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
    const existing = await this.getOrgGraph(tenantId, id);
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
      event: 'r26.f51.checkpoint',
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
