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
  F57_EVENT_TYPE,
  type CreateQuoteEsignInvoiceInput,
  type QuoteLineItem,
  type UpdateQuoteEsignInvoiceInput,
} from 'src/engine/core-modules/r26-prod/batch12/f57-quote-esign-invoice/f57-quote-esign-invoice.schema';
import { TypeOrmR26Batch12StateRepository } from 'src/engine/core-modules/r26-prod/batch12/repositories/r26-batch12-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F57' as const;

export type QuoteEsignInvoiceManifest = {
  quoteId: string;
  accountId: string;
  currency: string;
  subtotalCents: number;
  lineItemCount: number;
  r33EnvelopeId: string;
  signerEmail: string;
  signedAtIso: string;
  r20CustomerId: string;
  r20InvoiceId: string;
  signedContractHashSha256: string;
  pipelineStage: 'INVOICED' | 'OUTBOX_DLQ_QUEUED';
  dlqRetryCount: number;
  slaBudgetMs: number;
  slaWithin10s: boolean;
  attestationHmac: string;
};

export function buildQuoteToInvoicePipeline(params: {
  tenantId: string;
  quoteId: string;
  accountId: string;
  currency: string;
  lineItems: readonly QuoteLineItem[];
  r33EnvelopeId: string;
  signerEmail: string;
  signedAtIso: string;
  r20CustomerId: string;
  simulateOutboxFailure?: boolean;
  degraded?: boolean;
  slaBudgetMs: number;
  dlqRetryCountOverride?: number;
  r20InvoiceIdOverride?: string;
  signingSecret: string;
}): QuoteEsignInvoiceManifest {
  const seenSkus = new Set<string>();
  let subtotalCents = 0;

  for (const item of params.lineItems) {
    if (seenSkus.has(item.sku)) {
      throw new BadRequestException({
        code: 'DUPLICATE_LINE_ITEM_SKU',
        message: `Duplicate line item SKU '${item.sku}'`,
      });
    }
    seenSkus.add(item.sku);
    subtotalCents += item.quantity * item.unitPriceCents;
  }

  const canonicalLineItems = params.lineItems.map((item) => ({
    sku: item.sku,
    description: item.description,
    quantity: item.quantity,
    unitPriceCents: item.unitPriceCents,
  }));

  const canonicalContract = JSON.stringify({
    quoteId: params.quoteId,
    accountId: params.accountId,
    currency: params.currency,
    r33EnvelopeId: params.r33EnvelopeId,
    signerEmail: params.signerEmail,
    signedAtIso: params.signedAtIso,
    r20CustomerId: params.r20CustomerId,
    subtotalCents,
    lineItems: canonicalLineItems,
  });

  const signedContractHashSha256 = createHash('sha256')
    .update(canonicalContract, 'utf8')
    .digest('hex');

  const queuedForDlq =
    Boolean(params.simulateOutboxFailure) || Boolean(params.degraded);
  const pipelineStage: 'INVOICED' | 'OUTBOX_DLQ_QUEUED' = queuedForDlq
    ? 'OUTBOX_DLQ_QUEUED'
    : 'INVOICED';

  const dlqRetryCount =
    params.dlqRetryCountOverride !== undefined
      ? params.dlqRetryCountOverride
      : queuedForDlq
        ? 1
        : 0;

  const r20InvoiceSeed = `${params.tenantId}:${params.r20CustomerId}:${params.quoteId}:${signedContractHashSha256}`;
  const r20InvoiceId =
    params.r20InvoiceIdOverride ??
    `inv_r20_${createHash('sha256').update(r20InvoiceSeed, 'utf8').digest('hex').slice(0, 24)}`;

  const slaWithin10s =
    pipelineStage === 'INVOICED' && params.slaBudgetMs <= 10_000;

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `quote-esign-invoice:${params.tenantId}:${params.quoteId}:${r20InvoiceId}:${signedContractHashSha256}:${pipelineStage}`,
  );

  return {
    quoteId: params.quoteId,
    accountId: params.accountId,
    currency: params.currency,
    subtotalCents,
    lineItemCount: params.lineItems.length,
    r33EnvelopeId: params.r33EnvelopeId,
    signerEmail: params.signerEmail,
    signedAtIso: params.signedAtIso,
    r20CustomerId: params.r20CustomerId,
    r20InvoiceId,
    signedContractHashSha256,
    pipelineStage,
    dlqRetryCount,
    slaBudgetMs: params.slaBudgetMs,
    slaWithin10s,
    attestationHmac,
  };
}

@Injectable()
export class R26F57QuoteEsignInvoiceService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch12StateRepository,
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

  public async createPipeline(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateQuoteEsignInvoiceInput,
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
          'Quote-to-invoice outbox degraded; queued for DLQ replay',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F57_EVENT_TYPE,
          source: '/api/v2/r26/f57/quote-esign-invoice',
          subject: idempotencyKey,
          data: {
            tenantId,
            degraded: true,
            quoteId: input.quoteId,
            pipelineStage: 'OUTBOX_DLQ_QUEUED',
          },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildQuoteToInvoicePipeline({
      tenantId,
      quoteId: input.quoteId,
      accountId: input.accountId,
      currency: input.currency,
      lineItems: input.lineItems,
      r33EnvelopeId: input.r33EnvelopeId,
      signerEmail: input.signerEmail,
      signedAtIso: input.signedAtIso,
      r20CustomerId: input.r20CustomerId,
      simulateOutboxFailure: input.simulateOutboxFailure,
      degraded: false,
      slaBudgetMs: input.slaBudgetMs,
      signingSecret: secret,
    });

    const payloadJson = {
      quoteId: input.quoteId,
      accountId: input.accountId,
      currency: input.currency,
      lineItems: input.lineItems,
      r33EnvelopeId: input.r33EnvelopeId,
      signerEmail: input.signerEmail,
      signedAtIso: input.signedAtIso,
      r20CustomerId: input.r20CustomerId,
      simulateOutboxFailure: input.simulateOutboxFailure,
      slaBudgetMs: input.slaBudgetMs,
      manifest,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status:
          manifest.pipelineStage === 'OUTBOX_DLQ_QUEUED'
            ? 'DEGRADED'
            : 'ACTIVE',
        payloadJson,
        stage:
          manifest.pipelineStage === 'OUTBOX_DLQ_QUEUED'
            ? 'OUTBOX_DLQ_QUEUED'
            : 'QUOTE_ESIGN_INVOICED',
        unitsConsumed: input.lineItems.length,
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
      manifest,
      event: buildCloudEvent({
        eventType: F57_EVENT_TYPE,
        source: '/api/v2/r26/f57/quote-esign-invoice',
        subject: result.record.id,
        data: {
          tenantId,
          quoteId: manifest.quoteId,
          r20InvoiceId: manifest.r20InvoiceId,
          pipelineStage: manifest.pipelineStage,
          subtotalCents: manifest.subtotalCents,
          signedContractHashSha256: manifest.signedContractHashSha256,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listPipelines(tenantId: string, limit = 50) {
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

  public async getPipeline(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const found = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} quote-esign-invoice pipeline ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updatePipeline(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateQuoteEsignInvoiceInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getPipeline(tenantId, id);
    const current = existing.payloadJson;
    const prevManifest = current['manifest'] as
      | QuoteEsignInvoiceManifest
      | undefined;

    const lineItems = (current['lineItems'] as QuoteLineItem[]) ?? [];
    const prevSimulateFailure = Boolean(current['simulateOutboxFailure']);
    const nextSimulateFailure = input.retryDlq ? false : prevSimulateFailure;
    const nextDlqRetryCount = input.retryDlq
      ? (prevManifest?.dlqRetryCount ?? 0) + 1
      : (prevManifest?.dlqRetryCount ?? 0);

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildQuoteToInvoicePipeline({
      tenantId,
      quoteId: String(current['quoteId'] ?? 'quote-unknown'),
      accountId: String(current['accountId'] ?? 'acct-unknown'),
      currency: String(current['currency'] ?? 'USD'),
      lineItems,
      r33EnvelopeId: String(current['r33EnvelopeId'] ?? 'env-unknown'),
      signerEmail: String(current['signerEmail'] ?? 'unknown@example.com'),
      signedAtIso: String(current['signedAtIso'] ?? '2026-01-01T00:00:00Z'),
      r20CustomerId: String(current['r20CustomerId'] ?? 'cust-unknown'),
      simulateOutboxFailure: nextSimulateFailure,
      degraded: false,
      slaBudgetMs: Number(current['slaBudgetMs'] ?? 10_000),
      dlqRetryCountOverride: nextDlqRetryCount,
      r20InvoiceIdOverride: input.r20InvoiceRef,
      signingSecret: secret,
    });

    const nextStatus =
      input.status ??
      (manifest.pipelineStage === 'INVOICED' ? 'COMPLETED' : existing.status);

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payloadJson: {
        ...current,
        simulateOutboxFailure: nextSimulateFailure,
        manifest,
      },
      stage: input.retryDlq
        ? 'OUTBOX_DLQ_RETRIED'
        : 'QUOTE_ESIGN_INVOICE_UPDATED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      manifest,
      event: buildCloudEvent({
        eventType: F57_EVENT_TYPE,
        source: '/api/v2/r26/f57/quote-esign-invoice',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          r20InvoiceId: manifest.r20InvoiceId,
          pipelineStage: manifest.pipelineStage,
          dlqRetryCount: manifest.dlqRetryCount,
          signedContractHashSha256: manifest.signedContractHashSha256,
        },
      }),
    };
  }

  public async deletePipeline(tenantId: string, actorId: string, id: string) {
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
    const existing = await this.getPipeline(tenantId, id);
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
      event: 'r26.f57.checkpoint',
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
