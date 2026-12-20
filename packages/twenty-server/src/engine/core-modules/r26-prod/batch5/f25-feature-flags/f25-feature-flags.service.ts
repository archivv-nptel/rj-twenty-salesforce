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
  F25_EVENT_TYPE,
  F25_LOCAL_EVAL_SLA_MS,
  type CreateFeatureFlagRolloutInput,
  type EvaluateFeatureFlagInput,
  type FlagVariant,
  type TargetingRule,
  type UpdateFeatureFlagRolloutInput,
} from 'src/engine/core-modules/r26-prod/batch5/f25-feature-flags/f25-feature-flags.schema';
import { TypeOrmR26Batch5StateRepository } from 'src/engine/core-modules/r26-prod/batch5/repositories/r26-batch5-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F25' as const;

export type FeatureFlagEvaluationResult = {
  flagKey: string;
  subjectKey: string;
  variantKey: string;
  bucketBps: number;
  reason:
    | 'KILL_SWITCH'
    | 'TARGETING_RULE'
    | 'ROLLOUT_GATE_FALLBACK'
    | 'WEIGHTED_BUCKET';
  matchedRuleId: string | null;
  evalLatencyMs: number;
  slaMet: boolean;
  assignmentDigestSha256: string;
};

export function validateVariantWeights(
  variants: readonly FlagVariant[],
  defaultVariant: string,
): void {
  const keys = new Set(variants.map((v) => v.key));
  if (!keys.has(defaultVariant)) {
    throw new BadRequestException({
      code: 'INVALID_DEFAULT_VARIANT',
      message: `defaultVariant '${defaultVariant}' must exist in variants`,
    });
  }
  const totalWeightBps = variants.reduce((sum, v) => sum + v.weightBps, 0);
  if (totalWeightBps !== 10_000) {
    throw new BadRequestException({
      code: 'INVALID_VARIANT_WEIGHTS',
      message: `Variant weightBps must sum to 10000 (got ${totalWeightBps})`,
    });
  }
}

export function computeStickyBucketBps(
  tenantId: string,
  flagKey: string,
  salt: string,
  subjectKey: string,
): number {
  const digest = createHash('sha256')
    .update(`${tenantId}::${flagKey}::${salt}::${subjectKey}`, 'utf8')
    .digest();
  return digest.readUInt32BE(0) % 10_000;
}

function matchesTargetingRule(
  rule: TargetingRule,
  attributes: Readonly<Record<string, string>>,
): boolean {
  const candidate = attributes[rule.attribute];
  if (typeof candidate !== 'string') {
    return false;
  }
  switch (rule.operator) {
    case 'eq':
      return typeof rule.value === 'string' && candidate === rule.value;
    case 'in':
      return Array.isArray(rule.value) && rule.value.includes(candidate);
    case 'startsWith':
      return typeof rule.value === 'string' && candidate.startsWith(rule.value);
  }
}

export function evaluateFeatureFlagAssignment(params: {
  tenantId: string;
  flagKey: string;
  salt: string;
  rolloutPercent: number;
  killSwitchActive: boolean;
  defaultVariant: string;
  variants: readonly FlagVariant[];
  targetingRules: readonly TargetingRule[];
  subjectKey: string;
  attributes: Readonly<Record<string, string>>;
  slaBudgetMs?: number;
}): FeatureFlagEvaluationResult {
  const startMs = performance.now();
  const bucketBps = computeStickyBucketBps(
    params.tenantId,
    params.flagKey,
    params.salt,
    params.subjectKey,
  );
  const slaBudgetMs = params.slaBudgetMs ?? F25_LOCAL_EVAL_SLA_MS;

  let variantKey = params.defaultVariant;
  let reason: FeatureFlagEvaluationResult['reason'] = 'WEIGHTED_BUCKET';
  let matchedRuleId: string | null = null;

  if (params.killSwitchActive) {
    variantKey = params.defaultVariant;
    reason = 'KILL_SWITCH';
  } else {
    const matchedRule = params.targetingRules.find((rule) =>
      matchesTargetingRule(rule, params.attributes),
    );
    if (matchedRule) {
      variantKey = matchedRule.variantKey;
      reason = 'TARGETING_RULE';
      matchedRuleId = matchedRule.id;
    } else {
      const rolloutThresholdBps = Math.round(params.rolloutPercent * 100);
      if (bucketBps >= rolloutThresholdBps) {
        variantKey = params.defaultVariant;
        reason = 'ROLLOUT_GATE_FALLBACK';
      } else {
        const variantBucket = computeStickyBucketBps(
          params.tenantId,
          `${params.flagKey}::variant`,
          params.salt,
          params.subjectKey,
        );
        let cumulative = 0;
        let selected = params.defaultVariant;
        for (const variant of params.variants) {
          cumulative += variant.weightBps;
          if (variantBucket < cumulative) {
            selected = variant.key;
            break;
          }
        }
        variantKey = selected;
        reason = 'WEIGHTED_BUCKET';
      }
    }
  }

  const evalLatencyMs = Number((performance.now() - startMs).toFixed(4));
  const assignmentDigestSha256 = createHash('sha256')
    .update(
      `${params.tenantId}:${params.flagKey}:${params.subjectKey}:${variantKey}:${bucketBps}`,
      'utf8',
    )
    .digest('hex');

  return {
    flagKey: params.flagKey,
    subjectKey: params.subjectKey,
    variantKey,
    bucketBps,
    reason,
    matchedRuleId,
    evalLatencyMs,
    slaMet: evalLatencyMs <= slaBudgetMs,
    assignmentDigestSha256,
  };
}

@Injectable()
export class R26F25FeatureFlagsService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch5StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public async createRolloutConfig(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateFeatureFlagRolloutInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    validateVariantWeights(input.variants, input.defaultVariant);

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const sampleEvaluation = input.sampleSubjectKey
      ? evaluateFeatureFlagAssignment({
          tenantId,
          flagKey: input.flagKey,
          salt: input.salt,
          rolloutPercent: input.rolloutPercent,
          killSwitchActive: input.killSwitchActive,
          defaultVariant: input.defaultVariant,
          variants: input.variants,
          targetingRules: input.targetingRules,
          subjectKey: input.sampleSubjectKey,
          attributes: input.sampleAttributes,
          slaBudgetMs: input.slaBudgetMs,
        })
      : null;

    const configSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${input.flagKey}:${input.environment}:${input.rolloutPercent}:${input.killSwitchActive}`,
    );

    const payloadJson: Record<string, unknown> = {
      flagKey: input.flagKey,
      environment: input.environment,
      salt: input.salt,
      rolloutPercent: input.rolloutPercent,
      killSwitchActive: input.killSwitchActive,
      defaultVariant: input.defaultVariant,
      variants: input.variants,
      targetingRules: input.targetingRules,
      slaBudgetMs: input.slaBudgetMs,
      sampleEvaluation,
      configSignatureHmac,
      degradedFallback: isDegraded,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        stage: isDegraded ? 'DEGRADED_FALLBACK' : 'FLAG_ROLLOUT_ACTIVE',
        unitsConsumed: 1,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F25_EVENT_TYPE,
      source: '/api/v2/r26/f25/feature-flags',
      subject: result.record.id,
      data: {
        tenantId,
        flagKey: input.flagKey,
        rolloutPercent: input.rolloutPercent,
        killSwitchActive: input.killSwitchActive,
        replayed: result.replayed,
      },
    });

    const serverLatencyMs = Number((performance.now() - startMs).toFixed(3));
    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      sampleEvaluation,
      configSignatureHmac,
      event,
      serverLatencyMs,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F25 serving cached default variant in degraded mode',
              startMs,
            ),
          }
        : {}),
    };
  }

  public async evaluateFlag(tenantId: string, input: EvaluateFeatureFlagInput) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const record = await this.repository.findById(
      FEATURE_CODE,
      tenantId,
      input.flagId,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F25 flag config ${input.flagId} not found`,
      });
    }

    const payload = record.payloadJson;
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const evaluation = evaluateFeatureFlagAssignment({
      tenantId,
      flagKey: String(payload.flagKey ?? ''),
      salt: String(payload.salt ?? 'r26-f25-salt-v1'),
      rolloutPercent: Number(payload.rolloutPercent ?? 0),
      killSwitchActive: isDegraded || Boolean(payload.killSwitchActive),
      defaultVariant: String(payload.defaultVariant ?? 'control'),
      variants: (payload.variants as FlagVariant[]) ?? [],
      targetingRules: (payload.targetingRules as TargetingRule[]) ?? [],
      subjectKey: input.subjectKey,
      attributes: input.attributes,
      slaBudgetMs: Number(payload.slaBudgetMs ?? F25_LOCAL_EVAL_SLA_MS),
    });

    return {
      feature: FEATURE_CODE,
      flagId: record.id,
      version: record.version,
      evaluation,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F25 degraded mode forced kill-switch default variant',
              startMs,
            ),
          }
        : {}),
    };
  }

  public async getRolloutConfig(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F25 flag config ${id} not found`,
      });
    }
    return record;
  }

  public async listRolloutConfigs(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async updateRolloutConfig(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateFeatureFlagRolloutInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getRolloutConfig(tenantId, id);
    const prev = existing.payloadJson;

    const nextVariants =
      input.variants ?? (prev.variants as FlagVariant[]) ?? [];
    const nextDefaultVariant =
      input.defaultVariant ?? String(prev.defaultVariant ?? 'control');
    validateVariantWeights(nextVariants, nextDefaultVariant);

    const nextRolloutPercent =
      input.rolloutPercent ?? Number(prev.rolloutPercent ?? 0);
    const nextKillSwitch =
      input.killSwitchActive ?? Boolean(prev.killSwitchActive ?? false);

    const configSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${String(prev.flagKey ?? '')}:${String(prev.environment ?? 'production')}:${nextRolloutPercent}:${nextKillSwitch}`,
    );

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: nextKillSwitch ? 'KILL_SWITCH_ENGAGED' : 'ROLLOUT_UPDATED',
      payloadJson: {
        ...prev,
        rolloutPercent: nextRolloutPercent,
        killSwitchActive: nextKillSwitch,
        defaultVariant: nextDefaultVariant,
        variants: nextVariants,
        targetingRules: input.targetingRules ?? prev.targetingRules ?? [],
        configSignatureHmac,
      },
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      event: buildCloudEvent({
        eventType: F25_EVENT_TYPE,
        source: '/api/v2/r26/f25/feature-flags',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          rolloutPercent: nextRolloutPercent,
          killSwitchActive: nextKillSwitch,
        },
      }),
    };
  }

  public async deleteRolloutConfig(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getRolloutConfig(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F25_EVENT_TYPE,
        data: {
          checkpointId: cp.id,
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
        },
      })),
    );
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.getUsageSummary(FEATURE_CODE, tenantId);
  }
}
