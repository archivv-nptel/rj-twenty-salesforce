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
  F53_EVENT_TYPE,
  type CompetitiveWinLossRecord,
  type CreateCompetitiveWinLossInput,
  type ObjectionCategory,
  type UpdateCompetitiveWinLossInput,
} from 'src/engine/core-modules/r26-prod/batch11/f53-competitive-win-loss/f53-competitive-win-loss.schema';
import { TypeOrmR26Batch11StateRepository } from 'src/engine/core-modules/r26-prod/batch11/repositories/r26-batch11-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F53' as const;

const OBJECTION_CATEGORIES: readonly ObjectionCategory[] = [
  'PRICING',
  'SECURITY',
  'MIGRATION',
  'FEATURE_GAP',
  'INCUMBENT_LOCKIN',
];

export type CompetitorStat = {
  competitorName: string;
  totalDeals: number;
  wonDeals: number;
  lostDeals: number;
  winRatePct: number;
  totalArrUsd: number;
};

export type ObjectionClusters = Record<ObjectionCategory, number>;

export type CompetitiveWinLossManifest = {
  fiscalQuarter: string;
  totalDeals: number;
  taggedCoveragePct: number;
  competitorStats: CompetitorStat[];
  objectionClusters: ObjectionClusters;
  topObjectionCategory: ObjectionCategory | null;
  battlecardDigestSha256: string;
  attestationHmac: string;
};

/**
 * Pure deterministic builder for competitive win/loss & objection intelligence manifests.
 */
export function buildCompetitiveWinLossManifest(params: {
  tenantId: string;
  fiscalQuarter: string;
  records: readonly CompetitiveWinLossRecord[];
  signingSecret: string;
}): CompetitiveWinLossManifest {
  const seenOpportunities = new Set<string>();
  const competitorMap = new Map<
    string,
    {
      totalDeals: number;
      wonDeals: number;
      lostDeals: number;
      totalArrUsd: number;
    }
  >();
  const objectionClusters: ObjectionClusters = {
    PRICING: 0,
    SECURITY: 0,
    MIGRATION: 0,
    FEATURE_GAP: 0,
    INCUMBENT_LOCKIN: 0,
  };

  let taggedCount = 0;

  for (const record of params.records) {
    if (seenOpportunities.has(record.opportunityId)) {
      throw new BadRequestException({
        code: 'DUPLICATE_OPPORTUNITY_ID',
        message: `Duplicate opportunityId '${record.opportunityId}' in competitive win/loss batch`,
      });
    }
    seenOpportunities.add(record.opportunityId);

    if (
      record.competitorName.trim().length > 0 &&
      record.r10TranscriptRef.trim().length >= 2
    ) {
      taggedCount += 1;
    }

    const compKey = record.competitorName.trim();
    const existing = competitorMap.get(compKey) ?? {
      totalDeals: 0,
      wonDeals: 0,
      lostDeals: 0,
      totalArrUsd: 0,
    };
    existing.totalDeals += 1;
    if (record.outcome === 'WON') {
      existing.wonDeals += 1;
    } else {
      existing.lostDeals += 1;
    }
    existing.totalArrUsd = Number(
      (existing.totalArrUsd + record.dealArrUsd).toFixed(2),
    );
    competitorMap.set(compKey, existing);

    objectionClusters[record.objectionCategory] += 1;
  }

  const totalDeals = params.records.length;
  const taggedCoveragePct =
    totalDeals > 0 ? Number(((taggedCount / totalDeals) * 100).toFixed(2)) : 0;

  const competitorStats: CompetitorStat[] = Array.from(competitorMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([competitorName, stats]) => ({
      competitorName,
      totalDeals: stats.totalDeals,
      wonDeals: stats.wonDeals,
      lostDeals: stats.lostDeals,
      winRatePct:
        stats.totalDeals > 0
          ? Number(((stats.wonDeals / stats.totalDeals) * 100).toFixed(2))
          : 0,
      totalArrUsd: stats.totalArrUsd,
    }));

  let topObjectionCategory: ObjectionCategory | null = null;
  let maxCount = 0;
  for (const category of OBJECTION_CATEGORIES) {
    if (objectionClusters[category] > maxCount) {
      maxCount = objectionClusters[category];
      topObjectionCategory = category;
    }
  }

  const canonical = JSON.stringify({
    fiscalQuarter: params.fiscalQuarter,
    totalDeals,
    taggedCoveragePct,
    competitorStats,
    objectionClusters,
    topObjectionCategory,
  });

  const battlecardDigestSha256 = createHash('sha256')
    .update(canonical, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `competitive-win-loss:${params.tenantId}:${params.fiscalQuarter}:${battlecardDigestSha256}`,
  );

  return {
    fiscalQuarter: params.fiscalQuarter,
    totalDeals,
    taggedCoveragePct,
    competitorStats,
    objectionClusters,
    topObjectionCategory,
    battlecardDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F53CompetitiveWinLossService {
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

  public async createAnalysis(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateCompetitiveWinLossInput,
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
          'Competitive win/loss miner degraded; returning cached battlecard summary envelope',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F53_EVENT_TYPE,
          source: '/api/v2/r26/f53/competitive-win-loss',
          subject: idempotencyKey,
          data: {
            tenantId,
            degraded: true,
            fiscalQuarter: input.fiscalQuarter,
          },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildCompetitiveWinLossManifest({
      tenantId,
      fiscalQuarter: input.fiscalQuarter,
      records: input.records,
      signingSecret: secret,
    });

    const payloadJson = {
      fiscalQuarter: manifest.fiscalQuarter,
      records: input.records,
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
        stage: 'WIN_LOSS_ANALYSIS_COMMITTED',
        unitsConsumed: input.records.length,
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
        eventType: F53_EVENT_TYPE,
        source: '/api/v2/r26/f53/competitive-win-loss',
        subject: result.record.id,
        data: {
          tenantId,
          fiscalQuarter: manifest.fiscalQuarter,
          totalDeals: manifest.totalDeals,
          topObjectionCategory: manifest.topObjectionCategory,
          battlecardDigestSha256: manifest.battlecardDigestSha256,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listAnalyses(tenantId: string, limit = 50) {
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

  public async getAnalysis(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const found = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} competitive win/loss analysis ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updateAnalysis(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateCompetitiveWinLossInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getAnalysis(tenantId, id);
    const current = existing.payloadJson;

    const nextRecords =
      input.records ??
      (current['records'] as CompetitiveWinLossRecord[] | undefined) ??
      [];

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildCompetitiveWinLossManifest({
      tenantId,
      fiscalQuarter: String(current['fiscalQuarter'] ?? 'FY27-Q2'),
      records: nextRecords,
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
        records: nextRecords,
        manifest,
      },
      stage: 'WIN_LOSS_ANALYSIS_UPDATED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      manifest,
      event: buildCloudEvent({
        eventType: F53_EVENT_TYPE,
        source: '/api/v2/r26/f53/competitive-win-loss',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          totalDeals: manifest.totalDeals,
          topObjectionCategory: manifest.topObjectionCategory,
          battlecardDigestSha256: manifest.battlecardDigestSha256,
        },
      }),
    };
  }

  public async deleteAnalysis(tenantId: string, actorId: string, id: string) {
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
    const existing = await this.getAnalysis(tenantId, id);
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
      event: 'r26.f53.checkpoint',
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
