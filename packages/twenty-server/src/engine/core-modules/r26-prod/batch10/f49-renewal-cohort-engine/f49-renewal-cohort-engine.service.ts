import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  HttpException,
} from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  computeSha256AuditChecksum,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  CreateRenewalCohortSchema,
  F49DegradedModeSchema,
  UpdateRenewalCohortSchema,
} from 'src/engine/core-modules/r26-prod/batch10/f49-renewal-cohort-engine/f49-renewal-cohort-engine.schema';
import { TypeOrmR26Batch10StateRepository } from 'src/engine/core-modules/r26-prod/batch10/repositories/r26-batch10-state.repository';
import { type R26AuthenticatedPrincipal } from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export const R26_F49_FEATURE_CODE = 'R26-F49' as const;
export const R26_F49_EVENT_TYPE =
  'com.meridian.r26.multi_year_renewal_expansion_contraction_cohort_engine.v1' as const;
export const R26_F49_EVENT_SOURCE =
  'rj-twenty-salesforce/r26-f49-renewal-cohort-engine' as const;

export interface CohortRetentionComputationInput {
  cohortPeriod: string;
  termYears: number;
  startingArrUsd: number;
  expansionArrUsd: number;
  contractionArrUsd: number;
  churnArrUsd: number;
  r20LedgerArrUsd?: number;
  reconcileToleranceUsd: number;
}

export interface CohortRetentionResult {
  cohortPeriod: string;
  termYears: number;
  startingArrUsd: number;
  expansionArrUsd: number;
  contractionArrUsd: number;
  churnArrUsd: number;
  endingArrUsd: number;
  grrPct: number;
  nrrPct: number;
  r20LedgerArrUsd: number | null;
  reconcileToleranceUsd: number;
  r20ParityVerified: boolean | null;
  cohortDigestSha256: string;
  hmacAttestation: string;
}

export interface F49CreateResult {
  record: R26StateRow;
  replayed: boolean;
  checkpointId: string | null;
  retention: CohortRetentionResult;
  event: R26CloudEvent<Record<string, unknown>>;
  fallback?: R26Ses2FallbackEnvelope;
}

export interface F49ListResult {
  items: R26StateRow[];
  count: number;
}

export interface F49UsageResult {
  featureCode: typeof R26_F49_FEATURE_CODE;
  tenantId: string;
  totalUnits: number;
  totalEvents: number;
}

export interface F49DegradedModeResult {
  tenantId: string;
  degraded: boolean;
}

export interface F49UpdateResult {
  record: R26StateRow;
  retention: CohortRetentionResult;
  event: R26CloudEvent<Record<string, unknown>>;
}

export interface F49DeleteResult {
  deleted: true;
  id: string;
  checkpointsRemoved: number;
}

function roundToTwoDecimals(value: number): number {
  return Number(value.toFixed(2));
}

export function computeCohortRetention(
  input: CohortRetentionComputationInput,
  signingSecret: string,
  tenantId = 'global',
): CohortRetentionResult {
  if (input.contractionArrUsd + input.churnArrUsd > input.startingArrUsd) {
    throw new BadRequestException({
      code: 'RETENTION_LOSS_EXCEEDS_STARTING_ARR',
      message: 'contractionArrUsd + churnArrUsd must not exceed startingArrUsd',
    });
  }

  const endingArrUsd = roundToTwoDecimals(
    input.startingArrUsd +
      input.expansionArrUsd -
      input.contractionArrUsd -
      input.churnArrUsd,
  );
  const rawGrr =
    ((input.startingArrUsd - input.contractionArrUsd - input.churnArrUsd) /
      input.startingArrUsd) *
    100;
  const grrPct = roundToTwoDecimals(Math.min(100, Math.max(0, rawGrr)));
  const nrrPct = roundToTwoDecimals(
    (endingArrUsd / input.startingArrUsd) * 100,
  );

  const hasR20Ledger = input.r20LedgerArrUsd !== undefined;
  const r20ParityVerified = hasR20Ledger
    ? Math.abs(endingArrUsd - (input.r20LedgerArrUsd as number)) <=
      input.reconcileToleranceUsd
    : null;

  const digestPayload = {
    featureCode: R26_F49_FEATURE_CODE,
    tenantId,
    cohortPeriod: input.cohortPeriod,
    termYears: input.termYears,
    startingArrUsd: input.startingArrUsd,
    expansionArrUsd: input.expansionArrUsd,
    contractionArrUsd: input.contractionArrUsd,
    churnArrUsd: input.churnArrUsd,
    endingArrUsd,
    grrPct,
    nrrPct,
    r20LedgerArrUsd: input.r20LedgerArrUsd ?? null,
    reconcileToleranceUsd: input.reconcileToleranceUsd,
    r20ParityVerified,
  };

  const cohortDigestSha256 = computeSha256AuditChecksum(digestPayload);
  const hmacAttestation = computeHmacSha256(signingSecret, cohortDigestSha256);

  return {
    cohortPeriod: input.cohortPeriod,
    termYears: input.termYears,
    startingArrUsd: input.startingArrUsd,
    expansionArrUsd: input.expansionArrUsd,
    contractionArrUsd: input.contractionArrUsd,
    churnArrUsd: input.churnArrUsd,
    endingArrUsd,
    grrPct,
    nrrPct,
    r20LedgerArrUsd: input.r20LedgerArrUsd ?? null,
    reconcileToleranceUsd: input.reconcileToleranceUsd,
    r20ParityVerified,
    cohortDigestSha256,
    hmacAttestation,
  };
}

@Injectable()
export class R26F49RenewalCohortEngineService {
  private readonly resilience: R26TenantResilienceGuard;

  constructor(
    @Inject(TypeOrmR26Batch10StateRepository)
    private readonly stateRepo: TypeOrmR26Batch10StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
  ) {
    this.resilience = new R26TenantResilienceGuard(5, 30_000, 120, 20);
  }

  public async createCohort(
    principal: R26AuthenticatedPrincipal,
    idempotencyKey: string,
    rawBody: unknown,
  ): Promise<F49CreateResult> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(principal.tenantId);

    const parsed = CreateRenewalCohortSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_COHORT_PAYLOAD',
        message: parsed.error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; '),
      });
    }

    const { signingSecret } = this.envService.getValidatedConfig();
    const retention = computeCohortRetention(
      parsed.data,
      signingSecret,
      principal.tenantId,
    );

    const degraded = this.resilience.isTenantDegraded(principal.tenantId);
    const status = degraded ? 'DEGRADED' : 'ACTIVE';

    const payloadJson: Record<string, unknown> = {
      cohortPeriod: retention.cohortPeriod,
      termYears: retention.termYears,
      startingArrUsd: retention.startingArrUsd,
      expansionArrUsd: retention.expansionArrUsd,
      contractionArrUsd: retention.contractionArrUsd,
      churnArrUsd: retention.churnArrUsd,
      endingArrUsd: retention.endingArrUsd,
      grrPct: retention.grrPct,
      nrrPct: retention.nrrPct,
      r20LedgerArrUsd: retention.r20LedgerArrUsd,
      reconcileToleranceUsd: retention.reconcileToleranceUsd,
      r20ParityVerified: retention.r20ParityVerified,
      cohortDigestSha256: retention.cohortDigestSha256,
      hmacAttestation: retention.hmacAttestation,
    };

    let result: Awaited<ReturnType<typeof this.stateRepo.createIdempotent>>;
    try {
      result = await this.stateRepo.createIdempotent(R26_F49_FEATURE_CODE, {
        tenantId: principal.tenantId,
        idempotencyKey,
        actorId: principal.actorId,
        status,
        payloadJson,
        stage: degraded ? 'DEGRADED_COHORT_SNAPSHOT' : 'COHORT_COMPUTED',
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(principal.tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: R26_F49_EVENT_TYPE,
      source: R26_F49_EVENT_SOURCE,
      subject: `${principal.tenantId}/${result.record.id}`,
      data: {
        featureCode: R26_F49_FEATURE_CODE,
        recordId: result.record.id,
        tenantId: principal.tenantId,
        replayed: result.replayed,
        cohortPeriod: retention.cohortPeriod,
        endingArrUsd: retention.endingArrUsd,
        grrPct: retention.grrPct,
        nrrPct: retention.nrrPct,
        cohortDigestSha256: retention.cohortDigestSha256,
      },
    });

    if (degraded) {
      return {
        record: result.record,
        replayed: result.replayed,
        checkpointId: result.checkpointId,
        retention,
        event,
        fallback: buildSes2FallbackEnvelope(
          'Tenant degraded mode enabled for R26-F49 cohort engine',
          startMs,
        ),
      };
    }

    return {
      record: result.record,
      replayed: result.replayed,
      checkpointId: result.checkpointId,
      retention,
      event,
    };
  }

  public async listCohorts(
    principal: R26AuthenticatedPrincipal,
    limit = 50,
  ): Promise<F49ListResult> {
    this.resilience.assertRateLimit(principal.tenantId);
    const items = await this.stateRepo.listByTenant(
      R26_F49_FEATURE_CODE,
      principal.tenantId,
      limit,
    );
    return { items, count: items.length };
  }

  public async getUsage(
    principal: R26AuthenticatedPrincipal,
  ): Promise<F49UsageResult> {
    this.resilience.assertRateLimit(principal.tenantId);
    const summary = await this.stateRepo.getUsageSummary(
      R26_F49_FEATURE_CODE,
      principal.tenantId,
    );
    return {
      featureCode: R26_F49_FEATURE_CODE,
      tenantId: principal.tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
  }

  public setDegradedMode(
    principal: R26AuthenticatedPrincipal,
    rawBody: unknown,
  ): F49DegradedModeResult {
    this.resilience.assertRateLimit(principal.tenantId);
    const parsed = F49DegradedModeSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DEGRADED_MODE_PAYLOAD',
        message: 'degraded boolean is required',
      });
    }
    this.resilience.setTenantDegraded(principal.tenantId, parsed.data.degraded);
    return {
      tenantId: principal.tenantId,
      degraded: this.resilience.isTenantDegraded(principal.tenantId),
    };
  }

  public async getCohortById(
    principal: R26AuthenticatedPrincipal,
    id: string,
  ): Promise<R26StateRow> {
    this.resilience.assertRateLimit(principal.tenantId);
    const record = await this.stateRepo.findById(
      R26_F49_FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${R26_F49_FEATURE_CODE} resource ${id} not found for tenant`,
      });
    }
    return record;
  }

  public async streamCohortEvents(
    principal: R26AuthenticatedPrincipal,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(principal.tenantId);
    const record = await this.getCohortById(principal, id);
    const checkpoints = await this.stateRepo.listCheckpoints(
      R26_F49_FEATURE_CODE,
      principal.tenantId,
      id,
    );

    const events: Array<{
      id: string;
      event: string;
      data: Record<string, unknown>;
    }> = checkpoints.map((ckpt) => ({
      id: ckpt.id,
      event: 'cohort.checkpoint',
      data: {
        sequenceNo: ckpt.sequenceNo,
        stage: ckpt.stage,
        digestSha256: ckpt.digestSha256,
        metadata: ckpt.metadataJson,
      },
    }));

    events.push({
      id: record.id,
      event: 'cohort.summary',
      data: {
        id: record.id,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
        payload: record.payloadJson,
      },
    });

    events.push({
      id: `${record.id}-done`,
      event: 'done',
      data: {
        id: record.id,
        featureCode: R26_F49_FEATURE_CODE,
      },
    });

    return formatSseStream(events);
  }

  public async updateCohort(
    principal: R26AuthenticatedPrincipal,
    id: string,
    rawBody: unknown,
  ): Promise<F49UpdateResult> {
    this.resilience.assertRateLimit(principal.tenantId);
    const parsed = UpdateRenewalCohortSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_COHORT_UPDATE_PAYLOAD',
        message: parsed.error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; '),
      });
    }

    const existing = await this.getCohortById(principal, id);
    const prev = existing.payloadJson;

    const cohortPeriod = String(prev.cohortPeriod);
    const termYears = Number(prev.termYears);
    const startingArrUsd = Number(prev.startingArrUsd);
    const expansionArrUsd =
      parsed.data.expansionArrUsd ?? Number(prev.expansionArrUsd ?? 0);
    const contractionArrUsd =
      parsed.data.contractionArrUsd ?? Number(prev.contractionArrUsd ?? 0);
    const churnArrUsd =
      parsed.data.churnArrUsd ?? Number(prev.churnArrUsd ?? 0);
    const prevR20 =
      typeof prev.r20LedgerArrUsd === 'number'
        ? prev.r20LedgerArrUsd
        : undefined;
    const r20LedgerArrUsd =
      parsed.data.r20LedgerArrUsd !== undefined
        ? parsed.data.r20LedgerArrUsd
        : prevR20;
    const reconcileToleranceUsd = Number(prev.reconcileToleranceUsd ?? 0.01);

    const { signingSecret } = this.envService.getValidatedConfig();
    const retention = computeCohortRetention(
      {
        cohortPeriod,
        termYears,
        startingArrUsd,
        expansionArrUsd,
        contractionArrUsd,
        churnArrUsd,
        r20LedgerArrUsd,
        reconcileToleranceUsd,
      },
      signingSecret,
      principal.tenantId,
    );

    const nextPayload: Record<string, unknown> = {
      cohortPeriod: retention.cohortPeriod,
      termYears: retention.termYears,
      startingArrUsd: retention.startingArrUsd,
      expansionArrUsd: retention.expansionArrUsd,
      contractionArrUsd: retention.contractionArrUsd,
      churnArrUsd: retention.churnArrUsd,
      endingArrUsd: retention.endingArrUsd,
      grrPct: retention.grrPct,
      nrrPct: retention.nrrPct,
      r20LedgerArrUsd: retention.r20LedgerArrUsd,
      reconcileToleranceUsd: retention.reconcileToleranceUsd,
      r20ParityVerified: retention.r20ParityVerified,
      cohortDigestSha256: retention.cohortDigestSha256,
      hmacAttestation: retention.hmacAttestation,
    };

    const updated = await this.stateRepo.updateOptimistic(
      R26_F49_FEATURE_CODE,
      {
        tenantId: principal.tenantId,
        id,
        actorId: principal.actorId,
        expectedVersion: parsed.data.expectedVersion,
        status: parsed.data.status,
        payloadJson: nextPayload,
        stage: 'COHORT_UPDATED',
        unitsConsumed: 1,
      },
    );

    const event = buildCloudEvent({
      eventType: R26_F49_EVENT_TYPE,
      source: R26_F49_EVENT_SOURCE,
      subject: `${principal.tenantId}/${updated.id}`,
      data: {
        featureCode: R26_F49_FEATURE_CODE,
        recordId: updated.id,
        tenantId: principal.tenantId,
        version: updated.version,
        endingArrUsd: retention.endingArrUsd,
        grrPct: retention.grrPct,
        nrrPct: retention.nrrPct,
        cohortDigestSha256: retention.cohortDigestSha256,
      },
    });

    return { record: updated, retention, event };
  }

  public async deleteCohort(
    principal: R26AuthenticatedPrincipal,
    id: string,
  ): Promise<F49DeleteResult> {
    this.resilience.assertRateLimit(principal.tenantId);
    return this.stateRepo.deleteCascading(
      R26_F49_FEATURE_CODE,
      principal.tenantId,
      id,
      principal.actorId,
    );
  }
}
