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
  F31_COLD_BOOT_SLA_SECONDS,
  F31_EVENT_TYPE,
  type CreateSovereignReleaseInput,
  type SovereignImageRef,
  type UpdateSovereignReleaseInput,
} from 'src/engine/core-modules/r26-prod/batch7/f31-sovereign-helm-bundle/f31-sovereign-helm-bundle.schema';
import { TypeOrmR26Batch7StateRepository } from 'src/engine/core-modules/r26-prod/batch7/repositories/r26-batch7-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F31' as const;
const SHA256_DIGEST_REGEX = /^sha256:[a-f0-9]{64}$/i;

export type SovereignBundleManifest = {
  releaseVersion: string;
  chartName: string;
  pinnedImageCount: number;
  airGappedEgressLocked: boolean;
  bundleDigestSha256: string;
  attestationHmac: string;
  coldBootSlaMet: boolean;
};

export function validatePinnedSovereignImages(
  images: readonly SovereignImageRef[],
  internalRegistryHost: string,
  airGappedEgressLocked: boolean,
): void {
  const expectedPrefix = `${internalRegistryHost.toLowerCase()}/`;
  for (const img of images) {
    if (!SHA256_DIGEST_REGEX.test(img.digest)) {
      throw new BadRequestException({
        code: 'UNPINNED_IMAGE_DIGEST',
        message: `Image '${img.component}' must be pinned by immutable sha256:<64-hex> digest`,
      });
    }
    if (
      airGappedEgressLocked &&
      !img.repository.toLowerCase().startsWith(expectedPrefix)
    ) {
      throw new BadRequestException({
        code: 'AIRGAPPED_REGISTRY_VIOLATION',
        message: `Image '${img.component}' repository '${img.repository}' must reside in internal registry '${internalRegistryHost}'`,
      });
    }
  }
}

export function buildSovereignBundleManifest(params: {
  tenantId: string;
  input: CreateSovereignReleaseInput;
  signingSecret: string;
}): SovereignBundleManifest {
  const { input } = params;
  validatePinnedSovereignImages(
    input.images,
    input.internalRegistryHost,
    input.airGappedEgressLocked,
  );

  const sortedImages = [...input.images].sort((a, b) =>
    a.component.localeCompare(b.component),
  );
  const canonicalPayload = JSON.stringify({
    releaseVersion: input.releaseVersion,
    chartName: input.chartName,
    internalRegistryHost: input.internalRegistryHost.toLowerCase(),
    airGappedEgressLocked: input.airGappedEgressLocked,
    images: sortedImages,
    helmValuesOverrides: Object.keys(input.helmValuesOverrides)
      .sort()
      .reduce<Record<string, unknown>>((acc, k) => {
        acc[k] = input.helmValuesOverrides[k];
        return acc;
      }, {}),
  });

  const bundleDigestSha256 = createHash('sha256')
    .update(canonicalPayload, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `sovereign:${params.tenantId}:${input.releaseVersion}:${bundleDigestSha256}`,
  );

  const slaLimit = input.slaColdBootSeconds ?? F31_COLD_BOOT_SLA_SECONDS;
  return {
    releaseVersion: input.releaseVersion,
    chartName: input.chartName,
    pinnedImageCount: sortedImages.length,
    airGappedEgressLocked: input.airGappedEgressLocked,
    bundleDigestSha256,
    attestationHmac,
    coldBootSlaMet: input.measuredColdBootSeconds <= slaLimit,
  };
}

@Injectable()
export class R26F31SovereignHelmBundleService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch7StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public async createSovereignRelease(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateSovereignReleaseInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const signingSecret = this.envService.getValidatedConfig().signingSecret;

    const manifest = buildSovereignBundleManifest({
      tenantId,
      input,
      signingSecret,
    });
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const payloadJson: Record<string, unknown> = {
      releaseVersion: input.releaseVersion,
      chartName: input.chartName,
      internalRegistryHost: input.internalRegistryHost,
      airGappedEgressLocked: input.airGappedEgressLocked,
      images: input.images,
      measuredColdBootSeconds: input.measuredColdBootSeconds,
      reconciliationState: isDegraded ? 'PENDING' : 'RECONCILED',
      manifest,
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
        stage: isDegraded ? 'DEGRADED_OFFLINE_ARCHIVE' : 'GITOPS_RECONCILED',
        unitsConsumed: 1,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F31_EVENT_TYPE,
      source: '/api/v2/r26/f31/sovereign-helm-bundle',
      subject: result.record.id,
      data: {
        tenantId,
        releaseVersion: input.releaseVersion,
        bundleDigestSha256: manifest.bundleDigestSha256,
        coldBootSlaMet: manifest.coldBootSlaMet,
        replayed: result.replayed,
      },
    });

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      manifest,
      event,
      serverLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F31 GitOps controller degraded; exported signed offline Helm tarball manifest',
              startMs,
            ),
          }
        : {}),
    };
  }

  public async getRelease(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F31 sovereign release ${id} not found`,
      });
    }
    return record;
  }

  public async listReleases(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async updateRelease(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateSovereignReleaseInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getRelease(tenantId, id);
    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: input.reconciliationState ?? 'RELEASE_UPDATED',
      payloadJson: {
        ...existing.payloadJson,
        reconciliationState:
          input.reconciliationState ?? existing.payloadJson.reconciliationState,
        measuredColdBootSeconds:
          input.measuredColdBootSeconds ??
          existing.payloadJson.measuredColdBootSeconds,
      },
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      event: buildCloudEvent({
        eventType: F31_EVENT_TYPE,
        source: '/api/v2/r26/f31/sovereign-helm-bundle',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          reconciliationState: updated.payloadJson.reconciliationState,
        },
      }),
    };
  }

  public async deleteRelease(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getRelease(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F31_EVENT_TYPE,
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
