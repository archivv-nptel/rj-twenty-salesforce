import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  type R26Ses2FallbackEnvelope,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  computeSha256AuditChecksum,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateHygieneRunInput,
  F78_EVENT_TYPE,
  F78_FEATURE_CODE,
  type UpdateHygieneRunInput,
} from 'src/engine/core-modules/r26-prod/batch16/f78-ai-revops-pipeline-hygiene-bot/f78-ai-revops-pipeline-hygiene-bot.schema';
import { TypeOrmR26Batch16StateRepository } from 'src/engine/core-modules/r26-prod/batch16/repositories/r26-batch16-state.repository';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export interface F78HygieneEvaluationResult {
  readonly cronSchedule: string;
  readonly pipelineSegment: string;
  readonly r38RulePackVersion: string;
  readonly applyMode: CreateHygieneRunInput['applyMode'];
  readonly targetHygieneScorePct: number;
  readonly totalDealsAudited: number;
  readonly staleDealsDetected: number;
  readonly baselineHygienePct: number;
  readonly projectedHygienePct: number;
  readonly meetsNinetyFivePctTarget: boolean;
  readonly proposedUpdateCount: number;
  readonly highImpactCount: number;
  readonly mediumImpactCount: number;
  readonly lowImpactCount: number;
  readonly approvedUpdateCount: number;
  readonly pendingDigestCount: number;
  readonly averageConfidencePct: number;
  readonly repDigestApprovedBy: string | null;
  readonly repDigestApprovalSignature: string | null;
  readonly auditDigestSha256: string;
  readonly attestationHmacSha256: string;
}

export function evaluatePipelineHygieneRun(
  tenantId: string,
  input: CreateHygieneRunInput,
  signingSecret: string,
): F78HygieneEvaluationResult {
  const highImpactCount = input.proposedUpdates.filter(
    (u) => u.impactLevel === 'HIGH',
  ).length;
  const mediumImpactCount = input.proposedUpdates.filter(
    (u) => u.impactLevel === 'MEDIUM',
  ).length;
  const lowImpactCount = input.proposedUpdates.filter(
    (u) => u.impactLevel === 'LOW',
  ).length;

  const approvedBy = input.repDigestApprovedBy?.trim() ?? '';
  const approvalSig = input.repDigestApprovalSignature?.trim() ?? '';

  // Mandatory Rep Digest HITL Guardrail: prevent unwanted autonomous edits.
  if (
    input.applyMode === 'AUTO_APPLY_ALL' &&
    (highImpactCount > 0 || mediumImpactCount > 0)
  ) {
    throw new BadRequestException({
      code: 'HITL_DIGEST_APPROVAL_REQUIRED',
      message:
        'AUTO_APPLY_ALL is blocked when HIGH or MEDIUM impact deal updates are proposed. Use DIGEST_PROPOSAL_ONLY or HITL_APPROVED_APPLY with repDigestApprovedBy.',
      highImpactCount,
      mediumImpactCount,
    });
  }

  if (input.applyMode === 'HITL_APPROVED_APPLY' && !approvedBy) {
    throw new BadRequestException({
      code: 'HITL_DIGEST_APPROVAL_REQUIRED',
      message:
        'HITL_APPROVED_APPLY requires a non-empty repDigestApprovedBy reviewer identifier.',
    });
  }

  const totalDeals = input.totalDealsAudited;
  const staleDeals = Math.min(input.staleDealsDetected, totalDeals);
  const baselineHygienePct = Number(
    (((totalDeals - staleDeals) / totalDeals) * 100).toFixed(2),
  );

  const uniqueProposedDealIds = new Set(
    input.proposedUpdates.map((u) => u.dealId),
  );
  const remediatedStaleCount = Math.min(staleDeals, uniqueProposedDealIds.size);
  const projectedHygienePct = Number(
    Math.min(
      100,
      ((totalDeals - (staleDeals - remediatedStaleCount)) / totalDeals) * 100,
    ).toFixed(2),
  );
  const meetsNinetyFivePctTarget =
    projectedHygienePct >= input.targetHygieneScorePct;

  const isApplied =
    input.applyMode === 'HITL_APPROVED_APPLY' ||
    input.applyMode === 'AUTO_APPLY_ALL';
  const approvedUpdateCount = isApplied ? input.proposedUpdates.length : 0;
  const pendingDigestCount = isApplied ? 0 : input.proposedUpdates.length;

  const averageConfidencePct = Number(
    (
      input.proposedUpdates.reduce((sum, u) => sum + u.confidencePct, 0) /
      input.proposedUpdates.length
    ).toFixed(2),
  );

  const auditDigestSha256 = computeSha256AuditChecksum({
    tenantId,
    cronSchedule: input.cronSchedule,
    pipelineSegment: input.pipelineSegment,
    r38RulePackVersion: input.r38RulePackVersion,
    applyMode: input.applyMode,
    targetHygieneScorePct: input.targetHygieneScorePct,
    totalDealsAudited: input.totalDealsAudited,
    staleDealsDetected: input.staleDealsDetected,
    baselineHygienePct,
    projectedHygienePct,
    approvedUpdateCount,
    pendingDigestCount,
    repDigestApprovedBy: approvedBy || null,
    proposedUpdates: input.proposedUpdates,
  });

  const attestationHmacSha256 = computeHmacSha256(
    signingSecret,
    `${F78_FEATURE_CODE}:${tenantId}:${auditDigestSha256}`,
  );

  return {
    cronSchedule: input.cronSchedule,
    pipelineSegment: input.pipelineSegment,
    r38RulePackVersion: input.r38RulePackVersion,
    applyMode: input.applyMode,
    targetHygieneScorePct: input.targetHygieneScorePct,
    totalDealsAudited: input.totalDealsAudited,
    staleDealsDetected: input.staleDealsDetected,
    baselineHygienePct,
    projectedHygienePct,
    meetsNinetyFivePctTarget,
    proposedUpdateCount: input.proposedUpdates.length,
    highImpactCount,
    mediumImpactCount,
    lowImpactCount,
    approvedUpdateCount,
    pendingDigestCount,
    averageConfidencePct,
    repDigestApprovedBy: approvedBy || null,
    repDigestApprovalSignature: approvalSig || null,
    auditDigestSha256,
    attestationHmacSha256,
  };
}

@Injectable()
export class R26F78AiRevopsPipelineHygieneBotService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch16StateRepository)
    private readonly repository: TypeOrmR26Batch16StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
    @Optional()
    @Inject(R26CloudEventBusService)
    private readonly cloudEventBus?: R26CloudEventBusService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F78_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createHygieneRun(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateHygieneRunInput,
  ): Promise<
    | {
        record: R26StateRow;
        replayed: boolean;
        checkpointId: string | null;
        evaluation: F78HygieneEvaluationResult;
        cloudEvent: ReturnType<typeof buildCloudEvent>;
        latencyMs: number;
      }
    | R26Ses2FallbackEnvelope
  > {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);

    if (this.resilience.isTenantDegraded(tenantId)) {
      return buildSes2FallbackEnvelope(
        F78_FEATURE_CODE,
        30,
        'AI Revenue-Ops Pipeline Hygiene Bot is in tenant-scoped degraded mode; pending rep digest preserved.',
      );
    }

    try {
      const { signingSecret } = this.envService.getValidatedConfig();
      const evaluation = evaluatePipelineHygieneRun(
        tenantId,
        input,
        signingSecret,
      );

      const stage =
        evaluation.applyMode === 'DIGEST_PROPOSAL_ONLY'
          ? 'DIGEST_PROPOSAL_GENERATED'
          : evaluation.applyMode === 'HITL_APPROVED_APPLY'
            ? 'HITL_APPROVED_APPLIED'
            : 'LOW_IMPACT_AUTO_APPLIED';

      const status: R26StateStatus =
        evaluation.applyMode === 'DIGEST_PROPOSAL_ONLY'
          ? 'ACTIVE'
          : 'COMPLETED';

      const upsert = await this.repository.createIdempotent(F78_FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status,
        stage,
        unitsConsumed: Math.max(1, input.proposedUpdates.length),
        payloadJson: {
          input,
          evaluation,
        },
      });

      this.resilience.recordSuccess(tenantId);
      const latencyMs = Number((performance.now() - start).toFixed(3));
      const cloudEvent = buildCloudEvent({
        eventType: F78_EVENT_TYPE,
        source: `urn:meridian:r26:${F78_FEATURE_CODE.toLowerCase()}`,
        subject: upsert.record.id,
        data: {
          action: 'CREATED',
          tenantId,
          id: upsert.record.id,
          pipelineSegment: evaluation.pipelineSegment,
          applyMode: evaluation.applyMode,
          projectedHygienePct: evaluation.projectedHygienePct,
          meetsNinetyFivePctTarget: evaluation.meetsNinetyFivePctTarget,
          approvedUpdateCount: evaluation.approvedUpdateCount,
          pendingDigestCount: evaluation.pendingDigestCount,
          auditDigestSha256: evaluation.auditDigestSha256,
        },
      });
      this.cloudEventBus?.publish(F78_FEATURE_CODE, cloudEvent);

      return {
        ...upsert,
        evaluation,
        cloudEvent,
        latencyMs,
      };
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() >= 500) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
  }

  public async listHygieneRuns(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      F78_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F78_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
      total: items.length,
      items,
    };
  }

  public async getHygieneRun(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F78_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F78_FEATURE_CODE} hygiene run ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F78_FEATURE_CODE,
      tenantId,
      id,
    );
    return {
      feature: F78_FEATURE_CODE,
      record,
      checkpoints,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async updateHygieneRun(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateHygieneRunInput,
  ) {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const existing = await this.repository.findById(
      F78_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException(
        `${F78_FEATURE_CODE} hygiene run ${id} not found`,
      );
    }

    const existingInput = (existing.payloadJson.input ??
      {}) as CreateHygieneRunInput;

    const mergedInput: CreateHygieneRunInput = {
      ...existingInput,
      cronSchedule: input.cronSchedule ?? existingInput.cronSchedule,
      targetHygieneScorePct:
        input.targetHygieneScorePct ?? existingInput.targetHygieneScorePct,
      totalDealsAudited:
        input.totalDealsAudited ?? existingInput.totalDealsAudited,
      staleDealsDetected:
        input.staleDealsDetected ?? existingInput.staleDealsDetected,
      proposedUpdates: input.proposedUpdates ?? existingInput.proposedUpdates,
      applyMode: input.applyMode ?? existingInput.applyMode,
      repDigestApprovedBy:
        input.repDigestApprovedBy ?? existingInput.repDigestApprovedBy,
      repDigestApprovalSignature:
        input.repDigestApprovalSignature ??
        existingInput.repDigestApprovalSignature,
      r38RulePackVersion:
        input.r38RulePackVersion ?? existingInput.r38RulePackVersion,
    };

    const { signingSecret } = this.envService.getValidatedConfig();
    const evaluation = evaluatePipelineHygieneRun(
      tenantId,
      mergedInput,
      signingSecret,
    );

    const nextStatus: R26StateStatus =
      input.status ??
      (evaluation.applyMode === 'HITL_APPROVED_APPLY'
        ? 'COMPLETED'
        : existing.status);

    const stage =
      evaluation.applyMode === 'HITL_APPROVED_APPLY'
        ? 'HITL_APPROVED_APPLIED'
        : 'HYGIENE_RUN_UPDATED';

    const updated = await this.repository.updateOptimistic(F78_FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      stage,
      unitsConsumed: 1,
      payloadJson: {
        input: mergedInput,
        evaluation,
      },
    });

    const cloudEvent = buildCloudEvent({
      eventType: F78_EVENT_TYPE,
      source: `urn:meridian:r26:${F78_FEATURE_CODE.toLowerCase()}`,
      subject: updated.id,
      data: {
        action: 'UPDATED',
        tenantId,
        id: updated.id,
        version: updated.version,
        applyMode: evaluation.applyMode,
        projectedHygienePct: evaluation.projectedHygienePct,
        approvedUpdateCount: evaluation.approvedUpdateCount,
        pendingDigestCount: evaluation.pendingDigestCount,
        repDigestApprovedBy: evaluation.repDigestApprovedBy,
        auditDigestSha256: evaluation.auditDigestSha256,
      },
    });
    this.cloudEventBus?.publish(F78_FEATURE_CODE, cloudEvent);

    const latencyMs = Number((performance.now() - start).toFixed(3));
    return {
      feature: F78_FEATURE_CODE,
      record: updated,
      evaluation,
      cloudEvent,
      latencyMs,
    };
  }

  public async deleteHygieneRun(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.repository.deleteCascading(
      F78_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );

    const cloudEvent = buildCloudEvent({
      eventType: F78_EVENT_TYPE,
      source: `urn:meridian:r26:${F78_FEATURE_CODE.toLowerCase()}`,
      subject: id,
      data: {
        action: 'DELETED',
        tenantId,
        id,
        checkpointsRemoved: result.checkpointsRemoved,
      },
    });
    this.cloudEventBus?.publish(F78_FEATURE_CODE, cloudEvent);

    return result;
  }

  public async streamHygieneRun(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F78_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F78_FEATURE_CODE} hygiene run ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F78_FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: cp.id,
        event: 'pipeline_hygiene_checkpoint',
        data: {
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
          createdAt: cp.createdAt,
        },
      })),
    );
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.repository.getUsageSummary(
      F78_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F78_FEATURE_CODE,
      tenantId,
      ...summary,
    };
  }
}
