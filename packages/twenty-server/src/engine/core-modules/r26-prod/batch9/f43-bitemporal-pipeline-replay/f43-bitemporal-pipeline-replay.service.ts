import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  HttpException,
} from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  formatSseStream,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  CreateBitemporalReplaySchema,
  F43_EVENT_TYPE,
  F43_FEATURE_CODE,
  F43_HISTORICAL_QUERY_SLA_MS,
  UpdateBitemporalReplaySchema,
  replayBitemporalPipeline,
  type BitemporalReplayResult,
  type BitemporalSlice,
} from 'src/engine/core-modules/r26-prod/batch9/f43-bitemporal-pipeline-replay/f43-bitemporal-pipeline-replay.schema';
import { TypeOrmR26Batch9StateRepository } from 'src/engine/core-modules/r26-prod/batch9/repositories/r26-batch9-state.repository';
import { type R26AuthenticatedPrincipal } from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export type F43ReplayResponse =
  | {
      status: 'DEGRADED';
      featureCode: typeof F43_FEATURE_CODE;
      fallback: R26Ses2FallbackEnvelope;
    }
  | {
      id: string;
      tenantId: string;
      featureCode: typeof F43_FEATURE_CODE;
      status: R26StateRow['status'];
      version: number;
      replayed: boolean;
      checkpointId: string | null;
      auditChecksum: string;
      slaMet: boolean;
      measuredQueryMs: number;
      slaQueryMs: number;
      replay: BitemporalReplayResult;
      event: R26CloudEvent<Record<string, unknown>>;
      record: R26StateRow;
    };

@Injectable()
export class R26F43BitemporalPipelineReplayService {
  private readonly resilience: R26TenantResilienceGuard;

  constructor(
    @Inject(TypeOrmR26Batch9StateRepository)
    private readonly stateRepo: TypeOrmR26Batch9StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
  ) {
    this.resilience = new R26TenantResilienceGuard(5, 30_000, 120, 20);
  }

  public setDegradedMode(
    principal: R26AuthenticatedPrincipal,
    degraded: boolean,
  ): {
    featureCode: typeof F43_FEATURE_CODE;
    tenantId: string;
    degraded: boolean;
  } {
    this.resilience.setTenantDegraded(principal.tenantId, degraded);
    return {
      featureCode: F43_FEATURE_CODE,
      tenantId: principal.tenantId,
      degraded,
    };
  }

  public async createReplay(
    principal: R26AuthenticatedPrincipal,
    idempotencyKey: string,
    rawBody: unknown,
  ): Promise<F43ReplayResponse> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(principal.tenantId);

    if (this.resilience.isTenantDegraded(principal.tenantId)) {
      return {
        status: 'DEGRADED',
        featureCode: F43_FEATURE_CODE,
        fallback: buildSes2FallbackEnvelope(
          'Tenant operating in degraded fallback mode for R26-F43',
          startMs,
        ),
      };
    }

    const parsed = CreateBitemporalReplaySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_REQUEST_PAYLOAD',
        message: 'Validation failed for CreateBitemporalReplaySchema',
        issues: parsed.error.issues,
      });
    }

    const dto = parsed.data;
    const { signingSecret } = this.envService.getValidatedConfig();
    const replay = replayBitemporalPipeline(
      dto.slices,
      dto.asOfValidAt,
      dto.asOfSystemAt,
      signingSecret,
    );

    const slaQueryMs = dto.slaQueryMs ?? F43_HISTORICAL_QUERY_SLA_MS;
    const slaMet = dto.measuredQueryMs < slaQueryMs;

    const payloadJson: Record<string, unknown> = {
      pipelineId: dto.pipelineId,
      partitionMonth: dto.partitionMonth,
      asOfValidAt: dto.asOfValidAt,
      asOfSystemAt: dto.asOfSystemAt,
      slices: dto.slices,
      measuredQueryMs: dto.measuredQueryMs,
      slaQueryMs,
      slaMet,
      replay,
    };

    let upsert: Awaited<ReturnType<typeof this.stateRepo.createIdempotent>>;
    try {
      upsert = await this.stateRepo.createIdempotent(F43_FEATURE_CODE, {
        tenantId: principal.tenantId,
        idempotencyKey,
        actorId: principal.actorId,
        status: slaMet ? 'COMPLETED' : 'DEGRADED',
        payloadJson,
        stage: 'REPLAY_COMPLETED',
        unitsConsumed: dto.slices.length,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(principal.tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F43_EVENT_TYPE,
      source: `/tenants/${principal.tenantId}/r26-f43`,
      subject: upsert.record.id,
      data: {
        pipelineId: dto.pipelineId,
        partitionMonth: dto.partitionMonth,
        asOfValidAt: dto.asOfValidAt,
        asOfSystemAt: dto.asOfSystemAt,
        activeRecordCount: replay.activeRecordCount,
        totalPipelineUsd: replay.totalPipelineUsd,
        snapshotDigestSha256: replay.snapshotDigestSha256,
        attestationHmacSha256: replay.attestationHmacSha256,
        replayed: upsert.replayed,
      },
    });

    return {
      id: upsert.record.id,
      tenantId: upsert.record.tenantId,
      featureCode: F43_FEATURE_CODE,
      status: upsert.record.status,
      version: upsert.record.version,
      replayed: upsert.replayed,
      checkpointId: upsert.checkpointId,
      auditChecksum: upsert.record.auditChecksum,
      slaMet,
      measuredQueryMs: dto.measuredQueryMs,
      slaQueryMs,
      replay,
      event,
      record: upsert.record,
    };
  }

  public async listReplays(
    principal: R26AuthenticatedPrincipal,
    limit?: number,
  ): Promise<{
    featureCode: typeof F43_FEATURE_CODE;
    tenantId: string;
    items: R26StateRow[];
  }> {
    this.resilience.assertRateLimit(principal.tenantId);
    const items = await this.stateRepo.listByTenant(
      F43_FEATURE_CODE,
      principal.tenantId,
      limit ?? 50,
    );
    return {
      featureCode: F43_FEATURE_CODE,
      tenantId: principal.tenantId,
      items,
    };
  }

  public async getReplayById(
    principal: R26AuthenticatedPrincipal,
    id: string,
  ): Promise<R26StateRow> {
    this.resilience.assertRateLimit(principal.tenantId);
    const record = await this.stateRepo.findById(
      F43_FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${F43_FEATURE_CODE} resource ${id} not found for tenant`,
      });
    }
    return record;
  }

  public async updateReplay(
    principal: R26AuthenticatedPrincipal,
    id: string,
    rawBody: unknown,
  ): Promise<{
    record: R26StateRow;
    replay: BitemporalReplayResult;
    event: R26CloudEvent<Record<string, unknown>>;
  }> {
    this.resilience.assertRateLimit(principal.tenantId);

    const parsed = UpdateBitemporalReplaySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_REQUEST_PAYLOAD',
        message: 'Validation failed for UpdateBitemporalReplaySchema',
        issues: parsed.error.issues,
      });
    }

    const existing = await this.getReplayById(principal, id);
    const dto = parsed.data;
    const prevPayload = existing.payloadJson;

    const nextSlices = (dto.slices ??
      (Array.isArray(prevPayload.slices)
        ? (prevPayload.slices as BitemporalSlice[])
        : [])) as BitemporalSlice[];
    const nextAsOfValidAt =
      dto.asOfValidAt ??
      (typeof prevPayload.asOfValidAt === 'string'
        ? prevPayload.asOfValidAt
        : '');
    const nextAsOfSystemAt =
      dto.asOfSystemAt ??
      (typeof prevPayload.asOfSystemAt === 'string'
        ? prevPayload.asOfSystemAt
        : '');
    const nextMeasuredQueryMs =
      dto.measuredQueryMs ??
      (typeof prevPayload.measuredQueryMs === 'number'
        ? prevPayload.measuredQueryMs
        : 62);
    const slaQueryMs =
      typeof prevPayload.slaQueryMs === 'number'
        ? prevPayload.slaQueryMs
        : F43_HISTORICAL_QUERY_SLA_MS;

    const { signingSecret } = this.envService.getValidatedConfig();
    const replay = replayBitemporalPipeline(
      nextSlices,
      nextAsOfValidAt,
      nextAsOfSystemAt,
      signingSecret,
    );
    const slaMet = nextMeasuredQueryMs < slaQueryMs;

    const nextPayload: Record<string, unknown> = {
      pipelineId: prevPayload.pipelineId,
      partitionMonth: prevPayload.partitionMonth,
      asOfValidAt: nextAsOfValidAt,
      asOfSystemAt: nextAsOfSystemAt,
      slices: nextSlices,
      measuredQueryMs: nextMeasuredQueryMs,
      slaQueryMs,
      slaMet,
      replay,
    };

    const updated = await this.stateRepo.updateOptimistic(F43_FEATURE_CODE, {
      tenantId: principal.tenantId,
      id,
      actorId: principal.actorId,
      expectedVersion: dto.expectedVersion,
      status: dto.status ?? (slaMet ? 'COMPLETED' : 'DEGRADED'),
      payloadJson: nextPayload,
      stage: 'REPLAY_UPDATED',
      unitsConsumed: Math.max(1, nextSlices.length),
    });

    const event = buildCloudEvent({
      eventType: F43_EVENT_TYPE,
      source: `/tenants/${principal.tenantId}/r26-f43`,
      subject: updated.id,
      data: {
        version: updated.version,
        asOfValidAt: nextAsOfValidAt,
        asOfSystemAt: nextAsOfSystemAt,
        activeRecordCount: replay.activeRecordCount,
        totalPipelineUsd: replay.totalPipelineUsd,
        snapshotDigestSha256: replay.snapshotDigestSha256,
        attestationHmacSha256: replay.attestationHmacSha256,
      },
    });

    return { record: updated, replay, event };
  }

  public async deleteReplay(
    principal: R26AuthenticatedPrincipal,
    id: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    this.resilience.assertRateLimit(principal.tenantId);
    return this.stateRepo.deleteCascading(
      F43_FEATURE_CODE,
      principal.tenantId,
      id,
      principal.actorId,
    );
  }

  public async getUsage(principal: R26AuthenticatedPrincipal): Promise<{
    featureCode: typeof F43_FEATURE_CODE;
    tenantId: string;
    totalUnits: number;
    totalEvents: number;
  }> {
    this.resilience.assertRateLimit(principal.tenantId);
    const summary = await this.stateRepo.getUsageSummary(
      F43_FEATURE_CODE,
      principal.tenantId,
    );
    return {
      featureCode: F43_FEATURE_CODE,
      tenantId: principal.tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
  }

  public async streamReplayCheckpoints(
    principal: R26AuthenticatedPrincipal,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(principal.tenantId);
    const record = await this.getReplayById(principal, id);
    const checkpoints = await this.stateRepo.listCheckpoints(
      F43_FEATURE_CODE,
      principal.tenantId,
      id,
    );

    const frames = checkpoints.map((ckpt) => ({
      id: ckpt.id,
      event: F43_EVENT_TYPE,
      data: {
        resourceId: record.id,
        sequenceNo: ckpt.sequenceNo,
        stage: ckpt.stage,
        digestSha256: ckpt.digestSha256,
        status: record.status,
      },
    }));

    return formatSseStream(frames);
  }
}
