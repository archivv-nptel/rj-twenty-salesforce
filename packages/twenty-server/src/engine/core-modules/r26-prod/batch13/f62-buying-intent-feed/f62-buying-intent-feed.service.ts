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
  F62_EVENT_TYPE,
  F62_FEATURE_CODE,
  type BuyingIntentSignal,
  type BuyingIntentSignalType,
  type CreateBuyingIntentFeedInput,
  type UpdateBuyingIntentFeedInput,
} from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/f62-buying-intent-feed.schema';
import { TypeOrmR26Batch13StateRepository } from 'src/engine/core-modules/r26-prod/batch13/repositories/r26-batch13-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
const SIGNAL_TYPE_WEIGHTS: Record<BuyingIntentSignalType, number> = {
  pricing_page_visit: 1.35,
  competitor_churn: 1.3,
  funding_round: 1.2,
  executive_change: 1.1,
  hiring_spike: 1.05,
  tech_install: 1.0,
};

export type QualifiedIntentSignal = BuyingIntentSignal & {
  weightedScore: number;
  recencyDecay: number;
};

export type BuyingIntentFeedEvaluation = {
  accountId: string;
  companyDomain: string;
  totalSignalsReceived: number;
  qualifiedSignalCount: number;
  filteredNoiseCount: number;
  minIcpScore: number;
  highIntentThreshold: number;
  compositeIntentScore: number;
  intentTier: 'HIGH_INTENT' | 'MEDIUM_INTENT' | 'LOW_INTENT';
  replyRateLiftMultiplier: number | null;
  expiredSignalIds: string[];
  triggerRecommended: boolean;
  qualifiedSignals: QualifiedIntentSignal[];
  filteredSignalIds: string[];
  feedDigestSha256: string;
  attestationHmac: string;
};

export function evaluateBuyingIntentFeed(
  tenantId: string,
  input: CreateBuyingIntentFeedInput,
  signingSecret: string,
  now = Date.now(),
): BuyingIntentFeedEvaluation {
  if (!input.consentReceiptId?.trim()) {
    throw new BadRequestException('Require consent evidence');
  }
  const expiredSignalIds: string[] = [];
  const seenIds = new Set<string>();
  for (const signal of input.signals) {
    if (seenIds.has(signal.signalId)) {
      throw new BadRequestException(
        `Duplicate signalId '${signal.signalId}' in buying-intent feed`,
      );
    }
    seenIds.add(signal.signalId);
  }

  const qualifiedSignals: QualifiedIntentSignal[] = [];
  const filteredSignalIds: string[] = [];

  for (const signal of input.signals) {
    const age = signal.occurredAt
      ? (now - Date.parse(signal.occurredAt)) / 3600000
      : signal.recencyHours;
    if (!Number.isFinite(age) || age < 0) {
      throw new BadRequestException('Invalid signal time');
    }
    if (age >= input.feedWindowHours) {
      expiredSignalIds.push(signal.signalId);
      filteredSignalIds.push(signal.signalId);
      continue;
    }
    if (signal.icpScore < input.minIcpScore) {
      filteredSignalIds.push(signal.signalId);
      continue;
    }

    const typeWeight = SIGNAL_TYPE_WEIGHTS[signal.signalType];
    const recencyDecay = Math.max(
      0.35,
      Number((1 - age / (input.feedWindowHours * 1.5)).toFixed(4)),
    );
    const rawWeighted =
      signal.strength * typeWeight * signal.confidence * recencyDecay;
    const weightedScore = Math.min(100, Number(rawWeighted.toFixed(2)));

    qualifiedSignals.push({
      ...signal,
      recencyHours: age,
      recencyDecay,
      weightedScore,
    });
  }

  qualifiedSignals.sort((a, b) => {
    if (b.weightedScore !== a.weightedScore) {
      return b.weightedScore - a.weightedScore;
    }
    return a.signalId.localeCompare(b.signalId);
  });

  let compositeIntentScore = 0;
  if (qualifiedSignals.length > 0) {
    const avgWeighted =
      qualifiedSignals.reduce((sum, s) => sum + s.weightedScore, 0) /
      qualifiedSignals.length;
    const breadthBonus = Math.min(20, (qualifiedSignals.length - 1) * 5);
    compositeIntentScore = Math.min(
      100,
      Number((avgWeighted + breadthBonus).toFixed(2)),
    );
  }

  const intentTier: BuyingIntentFeedEvaluation['intentTier'] =
    qualifiedSignals.length > 0 &&
    compositeIntentScore >= input.highIntentThreshold
      ? 'HIGH_INTENT'
      : compositeIntentScore >= 45
        ? 'MEDIUM_INTENT'
        : 'LOW_INTENT';

  const samples = input.replySample;
  const replyRateLiftMultiplier =
    samples && samples.baseline.replies > 0
      ? Number(
          (
            samples.exposed.replies /
            samples.exposed.sent /
            (samples.baseline.replies / samples.baseline.sent)
          ).toFixed(4),
        )
      : null;
  const normalizedDomain = input.companyDomain.toLowerCase();
  const feedDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        tenantId,
        accountId: input.accountId,
        companyDomain: normalizedDomain,
        minIcpScore: input.minIcpScore,
        highIntentThreshold: input.highIntentThreshold,
        qualifiedSignals,
        consentReceiptId: input.consentReceiptId,
        filteredSignalIds: [...filteredSignalIds].sort(),
        compositeIntentScore,
        intentTier,
        replyRateLiftMultiplier,
      }),
      'utf8',
    )
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    signingSecret,
    `${F62_FEATURE_CODE}:${tenantId}:${feedDigestSha256}`,
  );

  return {
    accountId: input.accountId,
    companyDomain: normalizedDomain,
    expiredSignalIds,
    totalSignalsReceived: input.signals.length,
    qualifiedSignalCount: qualifiedSignals.length,
    filteredNoiseCount: filteredSignalIds.length,
    minIcpScore: input.minIcpScore,
    highIntentThreshold: input.highIntentThreshold,
    compositeIntentScore,
    intentTier,
    replyRateLiftMultiplier,
    triggerRecommended: intentTier === 'HIGH_INTENT',
    qualifiedSignals,
    filteredSignalIds,
    feedDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F62BuyingIntentFeedService {
  constructor(
    @Inject(R26TenantResilienceGuard)
    private readonly resilience: R26TenantResilienceGuard,
    @Inject(TypeOrmR26Batch13StateRepository)
    private readonly store: TypeOrmR26Batch13StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
  ) {}

  public async setDegradedMode(tenantId: string, degraded: boolean) {
    await this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F62_FEATURE_CODE,
      tenantId,
      degraded: await this.resilience.isTenantDegraded(tenantId),
    };
  }

  private anchor(
    signals: BuyingIntentSignal[],
    previous: BuyingIntentSignal[] = [],
  ) {
    const known = new Map(previous.map((signal) => [signal.signalId, signal]));
    const now = Date.now();
    return signals.map((signal) => {
      const old = known.get(signal.signalId);
      if (
        old &&
        (old.source !== signal.source ||
          old.signalType !== signal.signalType ||
          (signal.occurredAt && signal.occurredAt !== old.occurredAt))
      ) {
        throw new BadRequestException('Signal identity is immutable');
      }
      return {
        ...signal,
        occurredAt:
          old?.occurredAt ??
          signal.occurredAt ??
          new Date(now - signal.recencyHours * 3600000).toISOString(),
      };
    });
  }
  private currentScore(tenantId: string, record: R26StateRow) {
    const payload =
      record.payloadJson as unknown as CreateBuyingIntentFeedInput;
    return {
      ...record,
      currentEvaluation: evaluateBuyingIntentFeed(
        tenantId,
        payload,
        this.envService.getValidatedConfig().signingSecret,
      ),
    };
  }
  public async ingestFeed(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateBuyingIntentFeedInput,
  ): Promise<{
    feature: typeof F62_FEATURE_CODE;
    replayed: boolean;
    record: R26StateRow;
    evaluation: BuyingIntentFeedEvaluation;
    cloudEvent: ReturnType<typeof buildCloudEvent>;
    measuredLatencyMs: number;
    fallback?: R26Ses2FallbackEnvelope;
  }> {
    const startMs = performance.now();
    await this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const isDegraded = await this.resilience.isTenantDegraded(tenantId);
    const signals = this.anchor(input.signals);
    const score = evaluateBuyingIntentFeed(
      tenantId,
      { ...input, signals },
      signingSecret,
    );

    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'COMPLETED';
    const payloadJson: Record<string, unknown> = {
      ...input,
      signals,
      evaluation: score,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(F62_FEATURE_CODE, {
        requestPayload: { ...input },
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_CACHED_INTENT_FEED'
          : `EVALUATED_${score.intentTier}`,
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        await this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const { record, replayed } = idempotentResult;
    const evaluation = this.currentScore(tenantId, record).currentEvaluation;
    const measuredLatencyMs = Number((performance.now() - startMs).toFixed(3));

    const cloudEvent = buildCloudEvent({
      eventType: F62_EVENT_TYPE,
      source: '/api/v2/r26/f62/buying-intent-feed',
      subject: record.id,
      data: {
        tenantId,
        accountId: evaluation.accountId,
        companyDomain: evaluation.companyDomain,
        compositeIntentScore: evaluation.compositeIntentScore,
        intentTier: evaluation.intentTier,
        replyRateLiftMultiplier: evaluation.replyRateLiftMultiplier,
        qualifiedSignalCount: evaluation.qualifiedSignalCount,
        filteredNoiseCount: evaluation.filteredNoiseCount,
        feedDigestSha256: evaluation.feedDigestSha256,
        replayed,
      },
    });

    if (isDegraded) {
      return {
        feature: F62_FEATURE_CODE,
        replayed,
        record,
        evaluation,
        cloudEvent,
        measuredLatencyMs,
        fallback: buildSes2FallbackEnvelope(
          'External intent enrichment provider degraded; scored locally with deterministic weights',
          startMs,
        ),
      };
    }

    return {
      feature: F62_FEATURE_CODE,
      replayed,
      record,
      evaluation,
      cloudEvent,
      measuredLatencyMs,
    };
  }

  public async listFeeds(tenantId: string) {
    await this.resilience.assertRateLimit(tenantId);
    const items = await this.store.listByTenant(F62_FEATURE_CODE, tenantId);
    return {
      feature: F62_FEATURE_CODE,
      tenantId,
      count: items.length,
      items: items.map((item) => this.currentScore(tenantId, item)),
    };
  }

  public async getFeed(tenantId: string, id: string) {
    await this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F62_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Buying-intent feed '${id}' not found`);
    }
    return {
      feature: F62_FEATURE_CODE,
      record: this.currentScore(tenantId, record),
    };
  }

  public async streamFeed(tenantId: string, id: string): Promise<string> {
    await this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F62_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Buying-intent feed '${id}' not found`);
    }
    const checkpoints = await this.store.listCheckpoints(
      F62_FEATURE_CODE,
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
        feature: F62_FEATURE_CODE,
        stateId: id,
        digestSha256: cp.digestSha256,
        createdAt: cp.createdAt.toISOString(),
      },
    }));
    return formatSseStream(events);
  }

  public async updateFeed(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateBuyingIntentFeedInput,
  ) {
    const startMs = performance.now();
    await this.resilience.assertRateLimit(tenantId);
    const existing = await this.store.findById(F62_FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException(`Buying-intent feed '${id}' not found`);
    }

    const prev = existing.payloadJson as unknown as CreateBuyingIntentFeedInput;
    if (
      input.consentReceiptId !== undefined &&
      input.consentReceiptId !== prev.consentReceiptId
    ) {
      throw new BadRequestException('Cannot replace consent on a saved feed');
    }
    const merged: CreateBuyingIntentFeedInput = {
      consentReceiptId: prev.consentReceiptId,
      replySample: prev.replySample,
      accountId: prev.accountId,
      companyDomain: prev.companyDomain,
      minIcpScore: input.minIcpScore ?? prev.minIcpScore,
      highIntentThreshold:
        input.highIntentThreshold ?? prev.highIntentThreshold,
      signals: this.anchor(input.signals ?? prev.signals, prev.signals),
      feedWindowHours: prev.feedWindowHours,
    };

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const evaluation = evaluateBuyingIntentFeed(
      tenantId,
      merged,
      signingSecret,
    );

    const updated = await this.store.updateOptimistic(F62_FEATURE_CODE, {
      tenantId,
      id,
      expectedVersion: input.expectedVersion,
      status: input.status ?? 'COMPLETED',
      payloadJson: {
        ...merged,
        evaluation,
        degradedFallbackUsed: await this.resilience.isTenantDegraded(tenantId),
      },
      stage: `RE_EVALUATED_${evaluation.intentTier}`,
      actorId,
      unitsConsumed: 1,
    });

    return {
      feature: F62_FEATURE_CODE,
      record: updated,
      evaluation,
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async deleteFeed(tenantId: string, actorId: string, id: string) {
    await this.resilience.assertRateLimit(tenantId);
    const result = await this.store.deleteCascading(
      F62_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
    return {
      feature: F62_FEATURE_CODE,
      ...result,
    };
  }

  public async getUsageSummary(tenantId: string) {
    await this.resilience.assertRateLimit(tenantId);
    const summary = await this.store.getUsageSummary(
      F62_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F62_FEATURE_CODE,
      tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
  }
}
