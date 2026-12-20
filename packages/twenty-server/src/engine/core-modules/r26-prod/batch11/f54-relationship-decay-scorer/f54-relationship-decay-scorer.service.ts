import { createHash } from 'node:crypto';
import { HttpException, Injectable, NotFoundException } from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  DEFAULT_PERSONAL_DOMAIN_BLOCKLIST,
  F54_EVENT_TYPE,
  type CreateRelationshipDecayInput,
  type RelationshipInteraction,
  type UpdateRelationshipDecayInput,
} from 'src/engine/core-modules/r26-prod/batch11/f54-relationship-decay-scorer/f54-relationship-decay-scorer.schema';
import { TypeOrmR26Batch11StateRepository } from 'src/engine/core-modules/r26-prod/batch11/repositories/r26-batch11-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F54' as const;

const CHANNEL_WEIGHTS: Record<RelationshipInteraction['channel'], number> = {
  CALENDAR: 3.0,
  CALL: 2.5,
  EMAIL: 1.5,
};

export type RelationshipHealthTier = 'STRONG' | 'WARM' | 'COOLING' | 'AT_RISK';

export type RelationshipDecayManifest = {
  accountId: string;
  halfLifeDays: number;
  totalInteractions: number;
  retainedInteractions: number;
  blockedPersonalCount: number;
  weightedDecaySum: number;
  relationshipScore: number;
  healthTier: RelationshipHealthTier;
  refreshLagMinutes: number;
  meetsRefreshSla: boolean;
  decayDigestSha256: string;
  attestationHmac: string;
};

function extractEmailDomain(email: string): string {
  const atIndex = email.lastIndexOf('@');
  if (atIndex < 0) {
    return '';
  }
  return email
    .slice(atIndex + 1)
    .trim()
    .toLowerCase();
}

export function buildRelationshipDecayManifest(params: {
  tenantId: string;
  accountId: string;
  halfLifeDays: number;
  personalDomainBlocklist: readonly string[];
  interactions: readonly RelationshipInteraction[];
  refreshLagMinutes: number;
  signingSecret: string;
}): RelationshipDecayManifest {
  const blockedDomains = new Set(
    params.personalDomainBlocklist.map((d) => d.trim().toLowerCase()),
  );

  let blockedPersonalCount = 0;
  const retained: RelationshipInteraction[] = [];

  for (const interaction of params.interactions) {
    const domain = extractEmailDomain(interaction.counterpartyEmail);
    if (blockedDomains.has(domain)) {
      blockedPersonalCount += 1;
    } else {
      retained.push(interaction);
    }
  }

  let weightedDecaySum = 0;
  for (const interaction of retained) {
    const weight = CHANNEL_WEIGHTS[interaction.channel];
    const decayFactor = Math.pow(
      0.5,
      interaction.daysAgo / params.halfLifeDays,
    );
    const intentFactor = 0.5 + 0.5 * interaction.replyIntentScore;
    weightedDecaySum += weight * decayFactor * intentFactor;
  }

  const roundedWeightedSum = Number(weightedDecaySum.toFixed(6));
  const relationshipScore =
    retained.length === 0
      ? 0
      : Math.min(100, Math.max(0, Number((weightedDecaySum * 15).toFixed(2))));

  let healthTier: RelationshipHealthTier;
  if (relationshipScore >= 75) {
    healthTier = 'STRONG';
  } else if (relationshipScore >= 45) {
    healthTier = 'WARM';
  } else if (relationshipScore >= 20) {
    healthTier = 'COOLING';
  } else {
    healthTier = 'AT_RISK';
  }

  const meetsRefreshSla = params.refreshLagMinutes <= 5;

  const sortedRetainedIds = retained.map((item) => item.interactionId).sort();

  const canonical = JSON.stringify({
    accountId: params.accountId,
    halfLifeDays: params.halfLifeDays,
    retainedCount: retained.length,
    blockedPersonalCount,
    sortedRetainedIds,
    weightedDecaySum: roundedWeightedSum,
    relationshipScore,
    healthTier,
    refreshLagMinutes: params.refreshLagMinutes,
    meetsRefreshSla,
  });

  const decayDigestSha256 = createHash('sha256')
    .update(canonical, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `relationship-decay:${params.tenantId}:${params.accountId}:${decayDigestSha256}`,
  );

  return {
    accountId: params.accountId,
    halfLifeDays: params.halfLifeDays,
    totalInteractions: params.interactions.length,
    retainedInteractions: retained.length,
    blockedPersonalCount,
    weightedDecaySum: roundedWeightedSum,
    relationshipScore,
    healthTier,
    refreshLagMinutes: params.refreshLagMinutes,
    meetsRefreshSla,
    decayDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F54RelationshipDecayScorerService {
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

  public async createDecayScore(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateRelationshipDecayInput,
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
          'Relationship decay scoring pipeline degraded; falling back to last cached health tier',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F54_EVENT_TYPE,
          source: '/api/v2/r26/f54/relationship-decay-scorer',
          subject: idempotencyKey,
          data: {
            tenantId,
            degraded: true,
            accountId: input.accountId,
          },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildRelationshipDecayManifest({
      tenantId,
      accountId: input.accountId,
      halfLifeDays: input.halfLifeDays,
      personalDomainBlocklist: input.personalDomainBlocklist,
      interactions: input.interactions,
      refreshLagMinutes: input.refreshLagMinutes,
      signingSecret: secret,
    });

    const payloadJson = {
      accountId: input.accountId,
      halfLifeDays: input.halfLifeDays,
      personalDomainBlocklist: input.personalDomainBlocklist,
      interactions: input.interactions,
      refreshLagMinutes: input.refreshLagMinutes,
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
        stage: 'DECAY_SCORE_COMMITTED',
        unitsConsumed: input.interactions.length,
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
        eventType: F54_EVENT_TYPE,
        source: '/api/v2/r26/f54/relationship-decay-scorer',
        subject: result.record.id,
        data: {
          tenantId,
          accountId: manifest.accountId,
          relationshipScore: manifest.relationshipScore,
          healthTier: manifest.healthTier,
          blockedPersonalCount: manifest.blockedPersonalCount,
          decayDigestSha256: manifest.decayDigestSha256,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listDecayScores(tenantId: string, limit = 50) {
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

  public async getDecayScore(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const found = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} relationship decay score ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updateDecayScore(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateRelationshipDecayInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getDecayScore(tenantId, id);
    const current = existing.payloadJson;

    const nextInteractions =
      input.interactions ??
      (current['interactions'] as RelationshipInteraction[] | undefined) ??
      [];
    const nextHalfLifeDays =
      input.halfLifeDays ?? Number(current['halfLifeDays'] ?? 14);
    const nextRefreshLagMinutes =
      input.refreshLagMinutes ?? Number(current['refreshLagMinutes'] ?? 1.5);
    const blocklist = (current['personalDomainBlocklist'] as
      | string[]
      | undefined) ?? [...DEFAULT_PERSONAL_DOMAIN_BLOCKLIST];
    const accountId = String(current['accountId'] ?? '');

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildRelationshipDecayManifest({
      tenantId,
      accountId,
      halfLifeDays: nextHalfLifeDays,
      personalDomainBlocklist: blocklist,
      interactions: nextInteractions,
      refreshLagMinutes: nextRefreshLagMinutes,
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
        interactions: nextInteractions,
        halfLifeDays: nextHalfLifeDays,
        refreshLagMinutes: nextRefreshLagMinutes,
        manifest,
      },
      stage: 'DECAY_SCORE_UPDATED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      manifest,
      event: buildCloudEvent({
        eventType: F54_EVENT_TYPE,
        source: '/api/v2/r26/f54/relationship-decay-scorer',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          relationshipScore: manifest.relationshipScore,
          healthTier: manifest.healthTier,
          decayDigestSha256: manifest.decayDigestSha256,
        },
      }),
    };
  }

  public async deleteDecayScore(tenantId: string, actorId: string, id: string) {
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
    const existing = await this.getDecayScore(tenantId, id);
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
      event: 'r26.f54.checkpoint',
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
