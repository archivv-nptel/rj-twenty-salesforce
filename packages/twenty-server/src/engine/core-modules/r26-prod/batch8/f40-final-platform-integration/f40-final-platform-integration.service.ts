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
  F40_EVENT_TYPE,
  F40_HOP_OVERHEAD_SLA_MS,
  F40_STANDALONE_FALLBACK_SLA_MS,
  type CreatePlatformBindingInput,
  type UpdatePlatformBindingInput,
  type WorkflowStageEdge,
} from 'src/engine/core-modules/r26-prod/batch8/f40-final-platform-integration/f40-final-platform-integration.schema';
import { TypeOrmR26Batch8StateRepository } from 'src/engine/core-modules/r26-prod/batch8/repositories/r26-batch8-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F40' as const;

export type PlatformIntegrationManifest = {
  platformId: string;
  topologicalOrder: string[];
  participatingRepoCount: number;
  bindingDigestSha256: string;
  attestationHmac: string;
  hopSlaMet: boolean;
  standaloneGuaranteeVerified: boolean;
  fallbackSlaMs: number;
};

/**
 * Kahn's algorithm DAG cycle validation for cross-repo workflow stage routing.
 */
export function validatePlatformWorkflowDag(
  edges: readonly WorkflowStageEdge[],
): string[] {
  const adjacency = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const edge of edges) {
    if (edge.from === edge.to) {
      throw new BadRequestException({
        code: 'WORKFLOW_DAG_SELF_CYCLE',
        message: `Self-loop detected on platform stage '${edge.from}'`,
      });
    }
    if (!adjacency.has(edge.from)) {
      adjacency.set(edge.from, []);
    }
    if (!adjacency.has(edge.to)) {
      adjacency.set(edge.to, []);
    }
    if (!inDegree.has(edge.from)) {
      inDegree.set(edge.from, 0);
    }
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
    adjacency.get(edge.from)!.push(edge.to);
  }

  const queue: string[] = [];
  for (const [node, deg] of inDegree.entries()) {
    if (deg === 0) {
      queue.push(node);
    }
  }
  queue.sort();

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    order.push(current);
    const neighbors = adjacency.get(current) ?? [];
    for (const next of neighbors) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
        queue.sort();
      }
    }
  }

  if (order.length !== inDegree.size) {
    throw new BadRequestException({
      code: 'WORKFLOW_DAG_CYCLE_DETECTED',
      message:
        'Circular dependency detected in cross-repository platform integration graph',
    });
  }

  return order;
}

export function buildPlatformIntegrationManifest(params: {
  tenantId: string;
  platformId: string;
  participatingRepos: readonly string[];
  workflowEdges: readonly WorkflowStageEdge[];
  zedToken: string;
  standaloneGuaranteeVerified: boolean;
  measuredHopOverheadMs: number;
  slaHopOverheadMs: number;
  signingSecret: string;
}): PlatformIntegrationManifest {
  const topologicalOrder = validatePlatformWorkflowDag(params.workflowEdges);
  const zedTokenDigest = createHash('sha256')
    .update(params.zedToken, 'utf8')
    .digest('hex');

  const canonicalPayload = JSON.stringify({
    platformId: params.platformId,
    participatingRepos: [...params.participatingRepos].sort(),
    topologicalOrder,
    zedTokenDigest,
    standaloneGuaranteeVerified: params.standaloneGuaranteeVerified,
  });

  const bindingDigestSha256 = createHash('sha256')
    .update(canonicalPayload, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `platform-binding:${params.tenantId}:${params.platformId}:${bindingDigestSha256}`,
  );

  return {
    platformId: params.platformId,
    topologicalOrder,
    participatingRepoCount: params.participatingRepos.length,
    bindingDigestSha256,
    attestationHmac,
    hopSlaMet: params.measuredHopOverheadMs < params.slaHopOverheadMs,
    standaloneGuaranteeVerified: params.standaloneGuaranteeVerified,
    fallbackSlaMs: F40_STANDALONE_FALLBACK_SLA_MS,
  };
}

@Injectable()
export class R26F40FinalPlatformIntegrationService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch8StateRepository,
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

  public async createPlatformBinding(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreatePlatformBindingInput,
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
          'Peer platform services unavailable; operating in standalone Twenty CRM mode (<500ms fallback)',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F40_EVENT_TYPE,
          source: '/api/v2/r26/f40/final-platform-integration',
          subject: idempotencyKey,
          data: { tenantId, degraded: true, platformId: input.platformId },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildPlatformIntegrationManifest({
      tenantId,
      platformId: input.platformId,
      participatingRepos: input.participatingRepos,
      workflowEdges: input.workflowEdges,
      zedToken: input.zedToken,
      standaloneGuaranteeVerified: input.standaloneGuaranteeVerified,
      measuredHopOverheadMs: input.measuredHopOverheadMs,
      slaHopOverheadMs: input.slaHopOverheadMs,
      signingSecret: secret,
    });

    const zedTokenSha256 = createHash('sha256')
      .update(input.zedToken, 'utf8')
      .digest('hex');

    const payloadJson = {
      platformId: input.platformId,
      bindingStatus: input.bindingStatus,
      zedTokenSha256,
      participatingRepos: input.participatingRepos,
      workflowEdges: input.workflowEdges,
      standaloneGuaranteeVerified: input.standaloneGuaranteeVerified,
      measuredHopOverheadMs: input.measuredHopOverheadMs,
      slaHopOverheadMs: input.slaHopOverheadMs,
      manifest,
      slaMet: manifest.hopSlaMet,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: manifest.hopSlaMet ? 'ACTIVE' : 'DEGRADED',
        payloadJson,
        stage: 'PLATFORM_BOUND',
        unitsConsumed: input.participatingRepos.length,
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
        eventType: F40_EVENT_TYPE,
        source: '/api/v2/r26/f40/final-platform-integration',
        subject: result.record.id,
        data: {
          tenantId,
          platformId: manifest.platformId,
          topologicalOrder: manifest.topologicalOrder,
          bindingDigestSha256: manifest.bindingDigestSha256,
          hopSlaMet: manifest.hopSlaMet,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listBindings(tenantId: string, limit = 50) {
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

  public async getBinding(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const found = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} binding ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updateBinding(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdatePlatformBindingInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getBinding(tenantId, id);
    const currentPayload = existing.payloadJson;

    const nextEdges =
      input.workflowEdges ??
      (currentPayload['workflowEdges'] as WorkflowStageEdge[] | undefined) ??
      [];
    const nextPlatformId = String(
      currentPayload['platformId'] ?? 'P1_MERIDIAN_REVENUE_OS',
    );
    const nextRepos =
      (currentPayload['participatingRepos'] as string[] | undefined) ?? [];
    const nextHopMs =
      input.measuredHopOverheadMs ??
      Number(currentPayload['measuredHopOverheadMs'] ?? 11);
    const slaHopMs = Number(
      currentPayload['slaHopOverheadMs'] ?? F40_HOP_OVERHEAD_SLA_MS,
    );
    const zedTokenInput =
      input.zedToken ?? String(currentPayload['zedTokenSha256'] ?? 'zed-token');

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildPlatformIntegrationManifest({
      tenantId,
      platformId: nextPlatformId,
      participatingRepos: nextRepos,
      workflowEdges: nextEdges,
      zedToken: zedTokenInput,
      standaloneGuaranteeVerified: Boolean(
        currentPayload['standaloneGuaranteeVerified'] ?? true,
      ),
      measuredHopOverheadMs: nextHopMs,
      slaHopOverheadMs: slaHopMs,
      signingSecret: secret,
    });

    const nextPayload: Record<string, unknown> = {
      ...currentPayload,
      bindingStatus:
        input.bindingStatus ??
        String(currentPayload['bindingStatus'] ?? 'ACTIVE'),
      workflowEdges: nextEdges,
      measuredHopOverheadMs: nextHopMs,
      manifest,
      slaMet: manifest.hopSlaMet,
    };

    if (input.zedToken) {
      nextPayload['zedTokenSha256'] = createHash('sha256')
        .update(input.zedToken, 'utf8')
        .digest('hex');
    }

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? (manifest.hopSlaMet ? 'ACTIVE' : 'DEGRADED'),
      payloadJson: nextPayload,
      stage:
        input.bindingStatus === 'STANDALONE_FALLBACK'
          ? 'STANDALONE_FALLBACK_ACTIVE'
          : 'BINDING_UPDATED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      manifest,
      event: buildCloudEvent({
        eventType: F40_EVENT_TYPE,
        source: '/api/v2/r26/f40/final-platform-integration',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          bindingStatus: nextPayload['bindingStatus'],
          topologicalOrder: manifest.topologicalOrder,
          bindingDigestSha256: manifest.bindingDigestSha256,
        },
      }),
    };
  }

  public async deleteBinding(tenantId: string, actorId: string, id: string) {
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
    const existing = await this.getBinding(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      existing.id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: 'r26.f40.checkpoint',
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
