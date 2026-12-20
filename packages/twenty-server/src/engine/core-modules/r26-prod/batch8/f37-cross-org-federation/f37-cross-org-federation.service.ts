import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpException, Injectable, NotFoundException } from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F37_EVENT_TYPE,
  F37_FEATURE_CODE,
  F37_NEGOTIATION_SLA_MS,
  type CreateFederationLinkInput,
  type FederationDataClassification,
  type UpdateFederationLinkInput,
} from 'src/engine/core-modules/r26-prod/batch8/f37-cross-org-federation/f37-cross-org-federation.schema';
import { TypeOrmR26Batch8StateRepository } from 'src/engine/core-modules/r26-prod/batch8/repositories/r26-batch8-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = F37_FEATURE_CODE;

export function normalizeSharedCapabilities(
  capabilities: readonly string[],
): string[] {
  return Array.from(
    new Set(
      capabilities.map((cap) => cap.trim().toLowerCase().replace(/\s+/g, '-')),
    ),
  ).sort();
}

export function computeFederationManifestDigest(input: {
  tenantId: string;
  peerOrgId: string;
  peerEndpointUrl: string;
  sharedCapabilities: readonly string[];
  dataClassification: FederationDataClassification;
  handshakeNonce: string;
  tokenTtlSeconds: number;
}): string {
  const canonical = JSON.stringify({
    tenantId: input.tenantId,
    peerOrgId: input.peerOrgId,
    peerEndpointUrl: input.peerEndpointUrl,
    sharedCapabilities: normalizeSharedCapabilities(input.sharedCapabilities),
    dataClassification: input.dataClassification,
    handshakeNonce: input.handshakeNonce,
    tokenTtlSeconds: input.tokenTtlSeconds,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function verifyHandshakeSignature(
  signingSecret: string,
  payload: string,
  candidateSignatureHex: string,
): boolean {
  if (!/^[a-f0-9]{64}$/i.test(candidateSignatureHex)) {
    return false;
  }
  const expectedHex = computeHmacSha256(signingSecret, payload);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const candidateBuf = Buffer.from(candidateSignatureHex, 'hex');
  if (expectedBuf.length !== candidateBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, candidateBuf);
}

@Injectable()
export class R26F37CrossOrgFederationService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch8StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public async createFederationLink(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateFederationLinkInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();

    const normalizedCapabilities = normalizeSharedCapabilities(
      input.sharedCapabilities,
    );
    const manifestDigestSha256 = computeFederationManifestDigest({
      tenantId,
      peerOrgId: input.peerOrgId,
      peerEndpointUrl: input.peerEndpointUrl,
      sharedCapabilities: normalizedCapabilities,
      dataClassification: input.dataClassification,
      handshakeNonce: input.handshakeNonce,
      tokenTtlSeconds: input.tokenTtlSeconds,
    });

    const handshakePayload = `${tenantId}:${input.peerOrgId}:${input.handshakeNonce}:${manifestDigestSha256}`;
    const handshakeSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      handshakePayload,
    );

    const measuredNegotiationMs = input.measuredNegotiationMs;
    const slaNegotiationMs = input.slaNegotiationMs;
    const negotiationSlaMet = measuredNegotiationMs < slaNegotiationMs;
    const tokenExpiresAt = new Date(
      Date.now() + input.tokenTtlSeconds * 1000,
    ).toISOString();

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const nextStatus = isDegraded
      ? 'DEGRADED'
      : negotiationSlaMet
        ? 'ACTIVE'
        : 'DEGRADED';

    const payloadJson: Record<string, unknown> = {
      peerOrgId: input.peerOrgId,
      peerEndpointUrl: input.peerEndpointUrl,
      sharedCapabilities: normalizedCapabilities,
      dataClassification: input.dataClassification,
      handshakeNonce: input.handshakeNonce,
      manifestDigestSha256,
      handshakeSignatureHmac,
      measuredNegotiationMs,
      slaNegotiationMs,
      negotiationSlaMet,
      tokenTtlSeconds: input.tokenTtlSeconds,
      tokenExpiresAt,
      revoked: false,
      degradedFallback: isDegraded,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: nextStatus,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_FEDERATION_FALLBACK'
          : 'FEDERATION_HANDSHAKE_VERIFIED',
        unitsConsumed: 1,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F37_EVENT_TYPE,
      source: '/api/v2/r26/f37/cross-org-federation',
      subject: result.record.id,
      data: {
        tenantId,
        peerOrgId: input.peerOrgId,
        dataClassification: input.dataClassification,
        manifestDigestSha256,
        negotiationSlaMet,
        replayed: result.replayed,
      },
    });

    if (isDegraded) {
      return {
        feature: FEATURE_CODE,
        replayed: result.replayed,
        record: result.record,
        manifestDigestSha256,
        handshakeSignatureHmac,
        measuredNegotiationMs,
        slaNegotiationMs,
        negotiationSlaMet,
        tokenExpiresAt,
        event,
        fallback: buildSes2FallbackEnvelope(
          'R26-F37 cross-org federation broker degraded; returning deterministic cached handshake envelope',
          startMs,
        ),
      };
    }

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      manifestDigestSha256,
      handshakeSignatureHmac,
      measuredNegotiationMs,
      slaNegotiationMs,
      negotiationSlaMet,
      tokenExpiresAt,
      event,
    };
  }

  public async listLinks(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async getLink(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F37 federation link ${id} not found`,
      });
    }
    return record;
  }

  public async updateLink(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateFederationLinkInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getLink(tenantId, id);

    const nextCapabilities =
      input.sharedCapabilities !== undefined
        ? normalizeSharedCapabilities(input.sharedCapabilities)
        : existing.payloadJson.sharedCapabilities;

    const nextMeasuredMs =
      input.measuredNegotiationMs ??
      (typeof existing.payloadJson.measuredNegotiationMs === 'number'
        ? existing.payloadJson.measuredNegotiationMs
        : 18);

    const slaNegotiationMs =
      typeof existing.payloadJson.slaNegotiationMs === 'number'
        ? existing.payloadJson.slaNegotiationMs
        : F37_NEGOTIATION_SLA_MS;

    const nextRevoked = input.revoked ?? Boolean(existing.payloadJson.revoked);

    const nextStatus =
      input.status ?? (nextRevoked ? 'COMPLETED' : existing.status);

    const nextPayload: Record<string, unknown> = {
      ...existing.payloadJson,
      sharedCapabilities: nextCapabilities,
      measuredNegotiationMs: nextMeasuredMs,
      negotiationSlaMet: nextMeasuredMs < slaNegotiationMs,
      revoked: nextRevoked,
    };

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      stage: nextRevoked
        ? 'FEDERATION_LINK_REVOKED'
        : 'FEDERATION_LINK_UPDATED',
      payloadJson: nextPayload,
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      event: buildCloudEvent({
        eventType: F37_EVENT_TYPE,
        source: '/api/v2/r26/f37/cross-org-federation',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          status: updated.status,
          revoked: nextRevoked,
        },
      }),
    };
  }

  public async deleteLink(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.getUsageSummary(FEATURE_CODE, tenantId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getLink(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F37_EVENT_TYPE,
        data: {
          checkpointId: cp.id,
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
        },
      })),
    );
  }
}
