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
  F56_AUTO_ESCALATE_HOURS,
  F56_DISCOUNT_GATE_THRESHOLD_PCT,
  F56_EVENT_TYPE,
  F56_FEATURE_CODE,
  type ApprovalStageDecision,
  type CreateDealDeskApprovalInput,
  type UpdateDealDeskApprovalInput,
} from 'src/engine/core-modules/r26-prod/batch12/f56-deal-desk-approval/f56-deal-desk-approval.schema';
import { TypeOrmR26Batch12StateRepository } from 'src/engine/core-modules/r26-prod/batch12/repositories/r26-batch12-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export type DealDeskFsmState =
  | 'AUTO_APPROVED'
  | 'PENDING_APPROVAL'
  | 'AUTO_ESCALATED_24H'
  | 'APPROVED'
  | 'REJECTED';

export type DealDeskEvaluation = {
  quoteId: string;
  opportunityId: string;
  listPriceCents: number;
  requestedDiscountPct: number;
  netPriceCents: number;
  projectedGrossMarginPct: number;
  marginFloorBreached: boolean;
  requiresDealDeskGate: boolean;
  requiredMinStages: number;
  autoEscalated: boolean;
  fsmState: DealDeskFsmState;
  immutableApproverSignatures: Array<{
    stageOrder: number;
    approverRole: string;
    approverId: string;
    decision: string;
    signatureHmac: string;
  }>;
  approvalDigestSha256: string;
  attestationHmac: string;
};

export function evaluateDealDeskApprovalGate(
  tenantId: string,
  input: CreateDealDeskApprovalInput,
  signingSecret: string,
): DealDeskEvaluation {
  const seenOrders = new Set<number>();
  for (const stage of input.stages) {
    if (seenOrders.has(stage.stageOrder)) {
      throw new BadRequestException(
        `Duplicate approval stageOrder '${stage.stageOrder}'`,
      );
    }
    seenOrders.add(stage.stageOrder);
  }

  const orderedStages = [...input.stages].sort(
    (a, b) => a.stageOrder - b.stageOrder,
  );
  const requiresDealDeskGate =
    input.requestedDiscountPct > F56_DISCOUNT_GATE_THRESHOLD_PCT;
  const requiredMinStages =
    input.requestedDiscountPct > 35 ? 3 : requiresDealDeskGate ? 2 : 1;

  if (requiresDealDeskGate && orderedStages.length < requiredMinStages) {
    throw new BadRequestException(
      `Discounts above ${F56_DISCOUNT_GATE_THRESHOLD_PCT}% require at least ${requiredMinStages} approval stages`,
    );
  }

  const netPriceCents = Math.round(
    input.listPriceCents * (1 - input.requestedDiscountPct / 100),
  );
  const cogsCents = Math.round(
    input.listPriceCents * (input.estimatedCogsPct / 100),
  );
  const projectedGrossMarginPct =
    netPriceCents > 0
      ? Number((((netPriceCents - cogsCents) / netPriceCents) * 100).toFixed(2))
      : 0;
  const marginFloorBreached =
    projectedGrossMarginPct < input.grossMarginFloorPct;

  const hasRejection = orderedStages.some((s) => s.decision === 'REJECTED');
  const allApproved = orderedStages.every((s) => s.decision === 'APPROVED');
  const hasPending = orderedStages.some(
    (s) => s.decision === 'PENDING' || s.decision === 'ESCALATED',
  );
  const autoEscalated =
    hasPending && input.pendingHours >= F56_AUTO_ESCALATE_HOURS;

  let fsmState: DealDeskFsmState;
  if (hasRejection) {
    fsmState = 'REJECTED';
  } else if (!requiresDealDeskGate && !marginFloorBreached && allApproved) {
    fsmState = 'AUTO_APPROVED';
  } else if (allApproved) {
    fsmState = 'APPROVED';
  } else if (autoEscalated) {
    fsmState = 'AUTO_ESCALATED_24H';
  } else {
    fsmState = 'PENDING_APPROVAL';
  }

  const immutableApproverSignatures = orderedStages.map((stage) => ({
    stageOrder: stage.stageOrder,
    approverRole: stage.approverRole,
    approverId: stage.approverId,
    decision: stage.decision,
    signatureHmac: computeHmacSha256(
      signingSecret,
      `${tenantId}:${input.quoteId}:${stage.stageOrder}:${stage.approverRole}:${stage.approverId}:${stage.decision}:${input.requestedDiscountPct}`,
    ),
  }));

  const approvalDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        tenantId,
        quoteId: input.quoteId,
        opportunityId: input.opportunityId,
        requestedDiscountPct: input.requestedDiscountPct,
        netPriceCents,
        fsmState,
        signatures: immutableApproverSignatures.map((s) => s.signatureHmac),
      }),
      'utf8',
    )
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    signingSecret,
    `${F56_FEATURE_CODE}:${tenantId}:${approvalDigestSha256}`,
  );

  return {
    quoteId: input.quoteId,
    opportunityId: input.opportunityId,
    listPriceCents: input.listPriceCents,
    requestedDiscountPct: input.requestedDiscountPct,
    netPriceCents,
    projectedGrossMarginPct,
    marginFloorBreached,
    requiresDealDeskGate,
    requiredMinStages,
    autoEscalated,
    fsmState,
    immutableApproverSignatures,
    approvalDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F56DealDeskApprovalService {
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
      feature: F56_FEATURE_CODE,
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createApprovalGate(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateDealDeskApprovalInput,
  ): Promise<{
    feature: typeof F56_FEATURE_CODE;
    replayed: boolean;
    record: R26StateRow;
    evaluation: DealDeskEvaluation;
    cloudEvent: ReturnType<typeof buildCloudEvent>;
    measuredLatencyMs: number;
    fallback?: R26Ses2FallbackEnvelope;
  }> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const evaluation = evaluateDealDeskApprovalGate(
      tenantId,
      input,
      signingSecret,
    );

    const status: R26StateStatus = isDegraded
      ? 'DEGRADED'
      : evaluation.fsmState === 'APPROVED' ||
          evaluation.fsmState === 'AUTO_APPROVED'
        ? 'COMPLETED'
        : evaluation.fsmState === 'REJECTED'
          ? 'FAILED'
          : 'ACTIVE';

    const payloadJson: Record<string, unknown> = {
      ...input,
      evaluation,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(F56_FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded ? 'DEGRADED_DEAL_DESK_GATE' : evaluation.fsmState,
        unitsConsumed: input.stages.length,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const { record, replayed } = idempotentResult;
    const measuredLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const cloudEvent = buildCloudEvent({
      eventType: F56_EVENT_TYPE,
      source: '/api/v2/r26/f56/deal-desk-approval',
      subject: record.id,
      data: {
        tenantId,
        quoteId: evaluation.quoteId,
        fsmState: evaluation.fsmState,
        requiresDealDeskGate: evaluation.requiresDealDeskGate,
        autoEscalated: evaluation.autoEscalated,
        approvalDigestSha256: evaluation.approvalDigestSha256,
        replayed,
      },
    });

    if (isDegraded) {
      return {
        feature: F56_FEATURE_CODE,
        replayed,
        record,
        evaluation,
        cloudEvent,
        measuredLatencyMs,
        fallback: buildSes2FallbackEnvelope(
          'Deal desk Slack/R03 notifier degraded; approval FSM persisted locally',
          startMs,
        ),
      };
    }

    return {
      feature: F56_FEATURE_CODE,
      replayed,
      record,
      evaluation,
      cloudEvent,
      measuredLatencyMs,
    };
  }

  public async listApprovalGates(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.store.listByTenant(F56_FEATURE_CODE, tenantId);
    return {
      feature: F56_FEATURE_CODE,
      tenantId,
      count: items.length,
      items,
    };
  }

  public async getApprovalGate(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F56_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Deal-desk approval '${id}' not found`);
    }
    return { feature: F56_FEATURE_CODE, record };
  }

  public async streamApprovalGate(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F56_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Deal-desk approval '${id}' not found`);
    }
    const checkpoints = await this.store.listCheckpoints(
      F56_FEATURE_CODE,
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
        feature: F56_FEATURE_CODE,
        stateId: id,
        digestSha256: cp.digestSha256,
        createdAt: cp.createdAt.toISOString(),
      },
    }));
    return formatSseStream(events);
  }

  public async updateApprovalGate(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateDealDeskApprovalInput,
  ) {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.store.findById(F56_FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException(`Deal-desk approval '${id}' not found`);
    }

    const prev = existing.payloadJson as unknown as CreateDealDeskApprovalInput;
    const merged: CreateDealDeskApprovalInput = {
      quoteId: prev.quoteId,
      opportunityId: prev.opportunityId,
      listPriceCents: prev.listPriceCents,
      requestedDiscountPct:
        input.requestedDiscountPct ?? prev.requestedDiscountPct,
      grossMarginFloorPct: prev.grossMarginFloorPct,
      estimatedCogsPct: prev.estimatedCogsPct,
      pendingHours: input.pendingHours ?? prev.pendingHours,
      stages: (input.stages ?? prev.stages) as ApprovalStageDecision[],
    };

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const evaluation = evaluateDealDeskApprovalGate(
      tenantId,
      merged,
      signingSecret,
    );
    const nextStatus: R26StateStatus =
      input.status ??
      (evaluation.fsmState === 'APPROVED' ||
      evaluation.fsmState === 'AUTO_APPROVED'
        ? 'COMPLETED'
        : evaluation.fsmState === 'REJECTED'
          ? 'FAILED'
          : 'ACTIVE');

    const updated = await this.store.updateOptimistic(F56_FEATURE_CODE, {
      tenantId,
      id,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payloadJson: {
        ...merged,
        evaluation,
        degradedFallbackUsed: this.resilience.isTenantDegraded(tenantId),
      },
      stage: `UPDATED_${evaluation.fsmState}`,
      actorId,
      unitsConsumed: 1,
    });

    return {
      feature: F56_FEATURE_CODE,
      record: updated,
      evaluation,
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async deleteApprovalGate(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.store.deleteCascading(
      F56_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
    return {
      feature: F56_FEATURE_CODE,
      ...result,
    };
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.store.getUsageSummary(
      F56_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F56_FEATURE_CODE,
      tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
  }
}
