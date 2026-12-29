import { createHash } from 'node:crypto';
import {
  HttpException,
  BadRequestException,
  ForbiddenException,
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
  verifyHmacSha256,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F26_ENQUEUE_SLA_MS,
  F26_EVENT_TYPE,
  type CreateBrandedEmailDispatchInput,
  type UpdateBrandedEmailDispatchInput,
  type VerifyInboundReplyInput,
} from 'src/engine/core-modules/r26-prod/batch6/f26-branded-email-edge/f26-branded-email-edge.schema';
import { TypeOrmR26Batch6StateRepository } from 'src/engine/core-modules/r26-prod/batch6/repositories/r26-batch6-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F26' as const;

export type DkimRelayEnvelope = {
  messageId: string;
  bodyHashSha256: string;
  dkimSignatureHeader: string;
  dkimSignatureHmac: string;
  mtaStsPolicy: {
    mode: 'enforce' | 'testing' | 'none';
    tlsRequired: boolean;
    maxAgeSeconds: number;
  };
  replyToAddress: string;
  replyTokenHmac: string;
};

export function buildSignedDkimRelayEnvelope(params: {
  tenantId: string;
  fromDomain: string;
  fromAddress: string;
  toAddress: string;
  subject: string;
  bodyText: string;
  dkimSelector: string;
  mtaStsMode: 'enforce' | 'testing' | 'none';
  threadId: string;
  signingSecret: string;
}): DkimRelayEnvelope {
  const fromEmailDomain = params.fromAddress.split('@')[1]?.toLowerCase() ?? '';
  if (fromEmailDomain !== params.fromDomain.toLowerCase()) {
    throw new BadRequestException({
      code: 'DKIM_DOMAIN_ALIGNMENT_ERROR',
      message: `fromAddress domain '${fromEmailDomain}' must match fromDomain '${params.fromDomain}'`,
    });
  }

  const normalizedBody = params.bodyText.replace(/\r\n/g, '\n').trim();
  const bodyHashSha256 = createHash('sha256')
    .update(normalizedBody, 'utf8')
    .digest('hex');

  const messageIdSeed = createHash('sha256')
    .update(
      `${params.tenantId}:${params.threadId}:${params.toAddress}:${bodyHashSha256}`,
      'utf8',
    )
    .digest('hex')
    .slice(0, 24);
  const messageId = `<${messageIdSeed}@${params.fromDomain.toLowerCase()}>`;

  const canonicalHeaders = [
    `from:${params.fromAddress.toLowerCase()}`,
    `to:${params.toAddress.toLowerCase()}`,
    `subject:${params.subject.trim()}`,
    `message-id:${messageId}`,
    `bh:${bodyHashSha256}`,
  ].join('\n');

  const dkimSignatureHmac = computeHmacSha256(
    params.signingSecret,
    `dkim:${params.dkimSelector}:${params.fromDomain.toLowerCase()}:${canonicalHeaders}`,
  );
  const dkimSignatureHeader = `v=1; a=hmac-sha256; d=${params.fromDomain.toLowerCase()}; s=${params.dkimSelector}; bh=${bodyHashSha256.slice(0, 32)}; b=${dkimSignatureHmac.slice(0, 48)}`;

  const replyTokenHmac = computeHmacSha256(
    params.signingSecret,
    `reply:${params.tenantId}:${params.threadId}:${messageId}`,
  );
  const replyToAddress = `reply+${replyTokenHmac.slice(0, 24)}@${params.fromDomain.toLowerCase()}`;

  return {
    messageId,
    bodyHashSha256,
    dkimSignatureHeader,
    dkimSignatureHmac,
    mtaStsPolicy: {
      mode: params.mtaStsMode,
      tlsRequired: params.mtaStsMode === 'enforce',
      maxAgeSeconds: params.mtaStsMode === 'enforce' ? 604_800 : 86_400,
    },
    replyToAddress,
    replyTokenHmac,
  };
}

@Injectable()
export class R26F26BrandedEmailEdgeService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch6StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public async enqueueEmailDispatch(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateBrandedEmailDispatchInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const signingSecret = this.envService.getValidatedConfig().signingSecret;

    const envelope = buildSignedDkimRelayEnvelope({
      tenantId,
      fromDomain: input.fromDomain,
      fromAddress: input.fromAddress,
      toAddress: input.toAddress,
      subject: input.subject,
      bodyText: input.bodyText,
      dkimSelector: input.dkimSelector,
      mtaStsMode: input.mtaStsMode,
      threadId: input.threadId,
      signingSecret,
    });

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const enqueueLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const slaMet =
      enqueueLatencyMs <= (input.slaBudgetMs ?? F26_ENQUEUE_SLA_MS);

    const payloadJson: Record<string, unknown> = {
      fromDomain: input.fromDomain.toLowerCase(),
      fromAddress: input.fromAddress,
      toAddress: input.toAddress,
      subject: input.subject,
      threadId: input.threadId,
      inReplyToMessageId: input.inReplyToMessageId ?? null,
      references: input.references,
      deliveryStatus: isDegraded ? 'DEFERRED' : 'QUEUED',
      envelope,
      enqueueLatencyMs,
      slaMet,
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
        stage: isDegraded ? 'DEGRADED_DEFERRED' : 'DKIM_SIGNED_ENQUEUED',
        unitsConsumed: 1,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F26_EVENT_TYPE,
      source: '/api/v2/r26/f26/branded-email-edge',
      subject: result.record.id,
      data: {
        tenantId,
        messageId: envelope.messageId,
        mtaStsMode: input.mtaStsMode,
        replayed: result.replayed,
        slaMet,
      },
    });

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      envelope,
      enqueueLatencyMs,
      slaMet,
      event,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F26 SMTP relay degraded; email queued for deferred retry',
              startMs,
            ),
          }
        : {}),
    };
  }

  public async verifyInboundReply(
    tenantId: string,
    input: VerifyInboundReplyInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const record = await this.repository.findById(
      FEATURE_CODE,
      tenantId,
      input.dispatchId,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F26 dispatch ${input.dispatchId} not found`,
      });
    }

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const threadId = String(record.payloadJson.threadId ?? '');
    const envelope = record.payloadJson.envelope as
      | Partial<DkimRelayEnvelope>
      | undefined;
    const messageId = String(envelope?.messageId ?? '');

    const validToken = verifyHmacSha256(
      signingSecret,
      `reply:${tenantId}:${threadId}:${messageId}`,
      input.replyToken,
    );
    if (!validToken || input.inReplyTo !== messageId) {
      throw new ForbiddenException({
        code: 'INBOUND_REPLY_VERIFICATION_FAILED',
        message:
          'Inbound reply token or In-Reply-To Message-ID failed cryptographic verification',
      });
    }

    const replyDigestSha256 = createHash('sha256')
      .update(
        `${tenantId}:${threadId}:${input.senderAddress}:${input.bodySnippet}`,
        'utf8',
      )
      .digest('hex');

    return {
      feature: FEATURE_CODE,
      verified: true,
      dispatchId: record.id,
      threadId,
      matchedMessageId: messageId,
      replyDigestSha256,
      serverLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async getDispatch(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F26 dispatch ${id} not found`,
      });
    }
    return record;
  }

  public async listDispatches(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async updateDispatch(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateBrandedEmailDispatchInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getDispatch(tenantId, id);
    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: input.deliveryStatus ?? 'DISPATCH_UPDATED',
      payloadJson: {
        ...existing.payloadJson,
        deliveryStatus:
          input.deliveryStatus ?? existing.payloadJson.deliveryStatus,
        mtaStsMode: input.mtaStsMode ?? existing.payloadJson.mtaStsMode,
      },
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      event: buildCloudEvent({
        eventType: F26_EVENT_TYPE,
        source: '/api/v2/r26/f26/branded-email-edge',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          deliveryStatus: updated.payloadJson.deliveryStatus,
        },
      }),
    };
  }

  public async deleteDispatch(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getDispatch(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F26_EVENT_TYPE,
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
