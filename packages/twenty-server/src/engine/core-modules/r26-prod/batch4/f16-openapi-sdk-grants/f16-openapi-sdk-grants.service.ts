import { createHash, randomBytes } from 'node:crypto';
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
  computeSha256AuditChecksum,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F16_EVENT_TYPE,
  type CreateApiKeyGrantInput,
  type UpdateApiKeyGrantInput,
} from 'src/engine/core-modules/r26-prod/batch4/f16-openapi-sdk-grants/f16-openapi-sdk-grants.schema';
import { TypeOrmR26Batch4StateRepository } from 'src/engine/core-modules/r26-prod/batch4/repositories/r26-batch4-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F16' as const;

type ContractCompatibilityReport = {
  compatible: boolean;
  baselineMajor: number;
  requestedMajor: number;
  removedRequiredFields: string[];
  addedFields: string[];
};

function parseMajorVersion(semver: string): number {
  const [majorRaw] = semver.split('.');
  return Number.parseInt(majorRaw ?? '0', 10);
}

export function evaluateContractCompatibility(
  baselineVersion: string,
  requestedVersion: string,
  requiredFields: string[],
  candidateFields: string[],
): ContractCompatibilityReport {
  const baselineMajor = parseMajorVersion(baselineVersion);
  const requestedMajor = parseMajorVersion(requestedVersion);
  const candidateSet = new Set(candidateFields);
  const requiredSet = new Set(requiredFields);

  const removedRequiredFields = requiredFields.filter(
    (field) => !candidateSet.has(field),
  );
  const addedFields = candidateFields.filter(
    (field) => !requiredSet.has(field),
  );

  const compatible =
    baselineMajor === requestedMajor && removedRequiredFields.length === 0;

  return {
    compatible,
    baselineMajor,
    requestedMajor,
    removedRequiredFields,
    addedFields,
  };
}

function hashApiKeyToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function mintSdkApiKey(protocol: string): {
  rawKey: string;
  keyPrefix: string;
  keyHashSha256: string;
} {
  const prefixTag = protocol === 'GRPC_PROTO3' ? 'r26_grpc_' : 'r26_sdk_';
  const entropy = randomBytes(24).toString('base64url');
  const rawKey = `${prefixTag}${entropy}`;
  return {
    rawKey,
    keyPrefix: rawKey.slice(0, 16),
    keyHashSha256: hashApiKeyToken(rawKey),
  };
}

@Injectable()
export class R26F16OpenApiSdkGrantsService {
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
          'Validated signing secret is required for R26-F16 contract signing',
      });
    }
  }

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public async createApiKeyGrant(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateApiKeyGrantInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();

    const compatibility = evaluateContractCompatibility(
      input.baselineVersion,
      input.requestedVersion,
      input.requiredFields,
      input.candidateFields,
    );

    if (!compatibility.compatible) {
      throw new BadRequestException({
        code: 'CONTRACT_BREAKING_CHANGE',
        message: `Frozen v${compatibility.baselineMajor}.x contract violation detected`,
        compatibility,
      });
    }

    const signingSecret = this.getSigningSecret();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const minted = mintSdkApiKey(input.protocol);
    const contractDigestSha256 = computeSha256AuditChecksum({
      protocol: input.protocol,
      sdkLanguage: input.sdkLanguage,
      version: input.requestedVersion,
      requiredFields: [...input.requiredFields].sort(),
      candidateFields: [...input.candidateFields].sort(),
      scopes: [...input.scopes].sort(),
    });
    const contractSignatureHmac = computeHmacSha256(
      signingSecret,
      `${tenantId}:${input.protocol}:${input.requestedVersion}:${contractDigestSha256}`,
    );

    const expiresAtIso = new Date(
      Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000,
    ).toISOString();

    const latencyMs = Number((performance.now() - startMs).toFixed(3));
    const slaMet = latencyMs <= input.slaBudgetMs;

    const payloadJson: Record<string, unknown> = {
      clientName: input.clientName,
      protocol: input.protocol,
      sdkLanguage: input.sdkLanguage,
      requestedVersion: input.requestedVersion,
      baselineVersion: input.baselineVersion,
      requiredFields: input.requiredFields,
      candidateFields: input.candidateFields,
      scopes: input.scopes,
      rateLimitPerMinute: input.rateLimitPerMinute,
      expiresAtIso,
      grantStatus: 'ACTIVE',
      keyPrefix: minted.keyPrefix,
      apiKeyHashSha256: minted.keyHashSha256,
      contractDigestSha256,
      contractSignatureHmac,
      compatibility,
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
        status: isDegraded ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        stage: isDegraded ? 'DEGRADED_GRANT_MINTED' : 'GRANT_ISSUED',
        unitsConsumed: 1,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F16_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26-f16`,
      subject: result.record.id,
      data: {
        resourceId: result.record.id,
        protocol: input.protocol,
        sdkLanguage: input.sdkLanguage,
        requestedVersion: input.requestedVersion,
        contractDigestSha256,
        keyPrefix: minted.keyPrefix,
      },
    });

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      // Plaintext API key is returned once on fresh creation and never stored in DB.
      issuedApiKey: result.replayed ? null : minted.rawKey,
      compatibility,
      latencyMs,
      slaMet,
      cloudEvent: event,
      degradedFallback: isDegraded
        ? buildSes2FallbackEnvelope(
            'Contract grant issued with local frozen v1.0 schema fallback',
            startMs,
            result.record.id,
          )
        : null,
    };
  }

  public async listGrants(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getGrantById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.findById(FEATURE_CODE, tenantId, id);
  }

  public async updateGrant(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateApiKeyGrantInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.repository.findById(FEATURE_CODE, tenantId, id);
    const basePayload = existing?.payloadJson ?? {};
    const signingSecret = this.getSigningSecret();

    let rotatedKey: string | null = null;
    const nextPayload: Record<string, unknown> = {
      ...basePayload,
      grantStatus: input.grantStatus ?? basePayload.grantStatus ?? 'ACTIVE',
      scopes: input.scopes ?? basePayload.scopes ?? [],
      rateLimitPerMinute:
        input.rateLimitPerMinute ?? basePayload.rateLimitPerMinute ?? 1200,
    };

    if (input.rotateSecret) {
      const protocol =
        typeof basePayload.protocol === 'string'
          ? basePayload.protocol
          : 'OPENAPI_3_1';
      const minted = mintSdkApiKey(protocol);
      rotatedKey = minted.rawKey;
      nextPayload.keyPrefix = minted.keyPrefix;
      nextPayload.apiKeyHashSha256 = minted.keyHashSha256;
      nextPayload.grantStatus = 'ROTATED';
      nextPayload.previousKeyHashSha256 = basePayload.apiKeyHashSha256 ?? null;
      nextPayload.contractSignatureHmac = computeHmacSha256(
        signingSecret,
        `${tenantId}:${id}:${minted.keyHashSha256}`,
      );
    }

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      tenantId,
      actorId,
      id,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing?.status ?? 'ACTIVE',
      payloadJson: nextPayload,
      stage: input.rotateSecret ? 'SECRET_ROTATED' : 'GRANT_UPDATED',
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      rotatedApiKey: rotatedKey,
    };
  }

  public async deleteGrant(tenantId: string, actorId: string, id: string) {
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
