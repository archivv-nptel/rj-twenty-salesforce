import {
  ConflictException,
  Inject,
  HttpException,
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CreateCpqQuoteSchema,
  F55_EVENT_TYPE,
  F55_MAX_SELF_SERVE_DISCOUNT_PCT,
  type CreateCpqQuoteInput,
  type QuoteLineItem,
  type UpdateCpqQuoteInput,
} from './f55-cpq-quote-pricer.schema';
import { createHash } from 'node:crypto';
import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import { TypeOrmR26Batch11StateRepository } from 'src/engine/core-modules/r26-prod/batch11/repositories/r26-batch11-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
const FEATURE_CODE = 'R26-F55' as const;

export type PricedLineResult = {
  sku: string;
  grossMonthlyCents: number;
  netMonthlyCents: number;
  lineTcvCents: number;
  lineAcvCents: number;
  requiresDealDeskApproval: boolean;
};

export type CpqQuoteManifest = {
  opportunityId: string;
  pricebookVersion: string;
  currency: string;
  pricedLines: PricedLineResult[];
  subtotalTcvCents: number;
  totalDiscountCents: number;
  netTcvCents: number;
  netAcvCents: number;
  requiresDealDeskApproval: boolean;
  meetsQuoteSpeedSla: boolean;
  quoteDigestSha256: string;
  attestationHmac: string;
};

export function priceLineItemDeterministic(
  item: QuoteLineItem,
): PricedLineResult {
  const last = item.tiers[item.tiers.length - 1];
  if (
    !last ||
    item.tiers.slice(0, -1).some((tier) => tier.upToUnits === null) ||
    (last.upToUnits !== null && last.upToUnits < item.quantity) ||
    (item.pricingModel === 'FLAT' && item.tiers.length !== 1)
  ) {
    throw new BadRequestException('Tier bounds do not cover this quantity');
  }
  let prevBound = 0;
  for (const tier of item.tiers) {
    if (tier.upToUnits !== null && tier.upToUnits <= prevBound) {
      throw new BadRequestException({
        code: 'INVALID_PRICE_TIER_ORDER',
        message: `Price tiers for SKU '${item.sku}' must have strictly increasing upToUnits bounds`,
      });
    }
    if (tier.upToUnits !== null) {
      prevBound = tier.upToUnits;
    }
  }

  let grossMonthlyCents = 0;
  if (item.pricingModel === 'FLAT') {
    grossMonthlyCents = item.tiers[0].unitPriceCents * item.quantity;
  } else if (item.pricingModel === 'VOLUME') {
    const matched =
      item.tiers.find(
        (t) => t.upToUnits === null || item.quantity <= t.upToUnits,
      ) ?? item.tiers[item.tiers.length - 1];
    grossMonthlyCents = matched.unitPriceCents * item.quantity;
  } else {
    let remaining = item.quantity;
    let lower = 0;
    for (const tier of item.tiers) {
      if (remaining <= 0) {
        break;
      }
      const capacity =
        tier.upToUnits === null
          ? remaining
          : Math.max(0, tier.upToUnits - lower);
      const take = Math.min(remaining, capacity);
      grossMonthlyCents += take * tier.unitPriceCents;
      remaining -= take;
      if (tier.upToUnits !== null) {
        lower = tier.upToUnits;
      }
    }
  }

  if (!Number.isSafeInteger(grossMonthlyCents)) {
    throw new BadRequestException('Price overflow');
  }
  const netMonthlyCents = Number(
    (BigInt(grossMonthlyCents) *
      BigInt(10000 - Math.round(item.discountPct * 100)) +
      BigInt(5000)) /
      BigInt(10000),
  );
  const lineTcvCents = netMonthlyCents * item.termMonths;
  const lineAcvCents = netMonthlyCents * 12;
  if (
    ![lineAcvCents, lineTcvCents, grossMonthlyCents * item.termMonths].every(
      Number.isSafeInteger,
    )
  ) {
    throw new BadRequestException('Line total overflow');
  }
  return {
    sku: item.sku,
    grossMonthlyCents,
    netMonthlyCents,
    lineTcvCents,
    lineAcvCents,
    requiresDealDeskApproval:
      item.discountPct > F55_MAX_SELF_SERVE_DISCOUNT_PCT,
  };
}

export function buildCpqQuoteManifest(params: {
  tenantId: string;
  opportunityId: string;
  pricebookVersion: string;
  currency: string;
  lineItems: readonly QuoteLineItem[];
  quoteDurationSec: number;
  signingSecret: string;
}): CpqQuoteManifest {
  const seenSkus = new Set<string>();
  const pricedLines: PricedLineResult[] = [];
  let subtotalTcvCents = 0;
  let netTcvCents = 0;
  let netAcvCents = 0;

  for (const item of params.lineItems) {
    if (seenSkus.has(item.sku)) {
      throw new BadRequestException({
        code: 'DUPLICATE_QUOTE_SKU',
        message: `Duplicate SKU '${item.sku}' in quote`,
      });
    }
    seenSkus.add(item.sku);
    const priced = priceLineItemDeterministic(item);
    pricedLines.push(priced);
    subtotalTcvCents += priced.grossMonthlyCents * item.termMonths;
    netTcvCents += priced.lineTcvCents;
    netAcvCents += priced.lineAcvCents;
  }

  if (
    ![subtotalTcvCents, netTcvCents, netAcvCents].every(Number.isSafeInteger)
  ) {
    throw new BadRequestException('Quote total overflow');
  }
  const totalDiscountCents = subtotalTcvCents - netTcvCents;
  const requiresDealDeskApproval = pricedLines.some(
    (l) => l.requiresDealDeskApproval,
  );
  const meetsQuoteSpeedSla = params.quoteDurationSec <= 120;

  const canonical = JSON.stringify({
    opportunityId: params.opportunityId,
    pricebookVersion: params.pricebookVersion,
    currency: params.currency,
    catalog: params.lineItems,
    pricedLines,
    netTcvCents,
    netAcvCents,
  });

  const quoteDigestSha256 = createHash('sha256')
    .update(canonical, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `cpq-quote:${params.tenantId}:${params.opportunityId}:${quoteDigestSha256}`,
  );

  return {
    opportunityId: params.opportunityId,
    pricebookVersion: params.pricebookVersion,
    currency: params.currency,
    pricedLines,
    subtotalTcvCents,
    totalDiscountCents,
    netTcvCents,
    netAcvCents,
    requiresDealDeskApproval,
    meetsQuoteSpeedSla,
    quoteDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F55CpqQuotePricerService {
  constructor(
    @Inject(R26TenantResilienceGuard)
    private readonly resilience: R26TenantResilienceGuard,
    private readonly repository: TypeOrmR26Batch11StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public async setTenantDegraded(tenantId: string, degraded: boolean) {
    await this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      featureCode: FEATURE_CODE,
      tenantId,
      degradedMode: await this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createQuote(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateCpqQuoteInput,
  ) {
    const startMs = performance.now();
    await this.resilience.assertRateLimit(tenantId);

    if (await this.resilience.isTenantDegraded(tenantId)) {
      return {
        featureCode: FEATURE_CODE,
        record: null,
        replayed: false,
        degradedMode: true,
        fallback: buildSes2FallbackEnvelope(
          'CPQ catalog unavailable. No quote was committed.',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F55_EVENT_TYPE,
          source: '/api/v2/r26/f55/cpq-quote-pricer',
          subject: idempotencyKey,
          data: {
            tenantId,
            degraded: true,
            opportunityId: input.opportunityId,
          },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildCpqQuoteManifest({
      tenantId,
      opportunityId: input.opportunityId,
      pricebookVersion: input.pricebookVersion,
      currency: input.currency,
      lineItems: input.lineItems,
      quoteDurationSec: (performance.now() - startMs) / 1000,
      signingSecret: secret,
    });

    const payloadJson = {
      opportunityId: input.opportunityId,
      pricebookVersion: input.pricebookVersion,
      currency: input.currency,
      quoteDurationSec: (performance.now() - startMs) / 1000,
      lineItems: input.lineItems,
      manifest,
      revisions: [],
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        requestPayload: { ...input },
        tenantId,
        actorId,
        idempotencyKey,
        status: 'ACTIVE',
        payloadJson,
        stage: 'CPQ_QUOTE_PRICED',
        unitsConsumed: input.lineItems.length,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        await this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    await this.resilience.recordSuccess(tenantId);

    return {
      featureCode: FEATURE_CODE,
      record: result.record,
      replayed: result.replayed,
      checkpointId: result.checkpointId,
      degradedMode: false,
      manifest,
      event: buildCloudEvent({
        eventType: F55_EVENT_TYPE,
        source: '/api/v2/r26/f55/cpq-quote-pricer',
        subject: result.record.id,
        data: {
          tenantId,
          opportunityId: manifest.opportunityId,
          netTcvCents: manifest.netTcvCents,
          requiresDealDeskApproval: manifest.requiresDealDeskApproval,
          quoteDigestSha256: manifest.quoteDigestSha256,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listQuotes(tenantId: string, limit = 50) {
    await this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return {
      featureCode: FEATURE_CODE,
      items,
      total: items.length,
      degradedMode: await this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async getQuote(tenantId: string, id: string): Promise<R26StateRow> {
    await this.resilience.assertRateLimit(tenantId);
    const found = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} CPQ quote ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updateQuote(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateCpqQuoteInput,
  ) {
    await this.resilience.assertRateLimit(tenantId);
    const existing = await this.getQuote(tenantId, id);
    const current = existing.payloadJson;

    if (
      existing.version !== input.expectedVersion ||
      existing.status === 'COMPLETED'
    ) {
      throw new ConflictException('Stale or approved quote');
    }
    const previous = CreateCpqQuoteSchema.parse(current);
    const nextItems = input.lineItems ?? previous.lineItems;
    const pricebookVersion =
      input.pricebookVersion ?? previous.pricebookVersion;
    const revisions = (current.revisions ?? []) as Record<string, unknown>[];
    const terms = ({ productName, pricingModel, tiers }: QuoteLineItem) =>
      JSON.stringify({ productName, pricingModel, tiers });
    if (pricebookVersion === previous.pricebookVersion) {
      for (const item of nextItems) {
        const original = previous.lineItems.find((old) => old.sku === item.sku);
        if (!original || terms(original) !== terms(item)) {
          throw new ConflictException(
            'Publish changed SKU terms under a new pricebook version',
          );
        }
      }
    } else if (
      !input.lineItems ||
      revisions.some((row) => row.pricebookVersion === pricebookVersion)
    ) {
      throw new ConflictException(
        'Supply the new pricebook items and a fresh version',
      );
    }
    const manifest = buildCpqQuoteManifest({
      tenantId,
      ...previous,
      pricebookVersion,
      lineItems: nextItems,
      signingSecret: this.envService.getValidatedConfig().signingSecret,
    });
    if (input.status === 'COMPLETED' && manifest.requiresDealDeskApproval) {
      throw new ConflictException('Deal desk approval required');
    }
    const snapshot = {
      ...previous,
      version: existing.version,
      manifest: current.manifest,
    };
    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      payloadJson: {
        ...current,
        pricebookVersion,
        revisions: [...revisions, snapshot],
        approvedBy: input.status === 'COMPLETED' ? actorId : null,
        lineItems: nextItems,
        manifest,
      },
      stage:
        input.status === 'COMPLETED'
          ? 'CPQ_QUOTE_APPROVED'
          : 'CPQ_QUOTE_REPRICED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      manifest,
      event: buildCloudEvent({
        eventType: F55_EVENT_TYPE,
        source: '/api/v2/r26/f55/cpq-quote-pricer',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          netTcvCents: manifest.netTcvCents,
          quoteDigestSha256: manifest.quoteDigestSha256,
        },
      }),
    };
  }

  public async deleteQuote(tenantId: string, actorId: string, id: string) {
    await this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    await this.resilience.assertRateLimit(tenantId);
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
    await this.resilience.assertRateLimit(tenantId);
    const existing = await this.getQuote(tenantId, id);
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
      event: 'r26.f55.checkpoint',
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
