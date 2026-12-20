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
  F41_EVENT_TYPE,
  F41_ROLLUP_SLA_MS,
  type CreatePolymorphicObjectInput,
  type RollupFieldDefinition,
  type UpdatePolymorphicObjectInput,
} from 'src/engine/core-modules/r26-prod/batch9/f41-polymorphic-objects-rollups/f41-polymorphic-objects-rollups.schema';
import { TypeOrmR26Batch9StateRepository } from 'src/engine/core-modules/r26-prod/batch9/repositories/r26-batch9-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F41' as const;

export type PolymorphicRollupManifest = {
  objectApiName: string;
  targetCount: number;
  computedRollups: Record<string, number>;
  schemaDigestSha256: string;
  attestationHmac: string;
  rollupSlaMet: boolean;
};

export function evaluateComputedRollups(
  rollups: readonly RollupFieldDefinition[],
): Record<string, number> {
  const seen = new Set<string>();
  const computed: Record<string, number> = {};

  for (const rollup of rollups) {
    if (seen.has(rollup.fieldApiName)) {
      throw new BadRequestException({
        code: 'DUPLICATE_ROLLUP_FIELD',
        message: `Duplicate rollup field '${rollup.fieldApiName}'`,
      });
    }
    seen.add(rollup.fieldApiName);

    const vals = rollup.sampleValues;
    let value = 0;
    if (rollup.aggregation === 'COUNT') {
      value = vals.length;
    } else if (vals.length > 0) {
      switch (rollup.aggregation) {
        case 'SUM':
          value = vals.reduce((acc, v) => acc + v, 0);
          break;
        case 'AVG':
          value = vals.reduce((acc, v) => acc + v, 0) / vals.length;
          break;
        case 'MIN':
          value = Math.min(...vals);
          break;
        case 'MAX':
          value = Math.max(...vals);
          break;
      }
    }
    computed[rollup.fieldApiName] = Number(value.toFixed(4));
  }

  return computed;
}

export function buildPolymorphicRollupManifest(params: {
  tenantId: string;
  objectApiName: string;
  polymorphicTargets: readonly string[];
  rollups: readonly RollupFieldDefinition[];
  measuredRollupMs: number;
  slaRollupMs: number;
  signingSecret: string;
}): PolymorphicRollupManifest {
  const computedRollups = evaluateComputedRollups(params.rollups);
  const canonicalPayload = JSON.stringify({
    objectApiName: params.objectApiName,
    polymorphicTargets: [...params.polymorphicTargets].sort(),
    computedRollups,
  });

  const schemaDigestSha256 = createHash('sha256')
    .update(canonicalPayload, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `polymorphic-rollup:${params.tenantId}:${params.objectApiName}:${schemaDigestSha256}`,
  );

  return {
    objectApiName: params.objectApiName,
    targetCount: params.polymorphicTargets.length,
    computedRollups,
    schemaDigestSha256,
    attestationHmac,
    rollupSlaMet: params.measuredRollupMs < params.slaRollupMs,
  };
}

@Injectable()
export class R26F41PolymorphicObjectsRollupsService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch9StateRepository,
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

  public async createObjectRollup(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreatePolymorphicObjectInput,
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
          'Online rollup trigger degraded; serving cached polymorphic object metadata',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F41_EVENT_TYPE,
          source: '/api/v2/r26/f41/polymorphic-objects-rollups',
          subject: idempotencyKey,
          data: {
            tenantId,
            degraded: true,
            objectApiName: input.objectApiName,
          },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildPolymorphicRollupManifest({
      tenantId,
      objectApiName: input.objectApiName,
      polymorphicTargets: input.polymorphicTargets,
      rollups: input.rollups,
      measuredRollupMs: input.measuredRollupMs,
      slaRollupMs: input.slaRollupMs,
      signingSecret: secret,
    });

    const payloadJson = {
      objectApiName: input.objectApiName,
      polymorphicTargets: input.polymorphicTargets,
      rollups: input.rollups,
      onlineTriggerMode: input.onlineTriggerMode,
      measuredRollupMs: input.measuredRollupMs,
      slaRollupMs: input.slaRollupMs,
      manifest,
      slaMet: manifest.rollupSlaMet,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: manifest.rollupSlaMet ? 'ACTIVE' : 'DEGRADED',
        payloadJson,
        stage: 'ROLLUP_SCHEMA_REGISTERED',
        unitsConsumed: input.rollups.length,
      });
    } catch (error) {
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
        eventType: F41_EVENT_TYPE,
        source: '/api/v2/r26/f41/polymorphic-objects-rollups',
        subject: result.record.id,
        data: {
          tenantId,
          objectApiName: manifest.objectApiName,
          schemaDigestSha256: manifest.schemaDigestSha256,
          rollupSlaMet: manifest.rollupSlaMet,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listObjectRollups(tenantId: string, limit = 50) {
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

  public async getObjectRollup(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const found = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} polymorphic object ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updateObjectRollup(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdatePolymorphicObjectInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getObjectRollup(tenantId, id);
    const current = existing.payloadJson;

    const objectApiName = String(current['objectApiName'] ?? 'customObject');
    const nextTargets =
      input.polymorphicTargets ??
      (current['polymorphicTargets'] as string[] | undefined) ??
      [];
    const nextRollups =
      input.rollups ??
      (current['rollups'] as RollupFieldDefinition[] | undefined) ??
      [];
    const nextRollupMs =
      input.measuredRollupMs ?? Number(current['measuredRollupMs'] ?? 24);
    const slaRollupMs = Number(current['slaRollupMs'] ?? F41_ROLLUP_SLA_MS);

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildPolymorphicRollupManifest({
      tenantId,
      objectApiName,
      polymorphicTargets: nextTargets,
      rollups: nextRollups,
      measuredRollupMs: nextRollupMs,
      slaRollupMs,
      signingSecret: secret,
    });

    const nextPayload: Record<string, unknown> = {
      ...current,
      polymorphicTargets: nextTargets,
      rollups: nextRollups,
      measuredRollupMs: nextRollupMs,
      manifest,
      slaMet: manifest.rollupSlaMet,
    };

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? (manifest.rollupSlaMet ? 'ACTIVE' : 'DEGRADED'),
      payloadJson: nextPayload,
      stage: 'ROLLUP_SCHEMA_UPDATED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      manifest,
      event: buildCloudEvent({
        eventType: F41_EVENT_TYPE,
        source: '/api/v2/r26/f41/polymorphic-objects-rollups',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          schemaDigestSha256: manifest.schemaDigestSha256,
        },
      }),
    };
  }

  public async deleteObjectRollup(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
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
    const existing = await this.getObjectRollup(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      existing.id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: 'r26.f41.checkpoint',
        data: {
          id: cp.id,
          stage: cp.stage,
          sequenceNo: cp.sequenceNo,
          digestSha256: cp.digestSha256,
        },
      })),
    );
  }
}
