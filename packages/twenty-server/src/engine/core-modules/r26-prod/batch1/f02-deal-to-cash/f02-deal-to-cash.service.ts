import { z } from 'zod';
import {
  BadRequestException,
  ServiceUnavailableException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  HttpException,
} from '@nestjs/common';

import {
  type R26FeatureCode,
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  type R26FeatureStateStorePort,
  TypeOrmR26Batch1StateRepository,
} from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeSha256AuditChecksum,
  formatSseStream,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
  R26TenantResilienceGuard,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type BillingProvider,
  type CreateDealToCashSyncInput,
  type DealToCashLineItem,
  type SignProvider,
  type UpdateDealToCashSyncInput,
} from 'src/engine/core-modules/r26-prod/batch1/f02-deal-to-cash/f02-deal-to-cash.schema';

export const R26_F02_FEATURE_CODE: R26FeatureCode = 'R26-F02';
export const R26_F02_CLOUD_EVENT_TYPE =
  'com.meridian.r26.deal_to_cash_r20_r33_billing_sign_sync.v1';
export const R26_F02_CLOUD_EVENT_SOURCE =
  '/twenty-server/r26-prod/batch1/f02-deal-to-cash';

export interface CanonicalLineItem {
  readonly sku: string;
  readonly description?: string;
  readonly quantity: number;
  readonly unitPriceCents: number;
  readonly lineTotalCents: number;
}

export interface InvoiceHandoffPayload {
  readonly provider: BillingProvider;
  readonly invoiceRef: string;
  readonly dealId: string;
  readonly currency: string;
  readonly subtotalCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
  readonly batchChunkCount: number;
}

export interface SignatureHandoffPayload {
  readonly provider: SignProvider;
  readonly envelopeRef: string;
  readonly dealId: string;
  readonly signerEmail: string | null;
  readonly checksumSha256: string;
}

export interface DealToCashPipelineResult {
  readonly canonicalLineItems: readonly CanonicalLineItem[];
  readonly subtotalCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
  readonly taxRateBps: number;
  readonly currency: string;
  readonly backpressureBatchSize: number;
  readonly batchChunkCount: number;
  readonly chunkDigests: readonly string[];
  readonly invoiceHandoff: InvoiceHandoffPayload;
  readonly signatureHandoff: SignatureHandoffPayload;
  readonly pipelineChecksumSha256: string;
}

export interface DealToCashCreateResponse {
  readonly record: R26StateRow;
  readonly replayed: boolean;
  readonly checkpointId: string | null;
  readonly financials: {
    readonly subtotalCents: number;
    readonly taxCents: number;
    readonly totalCents: number;
    readonly currency: string;
    readonly batchChunkCount: number;
    readonly pipelineChecksumSha256: string;
  };
  readonly auditChecksum: string;
  readonly degradedFallback: R26Ses2FallbackEnvelope | null;
  readonly cloudEvent: R26CloudEvent<Record<string, unknown>>;
  readonly latencyMs: number;
}

export interface DealToCashListResponse {
  readonly items: readonly R26StateRow[];
  readonly count: number;
  readonly tenantId: string;
  readonly latencyMs: number;
}

export interface DealToCashGetResponse {
  readonly record: R26StateRow;
  readonly latencyMs: number;
}

export interface DealToCashUpdateResponse {
  readonly record: R26StateRow;
  readonly auditChecksum: string;
  readonly degradedFallback: R26Ses2FallbackEnvelope | null;
  readonly cloudEvent: R26CloudEvent<Record<string, unknown>>;
  readonly latencyMs: number;
}

export interface DealToCashDeleteResponse {
  readonly deleted: true;
  readonly id: string;
  readonly checkpointsRemoved: number;
  readonly cloudEvent: R26CloudEvent<Record<string, unknown>>;
  readonly latencyMs: number;
}

export interface DealToCashUsageResponse {
  readonly featureCode: R26FeatureCode;
  readonly tenantId: string;
  readonly totalUnits: number;
  readonly totalEvents: number;
  readonly latencyMs: number;
}

export interface DealToCashDegradedToggleResponse {
  readonly tenantId: string;
  readonly degraded: boolean;
  readonly latencyMs: number;
}

function measureLatencyMs(startedAtMs: number): number {
  return Math.max(0.01, Number((performance.now() - startedAtMs).toFixed(3)));
}

function readStringField(
  obj: Record<string, unknown>,
  key: string,
  fallback: string,
): string {
  const value = obj[key];
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

function readNumberField(
  obj: Record<string, unknown>,
  key: string,
  fallback: number,
): number {
  const value = obj[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

@Injectable()
export class R26F02DealToCashService {
  private readonly resilienceGuard: R26TenantResilienceGuard;

  constructor(
    @Inject(TypeOrmR26Batch1StateRepository)
    private readonly stateRepository: R26FeatureStateStorePort,
    @Inject(R26TenantResilienceGuard)
    resilienceGuard: R26TenantResilienceGuard,
  ) {
    this.resilienceGuard = resilienceGuard;
  }

  public computePipeline(params: {
    readonly dealId: string;
    readonly billingProvider: BillingProvider;
    readonly signProvider: SignProvider;
    readonly lineItems: readonly DealToCashLineItem[];
    readonly currency: string;
    readonly taxRateBps: number;
    readonly backpressureBatchSize: number;
    readonly signerEmail?: string;
  }): DealToCashPipelineResult {
    const canonicalLineItems: CanonicalLineItem[] = [...params.lineItems]
      .map((item) => ({
        sku: item.sku,
        ...(item.description !== undefined
          ? { description: item.description }
          : {}),
        quantity: item.quantity,
        unitPriceCents: item.unitPriceCents,
        lineTotalCents: item.quantity * item.unitPriceCents,
      }))
      .sort((a, b) => {
        const skuDiff = a.sku.localeCompare(b.sku);
        if (skuDiff !== 0) {
          return skuDiff;
        }
        if (a.unitPriceCents !== b.unitPriceCents) {
          return a.unitPriceCents - b.unitPriceCents;
        }
        return a.quantity - b.quantity;
      });

    const subtotalCents = canonicalLineItems.reduce(
      (sum, item) => sum + item.lineTotalCents,
      0,
    );
    if (!Number.isSafeInteger(subtotalCents)) {
      throw new BadRequestException('Unsafe subtotal');
    }
    const taxCents = Number(
      (BigInt(subtotalCents) * BigInt(params.taxRateBps) + BigInt(5000)) /
        BigInt(10000),
    );
    const totalCents = subtotalCents + taxCents;
    if (!Number.isSafeInteger(totalCents)) {
      throw new BadRequestException('Unsafe total');
    }

    const batchSize = Math.max(1, Math.min(500, params.backpressureBatchSize));
    const chunkDigests: string[] = [];
    let chainDigest = 'F02_STREAM_GENESIS';

    for (
      let offset = 0;
      offset < canonicalLineItems.length;
      offset += batchSize
    ) {
      const chunk = canonicalLineItems.slice(offset, offset + batchSize);
      const chunkIndex = Math.floor(offset / batchSize);
      chainDigest = computeSha256AuditChecksum(
        {
          chunkIndex,
          dealId: params.dealId,
          currency: params.currency,
          items: chunk,
        },
        chainDigest,
      );
      chunkDigests.push(chainDigest);
    }

    const batchChunkCount = chunkDigests.length;
    const shortHash = chainDigest.slice(0, 12).toUpperCase();

    const invoiceHandoff: InvoiceHandoffPayload = {
      provider: params.billingProvider,
      invoiceRef: `${params.billingProvider === 'R20_BILLING' ? 'R20' : 'STR'}-INV-${shortHash}`,
      dealId: params.dealId,
      currency: params.currency,
      subtotalCents,
      taxCents,
      totalCents,
      batchChunkCount,
    };

    const signatureSeedChecksum = computeSha256AuditChecksum(
      {
        dealId: params.dealId,
        signProvider: params.signProvider,
        invoiceRef: invoiceHandoff.invoiceRef,
        totalCents,
        currency: params.currency,
      },
      chainDigest,
    );

    const signatureHandoff: SignatureHandoffPayload = {
      provider: params.signProvider,
      envelopeRef: `${params.signProvider === 'R33_ESIGN' ? 'R33' : 'DOC'}-ENV-${signatureSeedChecksum.slice(0, 12).toUpperCase()}`,
      dealId: params.dealId,
      signerEmail: params.signerEmail ?? null,
      checksumSha256: signatureSeedChecksum,
    };

    const pipelineChecksumSha256 = computeSha256AuditChecksum({
      dealId: params.dealId,
      currency: params.currency,
      canonicalLineItems,
      subtotalCents,
      taxCents,
      totalCents,
      batchChunkCount,
      chunkDigests,
      invoiceHandoff,
      signatureHandoff,
    });

    return {
      canonicalLineItems,
      subtotalCents,
      taxCents,
      totalCents,
      taxRateBps: params.taxRateBps,
      currency: params.currency,
      backpressureBatchSize: batchSize,
      batchChunkCount,
      chunkDigests,
      invoiceHandoff,
      signatureHandoff,
      pipelineChecksumSha256,
    };
  }

  public async createSync(params: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly input: CreateDealToCashSyncInput;
    readonly headerIdempotencyKey?: string;
  }): Promise<DealToCashCreateResponse> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(params.tenantId);

    const idempotencyKey =
      params.headerIdempotencyKey?.trim() ||
      params.input.idempotencyKey?.trim();
    if (!idempotencyKey) {
      throw new BadRequestException({
        code: 'MISSING_IDEMPOTENCY_KEY',
        message:
          'Idempotency-Key header or idempotencyKey body field is required',
      });
    }

    const pipeline = this.computePipeline({
      dealId: params.input.dealId,
      billingProvider: params.input.billingProvider,
      signProvider: params.input.signProvider,
      lineItems: params.input.lineItems,
      currency: params.input.currency,
      taxRateBps: params.input.taxRateBps,
      backpressureBatchSize: params.input.backpressureBatchSize,
      signerEmail: params.input.signerEmail,
    });

    const degraded = await this.resilienceGuard.isTenantDegraded(
      params.tenantId,
    );
    const degradedFallback: R26Ses2FallbackEnvelope | null = degraded
      ? buildSes2FallbackEnvelope(
          `Tenant ${params.tenantId} in degraded mode: persisted deterministic offline quote/signature checkpoint for ${params.input.billingProvider}/${params.input.signProvider}`,
          startedAtMs,
          `f02-offline-${pipeline.pipelineChecksumSha256.slice(0, 16)}`,
        )
      : null;

    const status: R26StateStatus = degraded ? 'DEGRADED' : 'ACTIVE';
    const stage = degraded
      ? 'DEGRADED_OFFLINE_CHECKPOINT'
      : 'BILLING_AND_SIGN_PREPARED';

    const payloadJson: Record<string, unknown> = {
      dealId: params.input.dealId,
      billingProvider: params.input.billingProvider,
      signProvider: params.input.signProvider,
      currency: pipeline.currency,
      taxRateBps: pipeline.taxRateBps,
      backpressureBatchSize: pipeline.backpressureBatchSize,
      lineItems: pipeline.canonicalLineItems,
      subtotalCents: pipeline.subtotalCents,
      taxCents: pipeline.taxCents,
      totalCents: pipeline.totalCents,
      batchChunkCount: pipeline.batchChunkCount,
      chunkDigests: pipeline.chunkDigests,
      invoiceHandoff: pipeline.invoiceHandoff,
      signatureHandoff: pipeline.signatureHandoff,
      pipelineChecksumSha256: pipeline.pipelineChecksumSha256,
      signerEmail: params.input.signerEmail ?? null,
      stageNote: params.input.stageNote ?? null,
      offlineQuoteCheckpoint: degraded
        ? {
            degraded_fallback_used: true,
            mode: 'OFFLINE_DETERMINISTIC_QUOTE_AND_SIGNATURE',
            invoiceRef: pipeline.invoiceHandoff.invoiceRef,
            envelopeRef: pipeline.signatureHandoff.envelopeRef,
            checksumSha256: pipeline.pipelineChecksumSha256,
          }
        : null,
    };

    let upsert: Awaited<
      ReturnType<typeof this.stateRepository.createIdempotent>
    >;
    try {
      upsert = await this.stateRepository.createIdempotent(
        R26_F02_FEATURE_CODE,
        {
          requestPayload: { ...params.input },
          tenantId: params.tenantId,
          idempotencyKey,
          actorId: params.actorId,
          status,
          payloadJson,
          stage,
          unitsConsumed: Math.max(1, pipeline.batchChunkCount),
        },
      );
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        await this.resilienceGuard.recordFailure(params.tenantId);
      }
      throw error;
    }

    if (!degraded) {
      await this.resilienceGuard.recordSuccess(params.tenantId);
    }

    const storedPayload = upsert.record.payloadJson;
    const resolvedFinancials = {
      subtotalCents: readNumberField(
        storedPayload,
        'subtotalCents',
        pipeline.subtotalCents,
      ),
      taxCents: readNumberField(storedPayload, 'taxCents', pipeline.taxCents),
      totalCents: readNumberField(
        storedPayload,
        'totalCents',
        pipeline.totalCents,
      ),
      currency: readStringField(storedPayload, 'currency', pipeline.currency),
      batchChunkCount: readNumberField(
        storedPayload,
        'batchChunkCount',
        pipeline.batchChunkCount,
      ),
      pipelineChecksumSha256: readStringField(
        storedPayload,
        'pipelineChecksumSha256',
        pipeline.pipelineChecksumSha256,
      ),
    };

    const latencyMs = measureLatencyMs(startedAtMs);
    const cloudEvent = buildCloudEvent<Record<string, unknown>>({
      eventType: R26_F02_CLOUD_EVENT_TYPE,
      source: R26_F02_CLOUD_EVENT_SOURCE,
      subject: `${params.tenantId}/${upsert.record.id}`,
      data: {
        action: upsert.replayed ? 'SYNC_REPLAYED' : 'SYNC_CREATED',
        resourceId: upsert.record.id,
        tenantId: params.tenantId,
        dealId: params.input.dealId,
        version: upsert.record.version,
        status: upsert.record.status,
        auditChecksum: upsert.record.auditChecksum,
        financials: resolvedFinancials,
        degradedFallbackUsed: degraded,
        latencyMs,
      },
    });

    return {
      record: upsert.record,
      replayed: upsert.replayed,
      checkpointId: upsert.checkpointId,
      financials: resolvedFinancials,
      auditChecksum: upsert.record.auditChecksum,
      degradedFallback,
      cloudEvent,
      latencyMs,
    };
  }

  public async listSyncs(
    tenantId: string,
    limit = 50,
  ): Promise<DealToCashListResponse> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(tenantId);

    const items = await this.stateRepository.listByTenant(
      R26_F02_FEATURE_CODE,
      tenantId,
      limit,
    );

    return {
      items,
      count: items.length,
      tenantId,
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }

  public async getSyncById(
    tenantId: string,
    id: string,
  ): Promise<DealToCashGetResponse> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(tenantId);

    const record = await this.stateRepository.findById(
      R26_F02_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${R26_F02_FEATURE_CODE} deal-to-cash sync ${id} not found for tenant`,
      });
    }

    return {
      record,
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }

  public async dispatch(tenantId: string, actorId: string, id: string) {
    const endpoint = process.env.R26_DEAL_GATEWAY_URL;
    const token = process.env.R26_DEAL_GATEWAY_TOKEN;
    if (
      !endpoint ||
      !token ||
      !URL.canParse(endpoint) ||
      new URL(endpoint).protocol !== 'https:'
    ) {
      throw new ServiceUnavailableException('Deal gateway unavailable');
    }
    let row = await this.stateRepository.findById(
      R26_F02_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!row) {
      throw new NotFoundException();
    }
    if (row.status === 'COMPLETED') {
      return row;
    }
    if (await this.resilienceGuard.isTenantDegraded(tenantId)) {
      throw new ServiceUnavailableException();
    }
    const dispatchKey = computeSha256AuditChecksum({
      tenantId,
      id,
      checksum: row.payloadJson.pipelineChecksumSha256,
    });
    if (!row.payloadJson.dispatchKey) {
      row = await this.stateRepository.updateOptimistic(R26_F02_FEATURE_CODE, {
        tenantId,
        actorId,
        id,
        expectedVersion: row.version,
        status: 'ACTIVE',
        stage: 'DISPATCH_STARTED',
        payloadJson: { ...row.payloadJson, dispatchKey },
        unitsConsumed: 0,
      });
    }
    const request = row.payloadJson;
    const receipt = z.object({
      tenantId: z.literal(tenantId),
      dispatchKey: z.literal(dispatchKey),
      invoiceId: z.string().trim().min(1),
      envelopeId: z.string().trim().min(1),
      totalCents: z.literal(Number(request.totalCents)),
      currency: z.literal(String(request.currency)),
      settled: z.literal(true),
      signed: z.literal(true),
    });
    const result = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
        'idempotency-key': dispatchKey,
      },
      body: JSON.stringify({ tenantId, id, request, dispatchKey }),
      signal: AbortSignal.timeout(8000),
    })
      .then(async (response) =>
        response.ok ? receipt.safeParse(await response.json()) : null,
      )
      .catch(() => null);
    if (!result?.success) {
      throw new ServiceUnavailableException(
        'Missing settlement or signature receipt',
      );
    }
    return this.stateRepository.updateOptimistic(R26_F02_FEATURE_CODE, {
      tenantId,
      actorId,
      id,
      expectedVersion: row.version,
      status: 'COMPLETED',
      stage: 'BILLING_AND_SIGN_SYNCED',
      payloadJson: { ...request, receipt: result.data },
      unitsConsumed: 1,
    });
  }

  public async updateSync(params: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly id: string;
    readonly input: UpdateDealToCashSyncInput;
  }): Promise<DealToCashUpdateResponse> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(params.tenantId);

    const existing = await this.stateRepository.findById(
      R26_F02_FEATURE_CODE,
      params.tenantId,
      params.id,
    );
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${R26_F02_FEATURE_CODE} deal-to-cash sync ${params.id} not found for tenant`,
      });
    }

    if (existing.status === 'COMPLETED' || existing.payloadJson.dispatchKey) {
      throw new ConflictException('Dispatch already started');
    }
    const existingPayload = existing.payloadJson;
    const dealId = readStringField(existingPayload, 'dealId', 'unknown-deal');
    const billingProvider = readStringField(
      existingPayload,
      'billingProvider',
      'R20_BILLING',
    ) as BillingProvider;
    const signProvider = readStringField(
      existingPayload,
      'signProvider',
      'R33_ESIGN',
    ) as SignProvider;
    const currency = readStringField(existingPayload, 'currency', 'USD');
    const taxRateBps =
      params.input.taxRateBps ??
      readNumberField(existingPayload, 'taxRateBps', 825);
    const backpressureBatchSize =
      params.input.backpressureBatchSize ??
      readNumberField(existingPayload, 'backpressureBatchSize', 50);
    const signerEmailRaw = existingPayload['signerEmail'];
    const signerEmail =
      typeof signerEmailRaw === 'string' && signerEmailRaw.length > 0
        ? signerEmailRaw
        : undefined;

    let nextPayloadJson: Record<string, unknown> = {
      ...existingPayload,
      ...(params.input.stageNote !== undefined
        ? { stageNote: params.input.stageNote }
        : {}),
    };

    let unitsConsumed = 1;
    if (
      params.input.lineItems !== undefined ||
      params.input.taxRateBps !== undefined ||
      params.input.backpressureBatchSize !== undefined
    ) {
      const sourceLineItems =
        params.input.lineItems ??
        (existingPayload['lineItems'] as DealToCashLineItem[] | undefined) ??
        [];
      if (sourceLineItems.length > 0) {
        const recomputed = this.computePipeline({
          dealId,
          billingProvider,
          signProvider,
          lineItems: sourceLineItems,
          currency,
          taxRateBps,
          backpressureBatchSize,
          signerEmail,
        });
        unitsConsumed = Math.max(1, recomputed.batchChunkCount);
        nextPayloadJson = {
          ...nextPayloadJson,
          taxRateBps: recomputed.taxRateBps,
          backpressureBatchSize: recomputed.backpressureBatchSize,
          lineItems: recomputed.canonicalLineItems,
          subtotalCents: recomputed.subtotalCents,
          taxCents: recomputed.taxCents,
          totalCents: recomputed.totalCents,
          batchChunkCount: recomputed.batchChunkCount,
          chunkDigests: recomputed.chunkDigests,
          invoiceHandoff: recomputed.invoiceHandoff,
          signatureHandoff: recomputed.signatureHandoff,
          pipelineChecksumSha256: recomputed.pipelineChecksumSha256,
        };
      }
    }

    const degraded = await this.resilienceGuard.isTenantDegraded(
      params.tenantId,
    );
    const degradedFallback: R26Ses2FallbackEnvelope | null = degraded
      ? buildSes2FallbackEnvelope(
          `Tenant ${params.tenantId} in degraded mode during update: persisted deterministic offline checkpoint`,
          startedAtMs,
        )
      : null;

    const effectiveStatus: R26StateStatus | undefined =
      params.input.status ?? (degraded ? 'DEGRADED' : undefined);
    const stage = degraded
      ? 'DEGRADED_OFFLINE_UPDATE'
      : params.input.stageNote
        ? 'STAGE_UPDATED'
        : 'SYNC_UPDATED';

    const updated = await this.stateRepository.updateOptimistic(
      R26_F02_FEATURE_CODE,
      {
        tenantId: params.tenantId,
        id: params.id,
        actorId: params.actorId,
        expectedVersion: params.input.expectedVersion,
        status: effectiveStatus,
        payloadJson: nextPayloadJson,
        stage,
        unitsConsumed,
      },
    );

    const latencyMs = measureLatencyMs(startedAtMs);
    const cloudEvent = buildCloudEvent<Record<string, unknown>>({
      eventType: R26_F02_CLOUD_EVENT_TYPE,
      source: R26_F02_CLOUD_EVENT_SOURCE,
      subject: `${params.tenantId}/${updated.id}`,
      data: {
        action: 'SYNC_UPDATED',
        resourceId: updated.id,
        tenantId: params.tenantId,
        version: updated.version,
        status: updated.status,
        auditChecksum: updated.auditChecksum,
        degradedFallbackUsed: degraded,
        latencyMs,
      },
    });

    return {
      record: updated,
      auditChecksum: updated.auditChecksum,
      degradedFallback,
      cloudEvent,
      latencyMs,
    };
  }

  public async deleteSync(params: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly id: string;
  }): Promise<DealToCashDeleteResponse> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(params.tenantId);

    const deletion = await this.stateRepository.deleteCascading(
      R26_F02_FEATURE_CODE,
      params.tenantId,
      params.id,
      params.actorId,
    );

    const latencyMs = measureLatencyMs(startedAtMs);
    const cloudEvent = buildCloudEvent<Record<string, unknown>>({
      eventType: R26_F02_CLOUD_EVENT_TYPE,
      source: R26_F02_CLOUD_EVENT_SOURCE,
      subject: `${params.tenantId}/${params.id}`,
      data: {
        action: 'SYNC_DELETED',
        resourceId: params.id,
        tenantId: params.tenantId,
        checkpointsRemoved: deletion.checkpointsRemoved,
        latencyMs,
      },
    });

    return {
      deleted: true,
      id: deletion.id,
      checkpointsRemoved: deletion.checkpointsRemoved,
      cloudEvent,
      latencyMs,
    };
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(tenantId);

    const record = await this.stateRepository.findById(
      R26_F02_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${R26_F02_FEATURE_CODE} deal-to-cash sync ${id} not found for tenant`,
      });
    }

    const checkpoints = await this.stateRepository.listCheckpoints(
      R26_F02_FEATURE_CODE,
      tenantId,
      id,
    );

    const frames = checkpoints.map((ckpt) => ({
      id: ckpt.id,
      event: 'checkpoint',
      data: {
        featureCode: R26_F02_FEATURE_CODE,
        parentStateId: ckpt.parentStateId,
        sequenceNo: ckpt.sequenceNo,
        stage: ckpt.stage,
        digestSha256: ckpt.digestSha256,
        metadata: ckpt.metadataJson,
        createdAt: ckpt.createdAt.toISOString(),
      },
    }));

    frames.push({
      id: `${record.id}:v${record.version}`,
      event: 'sync.snapshot',
      data: {
        featureCode: R26_F02_FEATURE_CODE,
        parentStateId: record.id,
        sequenceNo: record.version,
        stage: record.status,
        digestSha256: record.auditChecksum,
        metadata: {
          degraded: await this.resilienceGuard.isTenantDegraded(tenantId),
          latencyMs: measureLatencyMs(startedAtMs),
        },
        createdAt: record.updatedAt.toISOString(),
      },
    });

    return formatSseStream(frames);
  }

  public async setTenantDegraded(
    tenantId: string,
    degraded: boolean,
  ): Promise<DealToCashDegradedToggleResponse> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.setTenantDegraded(tenantId, degraded);
    return {
      tenantId,
      degraded,
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }

  public async getUsageSummary(
    tenantId: string,
  ): Promise<DealToCashUsageResponse> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(tenantId);

    const summary = await this.stateRepository.getUsageSummary(
      R26_F02_FEATURE_CODE,
      tenantId,
    );

    return {
      featureCode: R26_F02_FEATURE_CODE,
      tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }
}
