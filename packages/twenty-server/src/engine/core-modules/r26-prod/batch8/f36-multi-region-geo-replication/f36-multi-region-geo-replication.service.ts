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
  F36_EVENT_TYPE,
  F36_GLOBAL_TTFB_SLA_MS,
  type CreateGeoReplicationInput,
  type RegionalShardNode,
  type UpdateGeoReplicationInput,
} from 'src/engine/core-modules/r26-prod/batch8/f36-multi-region-geo-replication/f36-multi-region-geo-replication.schema';
import { TypeOrmR26Batch8StateRepository } from 'src/engine/core-modules/r26-prod/batch8/repositories/r26-batch8-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F36' as const;

export type GeoRoutingManifest = {
  homeRegion: string;
  geoDnsHost: string;
  healthyShardCount: number;
  maxReplicationLagMs: number;
  totalTrafficWeight: number;
  routingDigestSha256: string;
  attestationHmac: string;
  ttfbSlaMet: boolean;
};

export function validateRegionalShards(
  homeRegion: string,
  shards: readonly RegionalShardNode[],
): void {
  const normalizedHome = homeRegion.toLowerCase();
  const seen = new Set<string>();
  let totalWeight = 0;

  for (const shard of shards) {
    const key = shard.region.toLowerCase();
    if (seen.has(key)) {
      throw new BadRequestException({
        code: 'DUPLICATE_SHARD_REGION',
        message: `Duplicate shard region '${shard.region}' in routing table`,
      });
    }
    seen.add(key);
    totalWeight += shard.weight;
  }

  if (!seen.has(normalizedHome)) {
    throw new BadRequestException({
      code: 'HOME_REGION_MISSING_FROM_SHARDS',
      message: `Home region '${homeRegion}' must exist in the shard directory`,
    });
  }

  if (totalWeight <= 0) {
    throw new BadRequestException({
      code: 'INVALID_TRAFFIC_WEIGHT',
      message: 'Aggregate routing weight across regional shards must exceed 0',
    });
  }
}

export function buildGeoRoutingManifest(params: {
  tenantId: string;
  homeRegion: string;
  geoDnsHost: string;
  shards: readonly RegionalShardNode[];
  measuredEdgeTtfbMs: number;
  slaEdgeTtfbMs: number;
  signingSecret: string;
}): GeoRoutingManifest {
  validateRegionalShards(params.homeRegion, params.shards);

  const sortedShards = [...params.shards].sort((a, b) =>
    a.region.localeCompare(b.region),
  );
  const canonicalPayload = JSON.stringify({
    homeRegion: params.homeRegion.toLowerCase(),
    geoDnsHost: params.geoDnsHost.toLowerCase(),
    shards: sortedShards,
  });

  const routingDigestSha256 = createHash('sha256')
    .update(canonicalPayload, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `geo-replication:${params.tenantId}:${params.homeRegion.toLowerCase()}:${routingDigestSha256}`,
  );

  const healthyShardCount = sortedShards.filter((s) => s.healthy).length;
  const maxReplicationLagMs = sortedShards.reduce(
    (max, s) => Math.max(max, s.replicationLagMs),
    0,
  );
  const totalTrafficWeight = sortedShards.reduce((sum, s) => sum + s.weight, 0);

  return {
    homeRegion: params.homeRegion.toLowerCase(),
    geoDnsHost: params.geoDnsHost.toLowerCase(),
    healthyShardCount,
    maxReplicationLagMs,
    totalTrafficWeight,
    routingDigestSha256,
    attestationHmac,
    ttfbSlaMet: params.measuredEdgeTtfbMs < params.slaEdgeTtfbMs,
  };
}

@Injectable()
export class R26F36MultiRegionGeoReplicationService {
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

  public async createGeoTopology(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateGeoReplicationInput,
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
          'Geo-DNS control plane degraded; pinning traffic to tenant home region',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F36_EVENT_TYPE,
          source: '/api/v2/r26/f36/multi-region-geo-replication',
          subject: idempotencyKey,
          data: { tenantId, degraded: true, homeRegion: input.homeRegion },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildGeoRoutingManifest({
      tenantId,
      homeRegion: input.homeRegion,
      geoDnsHost: input.geoDnsHost,
      shards: input.shards,
      measuredEdgeTtfbMs: input.measuredEdgeTtfbMs,
      slaEdgeTtfbMs: input.slaEdgeTtfbMs,
      signingSecret: secret,
    });

    const payloadJson = {
      homeRegion: input.homeRegion.toLowerCase(),
      geoDnsHost: input.geoDnsHost.toLowerCase(),
      replicationMode: input.replicationMode,
      consistencyLevel: input.consistencyLevel,
      shards: input.shards,
      measuredEdgeTtfbMs: input.measuredEdgeTtfbMs,
      slaEdgeTtfbMs: input.slaEdgeTtfbMs,
      manifest,
      slaMet: manifest.ttfbSlaMet,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: manifest.ttfbSlaMet ? 'ACTIVE' : 'DEGRADED',
        payloadJson,
        stage: 'TOPOLOGY_REGISTERED',
        unitsConsumed: input.shards.length,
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
        eventType: F36_EVENT_TYPE,
        source: '/api/v2/r26/f36/multi-region-geo-replication',
        subject: result.record.id,
        data: {
          tenantId,
          homeRegion: manifest.homeRegion,
          healthyShardCount: manifest.healthyShardCount,
          routingDigestSha256: manifest.routingDigestSha256,
          ttfbSlaMet: manifest.ttfbSlaMet,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listTopologies(tenantId: string, limit = 50) {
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

  public async getTopology(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const found = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} topology ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updateTopology(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateGeoReplicationInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getTopology(tenantId, id);
    const currentPayload = existing.payloadJson;
    const nextHomeRegion =
      input.homeRegion?.toLowerCase() ??
      String(currentPayload['homeRegion'] ?? 'us-east-1');
    const nextShards =
      input.shards ??
      (currentPayload['shards'] as RegionalShardNode[] | undefined) ??
      [];
    const nextGeoDnsHost = String(
      currentPayload['geoDnsHost'] ?? 'global.meridian.local',
    );
    const nextTtfbMs =
      input.measuredEdgeTtfbMs ??
      Number(currentPayload['measuredEdgeTtfbMs'] ?? 44);
    const slaTtfbMs = Number(
      currentPayload['slaEdgeTtfbMs'] ?? F36_GLOBAL_TTFB_SLA_MS,
    );

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildGeoRoutingManifest({
      tenantId,
      homeRegion: nextHomeRegion,
      geoDnsHost: nextGeoDnsHost,
      shards: nextShards,
      measuredEdgeTtfbMs: nextTtfbMs,
      slaEdgeTtfbMs: slaTtfbMs,
      signingSecret: secret,
    });

    const nextPayload: Record<string, unknown> = {
      ...currentPayload,
      homeRegion: nextHomeRegion,
      shards: nextShards,
      measuredEdgeTtfbMs: nextTtfbMs,
      failoverActive:
        input.failoverActive ?? Boolean(currentPayload['failoverActive']),
      manifest,
      slaMet: manifest.ttfbSlaMet,
    };

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? (manifest.ttfbSlaMet ? 'ACTIVE' : 'DEGRADED'),
      payloadJson: nextPayload,
      stage: input.failoverActive ? 'FAILOVER_EXECUTED' : 'TOPOLOGY_UPDATED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      manifest,
      event: buildCloudEvent({
        eventType: F36_EVENT_TYPE,
        source: '/api/v2/r26/f36/multi-region-geo-replication',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          homeRegion: nextHomeRegion,
          failoverActive: Boolean(nextPayload['failoverActive']),
          routingDigestSha256: manifest.routingDigestSha256,
        },
      }),
    };
  }

  public async deleteTopology(tenantId: string, actorId: string, id: string) {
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
    const existing = await this.getTopology(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      existing.id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: 'r26.f36.checkpoint',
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
