import {
  HttpException,
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
  verifyHmacSha256,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F20_EVENT_TYPE,
  type CreateBillingEntitlementInput,
  type UpdateBillingEntitlementInput,
} from 'src/engine/core-modules/r26-prod/batch4/f20-billing-entitlements/f20-billing-entitlements.schema';
import { TypeOrmR26Batch4StateRepository } from 'src/engine/core-modules/r26-prod/batch4/repositories/r26-batch4-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F20' as const;

export type BillingEntitlementDecision =
  | 'ALLOWED'
  | 'WARN_OVERAGE'
  | 'BLOCKED_HARD_CAP';

export type WindowedUsageCalculation = {
  includedUnits: number;
  consumedUnits: number;
  overageUnits: number;
  basePriceCents: number;
  overageTotalCents: number;
  totalInvoiceCents: number;
  utilizationPercent: number;
  decision: BillingEntitlementDecision;
};

export function evaluateWindowedEntitlement(params: {
  includedUnits: number;
  consumedUnits: number;
  hardCapUnits?: number;
  basePriceCents: number;
  overageUnitPriceCents: number;
}): WindowedUsageCalculation {
  const overageUnits = Math.max(0, params.consumedUnits - params.includedUnits);
  const overageTotalCents = overageUnits * params.overageUnitPriceCents;
  const totalInvoiceCents = params.basePriceCents + overageTotalCents;
  const utilizationPercent =
    params.includedUnits > 0
      ? Number(((params.consumedUnits / params.includedUnits) * 100).toFixed(2))
      : params.consumedUnits > 0
        ? 100
        : 0;

  let decision: BillingEntitlementDecision = 'ALLOWED';
  if (
    typeof params.hardCapUnits === 'number' &&
    params.consumedUnits > params.hardCapUnits
  ) {
    decision = 'BLOCKED_HARD_CAP';
  } else if (overageUnits > 0) {
    decision = 'WARN_OVERAGE';
  }

  return {
    includedUnits: params.includedUnits,
    consumedUnits: params.consumedUnits,
    overageUnits,
    basePriceCents: params.basePriceCents,
    overageTotalCents,
    totalInvoiceCents,
    utilizationPercent,
    decision,
  };
}

@Injectable()
export class R26F20BillingEntitlementsService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch4StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  private getSigningSecret(): string {
    try {
      return this.envService.getValidatedConfig().signingSecret;
    } catch {
      throw new ServiceUnavailableException({
        code: 'SIGNING_SECRET_UNCONFIGURED',
        message:
          'Validated signing secret is required for R26-F20 billing verification',
      });
    }
  }

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public signStripeWebhook(payload: string): string {
    return computeHmacSha256(this.getSigningSecret(), payload);
  }

  public async recordEntitlementSnapshot(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateBillingEntitlementInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const signingSecret = this.getSigningSecret();

    let webhookVerified = false;
    if (input.stripeWebhookPayload || input.stripeWebhookSignature) {
      if (!input.stripeWebhookPayload || !input.stripeWebhookSignature) {
        throw new BadRequestException({
          code: 'STRIPE_WEBHOOK_SIGNATURE_INVALID',
          message:
            'Both stripeWebhookPayload and stripeWebhookSignature are required',
        });
      }
      webhookVerified = verifyHmacSha256(
        signingSecret,
        input.stripeWebhookPayload,
        input.stripeWebhookSignature,
      );
      if (!webhookVerified) {
        throw new BadRequestException({
          code: 'STRIPE_WEBHOOK_SIGNATURE_INVALID',
          message: 'HMAC-SHA256 verification failed for Stripe webhook payload',
        });
      }
    }

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const billing = evaluateWindowedEntitlement({
      includedUnits: input.includedUnits,
      consumedUnits: input.consumedUnits,
      hardCapUnits: input.hardCapUnits,
      basePriceCents: input.basePriceCents,
      overageUnitPriceCents: input.overageUnitPriceCents,
    });

    const latencyMs = Number((performance.now() - startMs).toFixed(3));
    const slaMet = latencyMs <= input.slaBudgetMs;
    const invoiceDigestHmac = computeHmacSha256(
      signingSecret,
      `${tenantId}:${input.meterName}:${input.billingPeriod}:${billing.totalInvoiceCents}`,
    );

    const payloadJson: Record<string, unknown> = {
      planTier: input.planTier,
      meterName: input.meterName,
      billingPeriod: input.billingPeriod,
      hardCapUnits: input.hardCapUnits ?? null,
      overageUnitPriceCents: input.overageUnitPriceCents,
      webhookVerified,
      invoiceDigestHmac,
      ...billing,
      latencyMs,
      slaBudgetMs: input.slaBudgetMs,
      slaMet,
      degradedFallbackUsed: isDegraded,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: isDegraded
          ? 'DEGRADED'
          : billing.decision === 'BLOCKED_HARD_CAP'
            ? 'FAILED'
            : 'ACTIVE',
        payloadJson,
        stage: isDegraded ? 'DEGRADED_ENTITLEMENT_CHECK' : billing.decision,
        unitsConsumed: Math.max(1, Math.min(input.consumedUnits, 1000)),
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F20_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26-f20`,
      subject: result.record.id,
      data: {
        resourceId: result.record.id,
        planTier: input.planTier,
        meterName: input.meterName,
        billingPeriod: input.billingPeriod,
        decision: billing.decision,
        totalInvoiceCents: billing.totalInvoiceCents,
      },
    });

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      billing,
      webhookVerified,
      latencyMs,
      slaMet,
      cloudEvent: event,
      degradedFallback: isDegraded
        ? buildSes2FallbackEnvelope(
            'Served cached entitlement snapshot while billing provider is degraded',
            startMs,
            result.record.id,
          )
        : null,
    };
  }

  public async listEntitlements(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getEntitlementById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.findById(FEATURE_CODE, tenantId, id);
  }

  public async updateEntitlement(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateBillingEntitlementInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.repository.findById(FEATURE_CODE, tenantId, id);
    const base = existing?.payloadJson ?? {};
    const prevConsumed =
      typeof base.consumedUnits === 'number' ? base.consumedUnits : 0;
    const nextConsumed = prevConsumed + (input.additionalUnits ?? 0);
    const nextIncluded =
      input.includedUnits ??
      (typeof base.includedUnits === 'number' ? base.includedUnits : 0);
    const nextHardCap =
      input.hardCapUnits ??
      (typeof base.hardCapUnits === 'number' ? base.hardCapUnits : undefined);
    const basePriceCents =
      typeof base.basePriceCents === 'number' ? base.basePriceCents : 0;
    const overageUnitPriceCents =
      typeof base.overageUnitPriceCents === 'number'
        ? base.overageUnitPriceCents
        : 0;

    const billing = evaluateWindowedEntitlement({
      includedUnits: nextIncluded,
      consumedUnits: nextConsumed,
      hardCapUnits: nextHardCap,
      basePriceCents,
      overageUnitPriceCents,
    });

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      tenantId,
      actorId,
      id,
      expectedVersion: input.expectedVersion,
      status:
        input.status ??
        (billing.decision === 'BLOCKED_HARD_CAP' ? 'FAILED' : 'ACTIVE'),
      payloadJson: {
        ...base,
        planTier: input.planTier ?? base.planTier ?? 'PRO',
        hardCapUnits: nextHardCap ?? null,
        ...billing,
      },
      stage: billing.decision,
      unitsConsumed: Math.max(1, Math.min(input.additionalUnits ?? 1, 1000)),
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      billing,
    };
  }

  public async deleteEntitlement(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.getUsageSummary(FEATURE_CODE, tenantId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!existing) {
      return null;
    }
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        event: 'checkpoint',
        id: String(cp.sequenceNo),
        data: {
          feature: FEATURE_CODE,
          resourceId: id,
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
        },
      })),
    );
  }
}
