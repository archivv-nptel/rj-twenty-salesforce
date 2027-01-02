import { verifyOutcome } from './trusted-outcome';
import {
  ConflictException,
  Inject,
  BadRequestException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F63_EVENT_TYPE,
  F63_FEATURE_CODE,
  type AbVariantInput,
  type CreateOutboundAbTestInput,
  type UpdateOutboundAbTestInput,
} from 'src/engine/core-modules/r26-prod/batch13/f63-outbound-ab-testing/f63-outbound-ab-testing.schema';
import { TypeOrmR26Batch13StateRepository } from 'src/engine/core-modules/r26-prod/batch13/repositories/r26-batch13-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
const FEATURE_CODE = F63_FEATURE_CODE;

export type VariantComparisonStats = {
  controlVariantId: string;
  challengerVariantId: string;
  sampleComplete: boolean;
  controlRate: number;
  challengerRate: number;
  absoluteLift: number;
  relativeLiftPct: number | null;
  pooledRate: number;
  standardError: number;
  zScore: number;
  pValue: number;
  statisticallySignificant: boolean;
  winnerVariantId: string | null;
};

export type SeatDomainAssignment = {
  email: string;
  normalizedDomain: string;
  assignedVariantId: string;
};

export type OutboundAbTestEvaluation = {
  sampleSizePerArm: number;
  experimentName: string;
  metric: 'reply_rate' | 'win_rate';
  significanceLevel: number;
  normalizedDomain: string;
  clusterHashSha256: string;
  clusterBucket: number;
  assignedVariantId: string;
  assignedVariantLabel: string;
  seatAssignments: SeatDomainAssignment[];
  accountBleedDetected: boolean;
  totalWeight: number;
  variants: Array<
    AbVariantInput & {
      conversionRate: number;
      normalizedWeightPct: number;
    }
  >;
  controlVariantId: string;
  comparisons: VariantComparisonStats[];
  primaryComparison: VariantComparisonStats;
  experimentDigestSha256: string;
  attestationHmac: string;
};

function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * absX);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const poly = ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t;
  return sign * (1 - poly * Math.exp(-absX * absX));
}

function normalCdf(z: number): number {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

export function normalizeAccountDomain(raw: string): string {
  let value = raw.trim().toLowerCase();
  if (value.includes('@') && !value.includes('://')) {
    if (!/^[^@\s/]+@[^@\s/]+$/.test(value)) {
      throw new BadRequestException('Invalid seat');
    }
    value = value.slice(value.indexOf('@') + 1);
  }
  let url: URL;
  try {
    url = new URL(value.includes('://') ? value : 'https://' + value);
  } catch {
    throw new BadRequestException('Invalid account host');
  }
  const domain = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    domain.length > 253 ||
    !domain.includes('.') ||
    domain
      .split('.')
      .some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    /^\d+$/.test(domain.split('.').pop() ?? '')
  ) {
    throw new BadRequestException('Invalid account host');
  }
  return domain;
}

export function computeTwoProportionZTest(params: {
  controlVariantId: string;
  sampleSizePerArm?: number;
  controlSent: number;
  controlConversions: number;
  challengerVariantId: string;
  challengerSent: number;
  challengerConversions: number;
  significanceLevel: number;
}): VariantComparisonStats {
  const controlRate =
    params.controlSent > 0 ? params.controlConversions / params.controlSent : 0;
  const challengerRate =
    params.challengerSent > 0
      ? params.challengerConversions / params.challengerSent
      : 0;
  const absoluteLift = challengerRate - controlRate;
  const relativeLiftPct =
    controlRate > 0
      ? ((challengerRate - controlRate) / controlRate) * 100
      : null;

  const totalSent = params.controlSent + params.challengerSent;
  const totalConversions =
    params.controlConversions + params.challengerConversions;
  const pooledRate = totalSent > 0 ? totalConversions / totalSent : 0;

  let standardError = 0;
  let zScore = 0;
  let pValue = 1;

  if (
    params.controlSent > 0 &&
    params.challengerSent > 0 &&
    pooledRate > 0 &&
    pooledRate < 1
  ) {
    standardError = Math.sqrt(
      pooledRate *
        (1 - pooledRate) *
        (1 / params.controlSent + 1 / params.challengerSent),
    );
    if (standardError > 0) {
      zScore = (challengerRate - controlRate) / standardError;
      pValue = Math.max(0, Math.min(1, 2 * (1 - normalCdf(Math.abs(zScore)))));
    }
  }

  const target = params.sampleSizePerArm ?? 500;
  const sampleComplete =
    params.controlSent === target && params.challengerSent === target;
  const enoughOutcomes =
    Math.min(
      params.controlConversions,
      params.challengerConversions,
      params.controlSent - params.controlConversions,
      params.challengerSent - params.challengerConversions,
    ) >= 5;
  const statisticallySignificant =
    sampleComplete && enoughOutcomes && pValue < params.significanceLevel;
  let winnerVariantId: string | null = null;
  if (statisticallySignificant) {
    winnerVariantId =
      challengerRate > controlRate
        ? params.challengerVariantId
        : challengerRate < controlRate
          ? params.controlVariantId
          : null;
  }

  return {
    controlVariantId: params.controlVariantId,
    challengerVariantId: params.challengerVariantId,
    sampleComplete,
    controlRate: Number(controlRate.toFixed(6)),
    challengerRate: Number(challengerRate.toFixed(6)),
    absoluteLift: Number(absoluteLift.toFixed(6)),
    relativeLiftPct:
      relativeLiftPct === null ? null : Number(relativeLiftPct.toFixed(2)),
    pooledRate: Number(pooledRate.toFixed(6)),
    standardError: Number(standardError.toFixed(6)),
    zScore: Number(zScore.toFixed(4)),
    pValue: Number(pValue.toFixed(6)),
    statisticallySignificant,
    winnerVariantId,
  };
}

export function assignDomainToVariant(params: {
  tenantId: string;
  experimentName: string;
  normalizedDomain: string;
  variants: readonly AbVariantInput[];
  totalWeight: number;
}): {
  clusterHashSha256: string;
  clusterBucket: number;
  assignedVariant: AbVariantInput;
} {
  const clusterHashSha256 = createHash('sha256')
    .update(
      `${params.tenantId}:${params.experimentName}:${params.normalizedDomain}`,
      'utf8',
    )
    .digest('hex');

  const bucketInt = Number.parseInt(clusterHashSha256.slice(0, 8), 16);
  const clusterBucket = (bucketInt / 0x1_0000_0000) * params.totalWeight;

  let cumulative = 0;
  let assignedVariant = params.variants[params.variants.length - 1];
  for (const variant of params.variants) {
    cumulative += variant.weight;
    if (clusterBucket < cumulative) {
      assignedVariant = variant;
      break;
    }
  }

  return { clusterHashSha256, clusterBucket, assignedVariant };
}

export function evaluateOutboundAbTest(params: {
  tenantId: string;
  experimentName: string;
  metric: 'reply_rate' | 'win_rate';
  significanceLevel: number;
  sampleSizePerArm?: number;
  targetAccountDomain: string;
  targetSeatEmails?: readonly string[];
  variants: readonly AbVariantInput[];
  signingSecret: string;
}): OutboundAbTestEvaluation {
  if (params.variants.length < 2) {
    throw new BadRequestException({
      code: 'INSUFFICIENT_VARIANTS',
      message: 'A/B experiment requires at least 2 variants',
    });
  }

  const sampleSizePerArm = params.sampleSizePerArm ?? 500;
  if (
    params.variants.filter((variant) => variant.isControl).length !== 1 ||
    params.variants.some(
      (variant) => variant.weight <= 0 || variant.sent > sampleSizePerArm,
    )
  ) {
    throw new BadRequestException(
      'Require one control, positive weights and at most the planned exposures',
    );
  }
  const seenIds = new Set<string>();
  let totalWeight = 0;
  for (const variant of params.variants) {
    if (seenIds.has(variant.variantId)) {
      throw new BadRequestException({
        code: 'DUPLICATE_VARIANT_ID',
        message: `Duplicate variantId '${variant.variantId}' in experiment`,
      });
    }
    seenIds.add(variant.variantId);
    if (variant.conversions > variant.sent) {
      throw new BadRequestException({
        code: 'INVALID_CONVERSION_COUNT',
        message: `Variant '${variant.variantId}' conversions (${variant.conversions}) cannot exceed sent (${variant.sent})`,
      });
    }
    totalWeight += variant.weight;
  }

  if (totalWeight <= 0) {
    throw new BadRequestException({
      code: 'INVALID_VARIANT_WEIGHTS',
      message: 'Sum of variant weights must be strictly greater than 0',
    });
  }

  const normalizedDomain = normalizeAccountDomain(params.targetAccountDomain);
  const { clusterHashSha256, clusterBucket, assignedVariant } =
    assignDomainToVariant({
      tenantId: params.tenantId,
      experimentName: params.experimentName,
      normalizedDomain,
      variants: params.variants,
      totalWeight,
    });

  const seatAssignments: SeatDomainAssignment[] = (
    params.targetSeatEmails ?? []
  ).map((email) => {
    const seatDomain = normalizeAccountDomain(email);
    if (seatDomain !== normalizedDomain) {
      throw new BadRequestException('Seat outside the assigned account');
    }
    const assignment = assignDomainToVariant({
      tenantId: params.tenantId,
      experimentName: params.experimentName,
      normalizedDomain: seatDomain,
      variants: params.variants,
      totalWeight,
    });
    return {
      email: email.trim().toLowerCase(),
      normalizedDomain: seatDomain,
      assignedVariantId: assignment.assignedVariant.variantId,
    };
  });

  const domainToVariant = new Map<string, string>();
  domainToVariant.set(normalizedDomain, assignedVariant.variantId);
  let accountBleedDetected = false;
  for (const seat of seatAssignments) {
    const existing = domainToVariant.get(seat.normalizedDomain);
    if (existing && existing !== seat.assignedVariantId) {
      accountBleedDetected = true;
    }
    domainToVariant.set(seat.normalizedDomain, seat.assignedVariantId);
  }

  const control =
    params.variants.find((v) => v.isControl) ?? params.variants[0];
  const challengers = params.variants.filter(
    (v) => v.variantId !== control.variantId,
  );

  const comparisons = challengers.map((challenger) =>
    computeTwoProportionZTest({
      controlVariantId: control.variantId,
      controlSent: control.sent,
      controlConversions: control.conversions,
      challengerVariantId: challenger.variantId,
      challengerSent: challenger.sent,
      challengerConversions: challenger.conversions,
      sampleSizePerArm,
      significanceLevel: params.significanceLevel / challengers.length,
    }),
  );

  const enrichedVariants = params.variants.map((variant) => ({
    ...variant,
    conversionRate:
      variant.sent > 0
        ? Number((variant.conversions / variant.sent).toFixed(6))
        : 0,
    normalizedWeightPct: Number(
      ((variant.weight / totalWeight) * 100).toFixed(2),
    ),
  }));

  const canonical = JSON.stringify({
    sampleSizePerArm,
    experimentName: params.experimentName,
    metric: params.metric,
    significanceLevel: params.significanceLevel,
    normalizedDomain,
    clusterHashSha256,
    assignedVariantId: assignedVariant.variantId,
    variants: enrichedVariants.map((v) => ({
      variantId: v.variantId,
      weight: v.weight,
      sent: v.sent,
      conversions: v.conversions,
      isControl: v.isControl,
    })),
    comparisons,
  });

  const experimentDigestSha256 = createHash('sha256')
    .update(canonical, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `outbound-ab-test:${params.tenantId}:${params.experimentName}:${experimentDigestSha256}`,
  );

  return {
    sampleSizePerArm,
    experimentName: params.experimentName,
    metric: params.metric,
    significanceLevel: params.significanceLevel,
    normalizedDomain,
    clusterHashSha256,
    clusterBucket: Number(clusterBucket.toFixed(6)),
    assignedVariantId: assignedVariant.variantId,
    assignedVariantLabel: assignedVariant.label,
    seatAssignments,
    accountBleedDetected,
    totalWeight: Number(totalWeight.toFixed(4)),
    variants: enrichedVariants,
    controlVariantId: control.variantId,
    comparisons,
    primaryComparison: comparisons[0],
    experimentDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F63OutboundAbTestingService {
  constructor(
    @Inject(R26TenantResilienceGuard)
    private readonly resilience: R26TenantResilienceGuard,
    private readonly store: TypeOrmR26Batch13StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public async setTenantDegraded(
    tenantId: string,
    degraded: boolean,
  ): Promise<{ tenantId: string; degraded: boolean }> {
    await this.resilience.setTenantDegraded(tenantId, degraded);
    return { tenantId, degraded };
  }

  public async createExperiment(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateOutboundAbTestInput,
  ) {
    const startedAtMs = performance.now();
    await this.resilience.assertRateLimit(tenantId);

    if (await this.resilience.isTenantDegraded(tenantId)) {
      return {
        status: 'DEGRADED' as const,
        fallback: buildSes2FallbackEnvelope(
          'Outbound A/B testing engine in tenant degraded mode',
          startedAtMs,
        ),
        cacheControl: 'no-store' as const,
      };
    }

    const { signingSecret } = this.envService.getValidatedConfig();
    const evaluation = evaluateOutboundAbTest({
      tenantId,
      sampleSizePerArm: input.sampleSizePerArm,
      experimentName: input.experimentName,
      metric: input.metric,
      significanceLevel: input.significanceLevel,
      targetAccountDomain: input.targetAccountDomain,
      targetSeatEmails: input.targetSeatEmails,
      variants: input.variants,
      signingSecret,
    });

    const cloudEvent = buildCloudEvent({
      eventType: F63_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26/f63/outbound-ab-testing`,
      subject: evaluation.normalizedDomain,
      data: {
        experimentName: evaluation.experimentName,
        assignedVariantId: evaluation.assignedVariantId,
        statisticallySignificant:
          evaluation.primaryComparison.statisticallySignificant,
        experimentDigestSha256: evaluation.experimentDigestSha256,
      },
    });

    const payloadJson: Record<string, unknown> = {
      ...evaluation,
      cloudEvent,
    };

    try {
      const result = await this.store.createIdempotent(FEATURE_CODE, {
        requestPayload: { ...input },
        tenantId,
        idempotencyKey,
        actorId,
        status: 'ACTIVE',
        payloadJson,
        stage: 'EXPERIMENT_EVALUATED',
        unitsConsumed: input.variants.length,
      });
      await this.resilience.recordSuccess(tenantId);

      return {
        record: result.record,
        id: result.record.id,
        tenantId: result.record.tenantId,
        version: result.record.version,
        status: result.record.status,
        replayed: result.replayed,
        checkpointId: result.checkpointId,
        auditChecksum: result.record.auditChecksum,
        evaluation,
        cloudEvent,
        cacheControl: 'no-store' as const,
      };
    } catch (error) {
      if (!(error instanceof HttpException)) {
        await this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
  }

  public async listExperiments(
    tenantId: string,
    limit = 50,
  ): Promise<{ items: R26StateRow[]; count: number }> {
    await this.resilience.assertRateLimit(tenantId);
    const items = await this.store.listByTenant(FEATURE_CODE, tenantId, limit);
    return { items, count: items.length };
  }

  public async getExperiment(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow> {
    const record = await this.store.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} experiment ${id} not found for tenant`,
      });
    }
    return record;
  }

  public async ingest(
    tenantId: string,
    actorId: string,
    id: string,
    body: unknown,
    signature?: string,
  ) {
    const event = verifyOutcome(tenantId, id, body, signature);
    const row = await this.getExperiment(tenantId, id);
    const data = row.payloadJson;
    const domain = normalizeAccountDomain(event.domain);
    const seen = (data.outcomeIds ?? []) as string[];
    const key = event.source + ':' + event.eventId;
    if (seen.includes(key)) {
      return row;
    }
    if (
      event.action === 'won'
        ? data.metric !== 'win_rate' || event.source !== 'R25'
        : event.source !== 'R16' ||
          (event.action === 'reply' && data.metric !== 'reply_rate')
    ) {
      throw new ConflictException('Unexpected metric source');
    }
    const arms = data.variants as AbVariantInput[];
    const { assignedVariant } = assignDomainToVariant({
      tenantId,
      experimentName: String(data.experimentName),
      normalizedDomain: domain,
      variants: arms,
      totalWeight: arms.reduce((n, v) => n + v.weight, 0),
    });
    const marker =
      (event.action === 'sent' ? 'exposure:' : 'conversion:') + domain;
    if (
      seen.includes(marker) ||
      (event.action !== 'sent' && !seen.includes('exposure:' + domain))
    ) {
      throw new ConflictException('Duplicate or unexposed account');
    }
    const variants = arms.map((v) =>
      v !== assignedVariant
        ? v
        : {
            ...v,
            sent: v.sent + Number(event.action === 'sent'),
            conversions: v.conversions + Number(event.action !== 'sent'),
          },
    );
    return this.updateExperiment(
      tenantId,
      actorId,
      id,
      { expectedVersion: row.version, variants },
      [...seen, key, marker],
    );
  }
  public async updateExperiment(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateOutboundAbTestInput,
    outcomeIds?: string[],
  ): Promise<R26StateRow> {
    const existing = await this.getExperiment(tenantId, id);
    const prevPayload = existing.payloadJson as Record<string, unknown>;
    if (
      existing.version !== input.expectedVersion ||
      existing.status === 'COMPLETED'
    ) {
      throw new ConflictException('Stale or completed experiment');
    }
    const prior = prevPayload.variants as AbVariantInput[];
    if (prevPayload.outcomeIds && !outcomeIds && input.variants) {
      throw new ConflictException('Signed outcomes required');
    }
    const updatedArms = input.variants ?? prior;
    if (
      (input.targetAccountDomain !== undefined &&
        normalizeAccountDomain(input.targetAccountDomain) !==
          prevPayload.normalizedDomain) ||
      (input.experimentName !== undefined &&
        input.experimentName !== prevPayload.experimentName) ||
      (input.metric !== undefined && input.metric !== prevPayload.metric) ||
      (input.significanceLevel !== undefined &&
        input.significanceLevel !== prevPayload.significanceLevel) ||
      prior.length !== updatedArms.length
    ) {
      throw new ConflictException('Experiment design is locked');
    }
    for (const [index, variant] of updatedArms.entries()) {
      const old = prior[index];
      if (
        variant.variantId !== old.variantId ||
        variant.weight !== old.weight ||
        variant.isControl !== old.isControl ||
        variant.channel !== old.channel ||
        variant.subjectLine !== old.subjectLine ||
        variant.discountPct !== old.discountPct ||
        variant.offerPriceCents !== old.offerPriceCents ||
        variant.sent < old.sent ||
        variant.conversions < old.conversions
      ) {
        throw new ConflictException('Inconsistent exposure or arm change');
      }
    }
    if (
      input.status === 'COMPLETED' &&
      updatedArms.some((arm) => arm.sent !== prevPayload.sampleSizePerArm)
    ) {
      throw new ConflictException('Complete every arm before stopping');
    }

    const { signingSecret } = this.envService.getValidatedConfig();
    const shouldRecompute =
      input.experimentName !== undefined ||
      input.metric !== undefined ||
      input.significanceLevel !== undefined ||
      input.targetAccountDomain !== undefined ||
      input.targetSeatEmails !== undefined ||
      input.variants !== undefined;

    let nextPayload: Record<string, unknown> = { ...prevPayload };
    let unitsConsumed = 1;

    if (shouldRecompute) {
      const variants =
        input.variants ?? (prevPayload.variants as AbVariantInput[]);
      const evaluation = evaluateOutboundAbTest({
        tenantId,
        sampleSizePerArm: Number(prevPayload.sampleSizePerArm),
        experimentName:
          input.experimentName ?? (prevPayload.experimentName as string),
        metric:
          input.metric ?? (prevPayload.metric as 'reply_rate' | 'win_rate'),
        significanceLevel:
          input.significanceLevel ?? (prevPayload.significanceLevel as number),
        targetAccountDomain:
          input.targetAccountDomain ?? (prevPayload.normalizedDomain as string),
        targetSeatEmails:
          input.targetSeatEmails ??
          (
            (prevPayload.seatAssignments as
              | SeatDomainAssignment[]
              | undefined) ?? []
          ).map((s) => s.email),
        variants,
        signingSecret,
      });

      const cloudEvent = buildCloudEvent({
        eventType: F63_EVENT_TYPE,
        source: `/tenants/${tenantId}/r26/f63/outbound-ab-testing`,
        subject: evaluation.normalizedDomain,
        data: {
          experimentName: evaluation.experimentName,
          assignedVariantId: evaluation.assignedVariantId,
          statisticallySignificant:
            evaluation.primaryComparison.statisticallySignificant,
          experimentDigestSha256: evaluation.experimentDigestSha256,
        },
      });

      nextPayload = {
        ...evaluation,
        cloudEvent,
      };
      unitsConsumed = variants.length;
    }

    if (outcomeIds || prevPayload.outcomeIds) {
      nextPayload.outcomeIds = outcomeIds ?? prevPayload.outcomeIds;
    }
    const nextStatus: R26StateStatus = input.status ?? existing.status;

    return this.store.updateOptimistic(FEATURE_CODE, {
      tenantId,
      id,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payloadJson: nextPayload,
      stage: shouldRecompute ? 'EXPERIMENT_RECOMPUTED' : 'EXPERIMENT_UPDATED',
      actorId,
      unitsConsumed,
    });
  }

  public async deleteExperiment(
    tenantId: string,
    actorId: string,
    id: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    return this.store.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    await this.getExperiment(tenantId, id);
    const checkpoints = await this.store.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((ckpt) => ({
        id: String(ckpt.sequenceNo),
        event: ckpt.stage,
        data: {
          checkpointId: ckpt.id,
          parentStateId: ckpt.parentStateId,
          sequenceNo: ckpt.sequenceNo,
          stage: ckpt.stage,
          digestSha256: ckpt.digestSha256,
          metadataJson: ckpt.metadataJson,
          createdAt: ckpt.createdAt,
        },
      })),
    );
  }

  public async getUsageSummary(
    tenantId: string,
  ): Promise<{ totalUnits: number; totalEvents: number }> {
    return this.store.getUsageSummary(FEATURE_CODE, tenantId);
  }
}
