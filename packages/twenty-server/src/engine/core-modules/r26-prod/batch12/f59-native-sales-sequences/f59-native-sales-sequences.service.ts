import { createHash } from 'node:crypto';
import {
  BadRequestException,
  HttpException,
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
  F59_EVENT_TYPE,
  type CreateSalesSequenceInput,
  type SalesSequenceRecipient,
  type SalesSequenceStep,
  type UpdateSalesSequenceInput,
} from 'src/engine/core-modules/r26-prod/batch12/f59-native-sales-sequences/f59-native-sales-sequences.schema';
import { TypeOrmR26Batch12StateRepository } from 'src/engine/core-modules/r26-prod/batch12/repositories/r26-batch12-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F59' as const;

export type SalesSequencePlan = {
  sequenceName: string;
  senderDomain: string;
  dkimVerified: boolean;
  dailyDomainCap: number;
  sentTodayCount: number;
  remainingDailyCap: number;
  recentBounceRatePct: number;
  bounceGuardTripped: boolean;
  stepNumbers: number[];
  eligibleContactIds: string[];
  autoStoppedContactIds: string[];
  eligibleCount: number;
  autoStoppedCount: number;
  throttledByWarmupCount: number;
  sequencePlanDigestSha256: string;
  attestationHmac: string;
};

export function evaluateSalesSequencePlan(params: {
  tenantId: string;
  sequenceName: string;
  senderDomain: string;
  dkimVerified: boolean;
  dailyDomainCap: number;
  sentTodayCount: number;
  recentBounceRatePct: number;
  steps: readonly SalesSequenceStep[];
  recipients: readonly SalesSequenceRecipient[];
  signingSecret: string;
}): SalesSequencePlan {
  let prevStepNumber = 0;
  const stepNumbers: number[] = [];
  for (const step of params.steps) {
    if (step.stepNumber <= prevStepNumber) {
      throw new BadRequestException({
        code: 'INVALID_STEP_ORDER',
        message: `Sequence steps must have strictly ascending stepNumber (saw ${step.stepNumber} after ${prevStepNumber})`,
      });
    }
    prevStepNumber = step.stepNumber;
    stepNumbers.push(step.stepNumber);
  }

  const seenContactIds = new Set<string>();
  for (const recipient of params.recipients) {
    if (seenContactIds.has(recipient.contactId)) {
      throw new BadRequestException({
        code: 'DUPLICATE_RECIPIENT_CONTACT',
        message: `Duplicate recipient contactId '${recipient.contactId}'`,
      });
    }
    seenContactIds.add(recipient.contactId);
  }

  if (!params.dkimVerified) {
    throw new BadRequestException({
      code: 'DKIM_NOT_VERIFIED',
      message: `Sender domain '${params.senderDomain}' must have verified DKIM before sending`,
    });
  }

  const bounceGuardTripped = params.recentBounceRatePct >= 1.0;

  const autoStoppedContactIds: string[] = [];
  const activeCandidateIds: string[] = [];
  for (const recipient of params.recipients) {
    if (recipient.unsubscribed || recipient.replied || recipient.bounced) {
      autoStoppedContactIds.push(recipient.contactId);
    } else {
      activeCandidateIds.push(recipient.contactId);
    }
  }

  const remainingDailyCap = Math.max(
    0,
    params.dailyDomainCap - params.sentTodayCount,
  );

  const eligibleContactIds = bounceGuardTripped
    ? []
    : activeCandidateIds.slice(0, remainingDailyCap);
  const eligibleCount = eligibleContactIds.length;
  const autoStoppedCount = autoStoppedContactIds.length;
  const throttledByWarmupCount = bounceGuardTripped
    ? 0
    : Math.max(0, activeCandidateIds.length - remainingDailyCap);

  const canonical = JSON.stringify({
    sequenceName: params.sequenceName,
    senderDomain: params.senderDomain,
    dkimVerified: params.dkimVerified,
    dailyDomainCap: params.dailyDomainCap,
    sentTodayCount: params.sentTodayCount,
    recentBounceRatePct: params.recentBounceRatePct,
    bounceGuardTripped,
    stepNumbers,
    eligibleContactIds,
    autoStoppedContactIds,
    throttledByWarmupCount,
  });

  const sequencePlanDigestSha256 = createHash('sha256')
    .update(canonical, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `sales-sequence:${params.tenantId}:${params.sequenceName}:${sequencePlanDigestSha256}`,
  );

  return {
    sequenceName: params.sequenceName,
    senderDomain: params.senderDomain,
    dkimVerified: params.dkimVerified,
    dailyDomainCap: params.dailyDomainCap,
    sentTodayCount: params.sentTodayCount,
    remainingDailyCap,
    recentBounceRatePct: params.recentBounceRatePct,
    bounceGuardTripped,
    stepNumbers,
    eligibleContactIds,
    autoStoppedContactIds,
    eligibleCount,
    autoStoppedCount,
    throttledByWarmupCount,
    sequencePlanDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F59NativeSalesSequencesService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly store: TypeOrmR26Batch12StateRepository,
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

  public async createSequence(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateSalesSequenceInput,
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
          'R25 email edge degraded; sequence dispatch queued in read-only safe mode',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F59_EVENT_TYPE,
          source: '/api/v2/r26/f59/native-sales-sequences',
          subject: idempotencyKey,
          data: {
            tenantId,
            degraded: true,
            sequenceName: input.sequenceName,
          },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const plan = evaluateSalesSequencePlan({
      tenantId,
      sequenceName: input.sequenceName,
      senderDomain: input.senderDomain,
      dkimVerified: input.dkimVerified,
      dailyDomainCap: input.dailyDomainCap,
      sentTodayCount: input.sentTodayCount,
      recentBounceRatePct: input.recentBounceRatePct,
      steps: input.steps,
      recipients: input.recipients,
      signingSecret: secret,
    });

    const payloadJson = {
      sequenceName: input.sequenceName,
      senderDomain: input.senderDomain,
      dkimVerified: input.dkimVerified,
      dailyDomainCap: input.dailyDomainCap,
      sentTodayCount: input.sentTodayCount,
      recentBounceRatePct: input.recentBounceRatePct,
      steps: input.steps,
      recipients: input.recipients,
      plan,
    };

    let result: Awaited<ReturnType<typeof this.store.createIdempotent>>;
    try {
      result = await this.store.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: plan.bounceGuardTripped ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        stage: 'SALES_SEQUENCE_PLANNED',
        unitsConsumed: input.recipients.length,
      });
    } catch (error: unknown) {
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
      plan,
      event: buildCloudEvent({
        eventType: F59_EVENT_TYPE,
        source: '/api/v2/r26/f59/native-sales-sequences',
        subject: result.record.id,
        data: {
          tenantId,
          sequenceName: plan.sequenceName,
          eligibleCount: plan.eligibleCount,
          autoStoppedCount: plan.autoStoppedCount,
          throttledByWarmupCount: plan.throttledByWarmupCount,
          bounceGuardTripped: plan.bounceGuardTripped,
          sequencePlanDigestSha256: plan.sequencePlanDigestSha256,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listSequences(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.store.listByTenant(FEATURE_CODE, tenantId, limit);
    return {
      featureCode: FEATURE_CODE,
      items,
      total: items.length,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async getSequence(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const found = await this.store.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} sales sequence ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updateSequence(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateSalesSequenceInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getSequence(tenantId, id);
    const current = existing.payloadJson;

    const nextRecentBounceRatePct =
      input.recentBounceRatePct ??
      Number(current['recentBounceRatePct'] ?? 0.3);
    const nextSentTodayCount =
      input.sentTodayCount ?? Number(current['sentTodayCount'] ?? 0);

    const secret = this.envService.getValidatedConfig().signingSecret;
    const plan = evaluateSalesSequencePlan({
      tenantId,
      sequenceName: String(current['sequenceName'] ?? 'seq-unknown'),
      senderDomain: String(current['senderDomain'] ?? 'example.com'),
      dkimVerified: Boolean(current['dkimVerified']),
      dailyDomainCap: Number(current['dailyDomainCap'] ?? 200),
      sentTodayCount: nextSentTodayCount,
      recentBounceRatePct: nextRecentBounceRatePct,
      steps: (current['steps'] as SalesSequenceStep[] | undefined) ?? [],
      recipients:
        (current['recipients'] as SalesSequenceRecipient[] | undefined) ?? [],
      signingSecret: secret,
    });

    const nextStatus =
      input.status ?? (plan.bounceGuardTripped ? 'DEGRADED' : existing.status);

    const updated = await this.store.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payloadJson: {
        ...current,
        recentBounceRatePct: nextRecentBounceRatePct,
        sentTodayCount: nextSentTodayCount,
        plan,
      },
      stage: 'SALES_SEQUENCE_UPDATED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      plan,
      event: buildCloudEvent({
        eventType: F59_EVENT_TYPE,
        source: '/api/v2/r26/f59/native-sales-sequences',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          bounceGuardTripped: plan.bounceGuardTripped,
          eligibleCount: plan.eligibleCount,
          sequencePlanDigestSha256: plan.sequencePlanDigestSha256,
        },
      }),
    };
  }

  public async deleteSequence(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.store.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.store.getUsageSummary(FEATURE_CODE, tenantId);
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
    const existing = await this.getSequence(tenantId, id);
    const checkpoints = await this.store.listCheckpoints(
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
      event: 'r26.f59.checkpoint',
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
