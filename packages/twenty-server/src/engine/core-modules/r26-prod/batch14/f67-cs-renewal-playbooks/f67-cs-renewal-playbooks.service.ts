import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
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
  F67_ALIAS_ROUTE,
  F67_EVENT_TYPE,
  F67_FEATURE_CODE,
  type CreateCsRenewalPlaybookInput,
  type HealthBand,
  type PlaybookType,
  type UpdateCsRenewalPlaybookInput,
} from 'src/engine/core-modules/r26-prod/batch14/f67-cs-renewal-playbooks/f67-cs-renewal-playbooks.schema';
import { TypeOrmR26Batch14StateRepository } from 'src/engine/core-modules/r26-prod/batch14/repositories/r26-batch14-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export type R03PlaybookTrigger = {
  triggerId: string;
  playbookType: PlaybookType;
  channel: 'R03_AUTOMATION';
  priority: 'P0' | 'P1' | 'P2' | 'P3';
  ownerRole: string;
  rationale: string;
  dueInDays: number;
};

export type QbrRiskBrief = {
  headline: string;
  riskLevel: HealthBand;
  keyRisks: string[];
  recommendedActions: string[];
  renewalArrUsd: number;
  daysToRenewal: number;
};

export type CsRenewalPlaybookEvaluation = {
  accountId: string;
  accountName: string;
  contractId: string;
  daysToRenewal: number;
  renewalArrUsd: number;
  sharedAclRoles: string[];
  playbooksEngaged: boolean;
  compositeHealthIndex: number;
  healthBand: HealthBand;
  normalizedNpsScore: number;
  signalBreakdown: {
    r21SupportHealthScore: number;
    r07ProductUsageScore: number;
    featureAdoptionPct: number;
    execSponsorEngagementScore: number;
    npsScore: number;
    normalizedNpsScore: number;
  };
  weakSignalCount: number;
  alertNoiseSuppressed: boolean;
  r03Triggers: R03PlaybookTrigger[];
  qbrRiskBrief: QbrRiskBrief;
  projectedNrrLiftPct: number;
  healthDigestSha256: string;
  attestationHmac: string;
};

function resolveHealthBand(compositeHealthIndex: number): HealthBand {
  if (compositeHealthIndex >= 75) {
    return 'HEALTHY';
  }
  if (compositeHealthIndex >= 55) {
    return 'WATCH';
  }
  if (compositeHealthIndex >= 35) {
    return 'AT_RISK';
  }
  return 'CRITICAL';
}

export function evaluateCsRenewalPlaybook(
  tenantId: string,
  input: CreateCsRenewalPlaybookInput,
  signingSecret: string,
): CsRenewalPlaybookEvaluation {
  const normalizedNpsScore = Number(
    Math.max(0, Math.min(100, (input.npsScore + 100) / 2)).toFixed(2),
  );

  const rawComposite =
    input.r21SupportHealthScore * 0.25 +
    input.r07ProductUsageScore * 0.25 +
    input.featureAdoptionPct * 0.2 +
    input.execSponsorEngagementScore * 0.15 +
    normalizedNpsScore * 0.15;

  const compositeHealthIndex = Number(
    Math.max(0, Math.min(100, rawComposite)).toFixed(2),
  );
  const healthBand = resolveHealthBand(compositeHealthIndex);

  const signals = [
    input.r21SupportHealthScore,
    input.r07ProductUsageScore,
    input.featureAdoptionPct,
    input.execSponsorEngagementScore,
    normalizedNpsScore,
  ];
  const weakSignalCount = signals.filter((score) => score < 50).length;
  const alertNoiseSuppressed =
    weakSignalCount === 1 && compositeHealthIndex >= 60;

  const r03Triggers: R03PlaybookTrigger[] = [];
  const keyRisks: string[] = [];
  const recommendedActions: string[] = [];

  if (input.r21SupportHealthScore < 50) {
    keyRisks.push(
      `Elevated R21 support friction (score ${input.r21SupportHealthScore})`,
    );
  }
  if (input.r07ProductUsageScore < 50) {
    keyRisks.push(
      `Softening R07 product usage (score ${input.r07ProductUsageScore})`,
    );
  }
  if (input.featureAdoptionPct < 50) {
    keyRisks.push(`Low feature adoption (${input.featureAdoptionPct}%)`);
  }
  if (input.execSponsorEngagementScore < 50) {
    keyRisks.push(
      `Weak executive sponsor engagement (score ${input.execSponsorEngagementScore})`,
    );
  }
  if (normalizedNpsScore < 50) {
    keyRisks.push(`Negative NPS sentiment (NPS ${input.npsScore})`);
  }

  if (compositeHealthIndex < 45) {
    r03Triggers.push({
      triggerId: `r03-war-room-${input.contractId}`,
      playbookType: 'CHURN_SAVE_WAR_ROOM',
      channel: 'R03_AUTOMATION',
      priority: 'P0',
      ownerRole: 'CS_VP_AND_AE',
      rationale: `Composite health ${compositeHealthIndex} below 45 threshold with ${input.daysToRenewal} days to renewal`,
      dueInDays: Math.min(2, Math.max(1, input.daysToRenewal)),
    });
    recommendedActions.push(
      'Convene cross-functional CS/AE churn-save war room within 48 hours',
    );
  }

  if (compositeHealthIndex < 65 || input.execSponsorEngagementScore < 50) {
    r03Triggers.push({
      triggerId: `r03-exec-sponsor-${input.contractId}`,
      playbookType: 'EXEC_SPONSOR_OUTREACH',
      channel: 'R03_AUTOMATION',
      priority: 'P1',
      ownerRole: 'EXECUTIVE_SPONSOR',
      rationale: `Exec engagement ${input.execSponsorEngagementScore} / composite ${compositeHealthIndex} requires executive alignment`,
      dueInDays: Math.min(5, Math.max(1, input.daysToRenewal)),
    });
    recommendedActions.push(
      'Launch R03 executive sponsor outreach sequence with ROI summary',
    );
  }

  if (input.daysToRenewal <= 120 && compositeHealthIndex < 75) {
    r03Triggers.push({
      triggerId: `r03-qbr-risk-${input.contractId}`,
      playbookType: 'QBR_RISK_BRIEF',
      channel: 'R03_AUTOMATION',
      priority: 'P1',
      ownerRole: 'CSM',
      rationale: `Renewal window (${input.daysToRenewal}d) with ${healthBand} health band requires QBR risk brief`,
      dueInDays: Math.min(10, Math.max(1, input.daysToRenewal)),
    });
    recommendedActions.push(
      'Deliver QBR risk brief covering support SLA fixes and adoption plan',
    );
  }

  if (compositeHealthIndex >= 75 && input.featureAdoptionPct >= 65) {
    r03Triggers.push({
      triggerId: `r03-expansion-${input.contractId}`,
      playbookType: 'EXPANSION_WORKSHOP',
      channel: 'R03_AUTOMATION',
      priority: 'P2',
      ownerRole: 'ACCOUNT_EXECUTIVE',
      rationale: `Healthy account (${compositeHealthIndex}) with strong adoption (${input.featureAdoptionPct}%) qualified for expansion`,
      dueInDays: Math.min(21, Math.max(3, input.daysToRenewal)),
    });
    recommendedActions.push(
      'Schedule CS/AE joint expansion workshop for multi-year or tier uplift',
    );
  }

  if (r03Triggers.length === 0) {
    r03Triggers.push({
      triggerId: `r03-healthy-track-${input.contractId}`,
      playbookType: 'HEALTHY_RENEWAL_TRACK',
      channel: 'R03_AUTOMATION',
      priority: 'P3',
      ownerRole: 'CSM',
      rationale: `Stable composite health (${compositeHealthIndex}); maintain standard renewal cadence`,
      dueInDays: Math.min(30, Math.max(7, input.daysToRenewal)),
    });
    recommendedActions.push(
      'Continue standard renewal timeline and periodic health check-ins',
    );
  }

  const projectedNrrLiftPct = input.playbooksEngaged
    ? Number(
        (
          6 +
          Math.min(
            6,
            r03Triggers.length * 1.2 + (compositeHealthIndex >= 75 ? 1.5 : 0),
          )
        ).toFixed(1),
      )
    : 0;

  const accountName = input.accountName ?? input.accountId;
  const qbrRiskBrief: QbrRiskBrief = {
    headline: `${accountName}: ${healthBand} (${compositeHealthIndex}/100) — $${input.renewalArrUsd.toLocaleString('en-US')} ARR renewing in ${input.daysToRenewal}d`,
    riskLevel: healthBand,
    keyRisks:
      keyRisks.length > 0
        ? keyRisks
        : ['No acute risk signals detected across R21/R07/adoption/NPS'],
    recommendedActions,
    renewalArrUsd: input.renewalArrUsd,
    daysToRenewal: input.daysToRenewal,
  };

  const healthDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        tenantId,
        accountId: input.accountId,
        contractId: input.contractId,
        daysToRenewal: input.daysToRenewal,
        renewalArrUsd: input.renewalArrUsd,
        compositeHealthIndex,
        healthBand,
        alertNoiseSuppressed,
        projectedNrrLiftPct,
        r03Triggers: r03Triggers.map((t) => ({
          triggerId: t.triggerId,
          playbookType: t.playbookType,
          priority: t.priority,
        })),
      }),
      'utf8',
    )
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    signingSecret,
    `${F67_FEATURE_CODE}:${tenantId}:${healthDigestSha256}`,
  );

  return {
    accountId: input.accountId,
    accountName,
    contractId: input.contractId,
    daysToRenewal: input.daysToRenewal,
    renewalArrUsd: input.renewalArrUsd,
    sharedAclRoles: [...input.sharedAclRoles],
    playbooksEngaged: input.playbooksEngaged,
    compositeHealthIndex,
    healthBand,
    normalizedNpsScore,
    signalBreakdown: {
      r21SupportHealthScore: input.r21SupportHealthScore,
      r07ProductUsageScore: input.r07ProductUsageScore,
      featureAdoptionPct: input.featureAdoptionPct,
      execSponsorEngagementScore: input.execSponsorEngagementScore,
      npsScore: input.npsScore,
      normalizedNpsScore,
    },
    weakSignalCount,
    alertNoiseSuppressed,
    r03Triggers,
    qbrRiskBrief,
    projectedNrrLiftPct,
    healthDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F67CsRenewalPlaybooksService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch14StateRepository)
    private readonly store: TypeOrmR26Batch14StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F67_FEATURE_CODE,
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createRenewalPlaybook(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateCsRenewalPlaybookInput,
  ): Promise<{
    feature: typeof F67_FEATURE_CODE;
    replayed: boolean;
    record: R26StateRow;
    evaluation: CsRenewalPlaybookEvaluation;
    cloudEvent: ReturnType<typeof buildCloudEvent>;
    measuredLatencyMs: number;
    fallback?: R26Ses2FallbackEnvelope;
  }> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const evaluation = evaluateCsRenewalPlaybook(
      tenantId,
      input,
      signingSecret,
    );

    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'COMPLETED';
    const payloadJson: Record<string, unknown> = {
      ...input,
      evaluation,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(F67_FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_HEALTH_EVAL_LOCAL'
          : `PLAYBOOK_EVALUATED_${evaluation.healthBand}`,
        unitsConsumed: Math.max(1, evaluation.r03Triggers.length),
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
      eventType: F67_EVENT_TYPE,
      source: `/${F67_ALIAS_ROUTE}`,
      subject: record.id,
      data: {
        tenantId,
        accountId: evaluation.accountId,
        contractId: evaluation.contractId,
        compositeHealthIndex: evaluation.compositeHealthIndex,
        healthBand: evaluation.healthBand,
        alertNoiseSuppressed: evaluation.alertNoiseSuppressed,
        triggerCount: evaluation.r03Triggers.length,
        projectedNrrLiftPct: evaluation.projectedNrrLiftPct,
        healthDigestSha256: evaluation.healthDigestSha256,
        replayed,
      },
    });

    if (isDegraded) {
      return {
        feature: F67_FEATURE_CODE,
        replayed,
        record,
        evaluation,
        cloudEvent,
        measuredLatencyMs,
        fallback: buildSes2FallbackEnvelope(
          'R21/R07/R03 upstream signals degraded; evaluated health timeline locally',
          startMs,
        ),
      };
    }

    return {
      feature: F67_FEATURE_CODE,
      replayed,
      record,
      evaluation,
      cloudEvent,
      measuredLatencyMs,
    };
  }

  public async listRenewalPlaybooks(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    try {
      const items = await this.store.listByTenant(F67_FEATURE_CODE, tenantId);
      return {
        feature: F67_FEATURE_CODE,
        tenantId,
        count: items.length,
        items,
      };
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
  }

  public async getRenewalPlaybook(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    let record: R26StateRow | null;
    try {
      record = await this.store.findById(F67_FEATURE_CODE, tenantId, id);
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
    if (!record) {
      throw new NotFoundException(`Renewal playbook '${id}' not found`);
    }
    return { feature: F67_FEATURE_CODE, record };
  }

  public async streamRenewalPlaybook(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F67_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Renewal playbook '${id}' not found`);
    }
    const checkpoints = await this.store.listCheckpoints(
      F67_FEATURE_CODE,
      tenantId,
      id,
    );
    const events = checkpoints.map((cp) => ({
      id: cp.id,
      event: cp.stage,
      data: {
        feature: F67_FEATURE_CODE,
        stateId: id,
        digestSha256: cp.digestSha256,
        createdAt: cp.createdAt.toISOString(),
      },
    }));
    return formatSseStream(events);
  }

  public async updateRenewalPlaybook(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateCsRenewalPlaybookInput,
  ) {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.store.findById(F67_FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException(`Renewal playbook '${id}' not found`);
    }

    const prev =
      existing.payloadJson as unknown as CreateCsRenewalPlaybookInput;
    const merged: CreateCsRenewalPlaybookInput = {
      accountId: prev.accountId,
      accountName: input.accountName ?? prev.accountName,
      contractId: prev.contractId,
      renewalDateIso: input.renewalDateIso ?? prev.renewalDateIso,
      daysToRenewal: input.daysToRenewal ?? prev.daysToRenewal,
      renewalArrUsd: input.renewalArrUsd ?? prev.renewalArrUsd,
      r21SupportHealthScore:
        input.r21SupportHealthScore ?? prev.r21SupportHealthScore,
      r07ProductUsageScore:
        input.r07ProductUsageScore ?? prev.r07ProductUsageScore,
      featureAdoptionPct: input.featureAdoptionPct ?? prev.featureAdoptionPct,
      execSponsorEngagementScore:
        input.execSponsorEngagementScore ?? prev.execSponsorEngagementScore,
      npsScore: input.npsScore ?? prev.npsScore,
      sharedAclRoles: input.sharedAclRoles ?? prev.sharedAclRoles,
      playbooksEngaged: input.playbooksEngaged ?? prev.playbooksEngaged,
      timelineNotes: input.timelineNotes ?? prev.timelineNotes ?? [],
    };

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const evaluation = evaluateCsRenewalPlaybook(
      tenantId,
      merged,
      signingSecret,
    );

    let updated: R26StateRow;
    try {
      updated = await this.store.updateOptimistic(F67_FEATURE_CODE, {
        tenantId,
        id,
        expectedVersion: input.expectedVersion,
        status: input.status ?? (isDegraded ? 'DEGRADED' : 'COMPLETED'),
        payloadJson: {
          ...merged,
          evaluation,
          degradedFallbackUsed: isDegraded,
        },
        stage: `PLAYBOOK_REEVALUATED_${evaluation.healthBand}`,
        actorId,
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    return {
      feature: F67_FEATURE_CODE,
      record: updated,
      evaluation,
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async deleteRenewalPlaybook(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    try {
      const result = await this.store.deleteCascading(
        F67_FEATURE_CODE,
        tenantId,
        id,
        actorId,
      );
      return {
        feature: F67_FEATURE_CODE,
        ...result,
      };
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.store.getUsageSummary(
      F67_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F67_FEATURE_CODE,
      tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
  }
}
