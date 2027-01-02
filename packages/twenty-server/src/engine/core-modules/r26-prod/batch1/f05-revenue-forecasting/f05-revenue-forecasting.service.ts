import { z } from 'zod';
import { Inject as InjectGuard } from '@nestjs/common';
import {
  BadRequestException,
  ServiceUnavailableException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  HttpException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import {
  type R26FeatureCode,
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  CreateRevenueForecastSchema,
  PipelineDealSchema,
  DegradedModeToggleSchema,
  UpdateRevenueForecastSchema,
  type CreateRevenueForecastInput,
  type PipelineDealInput,
  type RuleEdgeInput,
  type UpdateRevenueForecastInput,
} from 'src/engine/core-modules/r26-prod/batch1/f05-revenue-forecasting/f05-revenue-forecasting.schema';
import {
  TypeOrmR26Batch1StateRepository,
  type R26FeatureStateStorePort,
} from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeSha256AuditChecksum,
  formatSseStream,
  validateDagAcyclic,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import { type R26AuthenticatedPrincipal } from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

export const R26_F05_FEATURE_CODE: R26FeatureCode = 'R26-F05';
export const R26_F05_CLOUD_EVENT_TYPE =
  'com.meridian.r26.ai_revenue_forecasting_pipeline_bi.v1';
export const R26_F05_CLOUD_EVENT_SOURCE =
  '/api/v2/rj_twenty_salesforce/ai-revenue-forecasting-pipeline-bi';
export const R26_F05_RESILIENCE_GUARD_TOKEN = 'R26_F05_RESILIENCE_GUARD';

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;

export interface RevenueForecastMetrics {
  readonly commitCents: number;
  readonly bestCaseCents: number;
  readonly weightedPipelineCents: number;
  readonly totalPipelineCents: number;
  readonly varianceRatio: number;
  readonly governanceCeilingCents: number;
  readonly governanceBoundaryBreached: boolean;
  readonly computationMode:
    | 'DETERMINISTIC_WEIGHTED'
    | 'DEGRADED_WEIGHTED_AVERAGE';
}

export interface RevenueForecastPayload {
  readonly fiscalQuarter: string;
  readonly snapshot?: { id: string; revision: number; modelVersion: string };
  readonly pipelineDeals: readonly PipelineDealInput[];
  readonly ruleNodes: readonly string[];
  readonly ruleEdges: readonly RuleEdgeInput[];
  readonly topologicalRuleOrder: readonly string[];
  readonly governanceCeilingCents: number;
  readonly metrics: RevenueForecastMetrics;
}

export interface RevenueForecastMutationResult {
  readonly record: R26StateRow;
  readonly forecast: RevenueForecastPayload;
  readonly replayed?: boolean;
  readonly checkpointId?: string | null;
  readonly cloudEvent: R26CloudEvent<Record<string, unknown>>;
  readonly degradedFallbackUsed: boolean;
  readonly fallbackEnvelope?: R26Ses2FallbackEnvelope;
  readonly latencyMs: number;
}

export interface RevenueForecastReadResult {
  readonly record: R26StateRow;
  readonly forecast: RevenueForecastPayload;
  readonly latencyMs: number;
}

export interface RevenueForecastListResult {
  readonly items: readonly {
    readonly record: R26StateRow;
    readonly forecast: RevenueForecastPayload;
  }[];
  readonly count: number;
  readonly latencyMs: number;
}

export interface RevenueForecastDeleteResult {
  readonly deleted: true;
  readonly id: string;
  readonly checkpointsRemoved: number;
  readonly cloudEvent: R26CloudEvent<Record<string, unknown>>;
  readonly latencyMs: number;
}

export interface AuditChainVerificationResult {
  readonly valid: boolean;
  readonly resourceId: string;
  readonly tenantId: string;
  readonly checkpointsVerified: number;
  readonly latestDigestSha256: string | null;
  readonly brokenAtSequence: number | null;
  readonly reason: string | null;
  readonly latencyMs: number;
}

export interface DegradedModeUpdateResult {
  readonly tenantId: string;
  readonly degraded: boolean;
  readonly latencyMs: number;
}

export interface UsageSummaryResult {
  readonly featureCode: R26FeatureCode;
  readonly tenantId: string;
  readonly totalUnits: number;
  readonly totalEvents: number;
  readonly latencyMs: number;
}

function measureLatencyMs(startedAtMs: number): number {
  return Math.max(0.01, Number((performance.now() - startedAtMs).toFixed(3)));
}

function parseOrThrowBadRequest<T>(
  schema: {
    safeParse: (input: unknown) =>
      | { success: true; data: T }
      | {
          success: false;
          error: {
            issues: readonly {
              path: readonly (string | number | symbol)[];
              message: string;
            }[];
          };
        };
  },
  rawInput: unknown,
): T {
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: 'Request payload failed schema validation',
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

function assertDagAcyclicOrThrow(
  ruleNodes: readonly string[],
  ruleEdges: readonly RuleEdgeInput[],
): string[] {
  const dagResult = validateDagAcyclic(ruleNodes, ruleEdges);
  if (!dagResult.valid) {
    throw new BadRequestException({
      code: 'DAG_CYCLE_DETECTED',
      message: `Cyclic forecast governance rule graph detected involving nodes: ${dagResult.cycleNodes.join(', ')}`,
      cycleNodes: dagResult.cycleNodes,
    });
  }
  return dagResult.topologicalOrder;
}

function computeForecastMetrics(
  pipelineDeals: readonly PipelineDealInput[],
  governanceCeilingCents: number,
  degraded: boolean,
): RevenueForecastMetrics {
  let totalPipelineCents = 0;
  let commitCents = 0;
  let bestCaseCents = 0;
  let exactWeightedSum = 0;
  let probabilitySum = 0;

  for (const deal of pipelineDeals) {
    const normalizedStage = deal.stage.trim().toUpperCase();
    totalPipelineCents += deal.amountCents;
    if (!Number.isSafeInteger(totalPipelineCents)) {
      throw new BadRequestException('Forecast amount overflow');
    }
    probabilitySum += deal.winProbability;
    exactWeightedSum += deal.amountCents * deal.winProbability;

    if (
      normalizedStage === 'COMMIT' ||
      normalizedStage === 'CLOSED_WON' ||
      deal.winProbability >= 0.8
    ) {
      commitCents += deal.amountCents;
    }

    if (
      normalizedStage !== 'CLOSED_LOST' &&
      (deal.winProbability >= 0.5 ||
        normalizedStage === 'BEST_CASE' ||
        normalizedStage === 'COMMIT' ||
        normalizedStage === 'CLOSED_WON')
    ) {
      bestCaseCents += deal.amountCents;
    }
  }

  let weightedPipelineCents: number;
  if (degraded) {
    // [SES-2] Deterministic weighted-average fallback when tenant is degraded
    const averageProbability =
      pipelineDeals.length > 0 ? probabilitySum / pipelineDeals.length : 0;
    weightedPipelineCents = Math.round(totalPipelineCents * averageProbability);
  } else {
    weightedPipelineCents = Math.round(exactWeightedSum);
  }

  const varianceRatio =
    bestCaseCents > 0
      ? Number(((bestCaseCents - commitCents) / bestCaseCents).toFixed(4))
      : 0;

  // Fail-closed governance boundary check
  const governanceBoundaryBreached =
    weightedPipelineCents > governanceCeilingCents;

  return {
    commitCents,
    bestCaseCents,
    weightedPipelineCents,
    totalPipelineCents,
    varianceRatio,
    governanceCeilingCents,
    governanceBoundaryBreached,
    computationMode: degraded
      ? 'DEGRADED_WEIGHTED_AVERAGE'
      : 'DETERMINISTIC_WEIGHTED',
  };
}

function extractForecastPayload(record: R26StateRow): RevenueForecastPayload {
  return record.payloadJson as unknown as RevenueForecastPayload;
}

@Injectable()
export class R26F05RevenueForecastService {
  private readonly resilienceGuard: R26TenantResilienceGuard;

  constructor(
    @Inject(TypeOrmR26Batch1StateRepository)
    private readonly stateRepo: R26FeatureStateStorePort,
    @InjectGuard(R26TenantResilienceGuard)
    resilienceGuard: R26TenantResilienceGuard,
  ) {
    this.resilienceGuard = resilienceGuard;
  }

  public async importSnapshot(
    principal: R26AuthenticatedPrincipal,
    body: unknown,
  ) {
    const parsed = z
      .object({
        snapshotId: z.string().trim().min(1).max(128),
        revision: z.number().int().positive(),
        fiscalQuarter: z.string().regex(/^Q[1-4]-20\d{2}$/),
        governanceCeilingCents: z.number().int().positive(),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid snapshot request');
    }
    const { snapshotId, revision, fiscalQuarter, governanceCeilingCents } =
      parsed.data;
    const { tenantId, actorId } = principal;
    const url = process.env.R26_R37_FORECAST_URL,
      token = process.env.R26_R37_FORECAST_TOKEN;
    if (
      !url ||
      !token ||
      !URL.canParse(url) ||
      new URL(url).protocol !== 'https:'
    ) {
      throw new ServiceUnavailableException('Forecast snapshot unavailable');
    }
    const snapshot = z.object({
      tenantId: z.literal(tenantId),
      actorId: z.literal(actorId),
      authorized: z.literal(true),
      snapshotId: z.literal(snapshotId),
      revision: z.literal(revision),
      fiscalQuarter: z.literal(fiscalQuarter),
      modelVersion: z.string().min(1),
      pipelineDeals: z.array(PipelineDealSchema).min(1).max(5000),
      totalCents: z.number().int().nonnegative(),
    });
    const result = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        tenantId,
        actorId,
        snapshotId,
        revision,
        fiscalQuarter,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    })
      .then(async (response) =>
        response.ok ? snapshot.safeParse(await response.json()) : null,
      )
      .catch(() => null);
    if (!result?.success) {
      throw new ServiceUnavailableException('Invalid R37 snapshot');
    }
    const { pipelineDeals, totalCents, modelVersion } = result.data;
    if (
      pipelineDeals.reduce((n, v) => n + v.amountCents, 0) !== totalCents ||
      new Set(pipelineDeals.map((v) => v.dealId)).size !== pipelineDeals.length
    ) {
      throw new ConflictException('Inconsistent deal snapshot');
    }
    return this.createForecast(
      principal,
      {
        fiscalQuarter,
        governanceCeilingCents,
        pipelineDeals,
        idempotencyKey: 'r37:' + snapshotId + ':' + revision,
      },
      { id: snapshotId, revision, modelVersion },
    );
  }
  public async createForecast(
    principal: R26AuthenticatedPrincipal,
    rawInput: unknown,
    snapshot?: RevenueForecastPayload['snapshot'],
  ): Promise<RevenueForecastMutationResult> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const input: CreateRevenueForecastInput = parseOrThrowBadRequest(
      CreateRevenueForecastSchema,
      rawInput,
    );

    const topologicalRuleOrder = assertDagAcyclicOrThrow(
      input.ruleNodes,
      input.ruleEdges,
    );

    const isDegraded = await this.resilienceGuard.isTenantDegraded(
      principal.tenantId,
    );
    const metrics = computeForecastMetrics(
      input.pipelineDeals,
      input.governanceCeilingCents,
      isDegraded,
    );

    const forecastPayload: RevenueForecastPayload = {
      ...(snapshot ? { snapshot } : {}),
      fiscalQuarter: input.fiscalQuarter,
      pipelineDeals: input.pipelineDeals,
      ruleNodes: input.ruleNodes,
      ruleEdges: input.ruleEdges,
      topologicalRuleOrder,
      governanceCeilingCents: input.governanceCeilingCents,
      metrics,
    };

    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'ACTIVE';
    const idempotencyKey =
      input.idempotencyKey ?? `f05:${input.fiscalQuarter}:${randomUUID()}`;

    let upsert: Awaited<ReturnType<typeof this.stateRepo.createIdempotent>>;
    try {
      upsert = await this.stateRepo.createIdempotent(R26_F05_FEATURE_CODE, {
        requestPayload: { ...input, snapshot },
        tenantId: principal.tenantId,
        idempotencyKey,
        actorId: principal.actorId,
        status,
        payloadJson: forecastPayload as unknown as Record<string, unknown>,
        stage: isDegraded ? 'DEGRADED_FALLBACK_COMPUTED' : 'FORECAST_COMPUTED',
        unitsConsumed: Math.max(1, input.pipelineDeals.length),
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        await this.resilienceGuard.recordFailure(principal.tenantId);
      }
      throw error;
    }

    const persistedForecast = extractForecastPayload(upsert.record);
    const fallbackEnvelope = isDegraded
      ? buildSes2FallbackEnvelope(
          'Tenant operating in degraded mode; deterministic weighted-average forecast fallback applied',
          startedAtMs,
        )
      : undefined;

    const latencyMs = measureLatencyMs(startedAtMs);
    const cloudEvent = buildCloudEvent({
      eventType: R26_F05_CLOUD_EVENT_TYPE,
      source: R26_F05_CLOUD_EVENT_SOURCE,
      subject: `tenant/${principal.tenantId}/forecast/${upsert.record.id}`,
      data: {
        action: upsert.replayed ? 'FORECAST_REPLAYED' : 'FORECAST_CREATED',
        resourceId: upsert.record.id,
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        fiscalQuarter: persistedForecast.fiscalQuarter,
        version: upsert.record.version,
        governanceBoundaryBreached:
          persistedForecast.metrics.governanceBoundaryBreached,
        degradedFallbackUsed: isDegraded,
        auditChecksum: upsert.record.auditChecksum,
        latencyMs,
      },
    });

    return {
      record: upsert.record,
      forecast: persistedForecast,
      replayed: upsert.replayed,
      checkpointId: upsert.checkpointId,
      cloudEvent,
      degradedFallbackUsed: isDegraded,
      fallbackEnvelope,
      latencyMs,
    };
  }

  public async listForecasts(
    principal: R26AuthenticatedPrincipal,
    limit = 50,
  ): Promise<RevenueForecastListResult> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const rows = await this.stateRepo.listByTenant(
      R26_F05_FEATURE_CODE,
      principal.tenantId,
      limit,
    );

    const items = rows.map((record) => ({
      record,
      forecast: extractForecastPayload(record),
    }));

    return {
      items,
      count: items.length,
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }

  public async getForecastById(
    principal: R26AuthenticatedPrincipal,
    id: string,
  ): Promise<RevenueForecastReadResult> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const record = await this.stateRepo.findById(
      R26_F05_FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${R26_F05_FEATURE_CODE} forecast ${id} not found for tenant`,
      });
    }

    return {
      record,
      forecast: extractForecastPayload(record),
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }

  public async updateForecast(
    principal: R26AuthenticatedPrincipal,
    id: string,
    rawInput: unknown,
  ): Promise<RevenueForecastMutationResult> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const input: UpdateRevenueForecastInput = parseOrThrowBadRequest(
      UpdateRevenueForecastSchema,
      rawInput,
    );

    const existing = await this.stateRepo.findById(
      R26_F05_FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${R26_F05_FEATURE_CODE} forecast ${id} not found for tenant`,
      });
    }

    const existingForecast = extractForecastPayload(existing);
    if (
      existingForecast.snapshot &&
      input.pipelineDeals &&
      JSON.stringify(input.pipelineDeals) !==
        JSON.stringify(
          existingForecast.pipelineDeals.map((d) => ({
            dealId: d.dealId,
            amountCents: d.amountCents,
            winProbability: d.winProbability,
            stage: d.stage,
          })),
        )
    ) {
      throw new ConflictException(
        'Reimport a new snapshot revision to change deals',
      );
    }
    const nextRuleNodes = input.ruleNodes ?? existingForecast.ruleNodes;
    const nextRuleEdges = input.ruleEdges ?? existingForecast.ruleEdges;
    const topologicalRuleOrder = assertDagAcyclicOrThrow(
      nextRuleNodes,
      nextRuleEdges,
    );

    const nextPipelineDeals =
      input.pipelineDeals ?? existingForecast.pipelineDeals;
    const nextCeilingCents =
      input.governanceCeilingCents ?? existingForecast.governanceCeilingCents;

    const isDegraded = await this.resilienceGuard.isTenantDegraded(
      principal.tenantId,
    );
    const metrics = computeForecastMetrics(
      nextPipelineDeals,
      nextCeilingCents,
      isDegraded,
    );

    const nextPayload: RevenueForecastPayload = {
      ...(existingForecast.snapshot
        ? { snapshot: existingForecast.snapshot }
        : {}),
      fiscalQuarter: existingForecast.fiscalQuarter,
      pipelineDeals: nextPipelineDeals,
      ruleNodes: nextRuleNodes,
      ruleEdges: nextRuleEdges,
      topologicalRuleOrder,
      governanceCeilingCents: nextCeilingCents,
      metrics,
    };

    const nextStatus: R26StateStatus =
      input.status ?? (isDegraded ? 'DEGRADED' : existing.status);

    const updated = await this.stateRepo.updateOptimistic(
      R26_F05_FEATURE_CODE,
      {
        tenantId: principal.tenantId,
        id,
        actorId: principal.actorId,
        expectedVersion: input.expectedVersion,
        status: nextStatus,
        payloadJson: nextPayload as unknown as Record<string, unknown>,
        stage: isDegraded ? 'DEGRADED_FORECAST_UPDATED' : 'FORECAST_UPDATED',
        unitsConsumed: Math.max(1, nextPipelineDeals.length),
      },
    );

    const fallbackEnvelope = isDegraded
      ? buildSes2FallbackEnvelope(
          'Tenant operating in degraded mode; deterministic weighted-average forecast fallback applied on update',
          startedAtMs,
        )
      : undefined;

    const latencyMs = measureLatencyMs(startedAtMs);
    const cloudEvent = buildCloudEvent({
      eventType: R26_F05_CLOUD_EVENT_TYPE,
      source: R26_F05_CLOUD_EVENT_SOURCE,
      subject: `tenant/${principal.tenantId}/forecast/${updated.id}`,
      data: {
        action: 'FORECAST_UPDATED',
        resourceId: updated.id,
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        fiscalQuarter: nextPayload.fiscalQuarter,
        version: updated.version,
        governanceBoundaryBreached: metrics.governanceBoundaryBreached,
        degradedFallbackUsed: isDegraded,
        auditChecksum: updated.auditChecksum,
        latencyMs,
      },
    });

    return {
      record: updated,
      forecast: nextPayload,
      cloudEvent,
      degradedFallbackUsed: isDegraded,
      fallbackEnvelope,
      latencyMs,
    };
  }

  public async deleteForecast(
    principal: R26AuthenticatedPrincipal,
    id: string,
  ): Promise<RevenueForecastDeleteResult> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const result = await this.stateRepo.deleteCascading(
      R26_F05_FEATURE_CODE,
      principal.tenantId,
      id,
      principal.actorId,
    );

    const latencyMs = measureLatencyMs(startedAtMs);
    const cloudEvent = buildCloudEvent({
      eventType: R26_F05_CLOUD_EVENT_TYPE,
      source: R26_F05_CLOUD_EVENT_SOURCE,
      subject: `tenant/${principal.tenantId}/forecast/${id}`,
      data: {
        action: 'FORECAST_DELETED',
        resourceId: id,
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        checkpointsRemoved: result.checkpointsRemoved,
        latencyMs,
      },
    });

    return {
      deleted: true,
      id: result.id,
      checkpointsRemoved: result.checkpointsRemoved,
      cloudEvent,
      latencyMs,
    };
  }

  public async verifyAuditChain(
    tenantId: string,
    id: string,
  ): Promise<AuditChainVerificationResult> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(tenantId);

    const record = await this.stateRepo.findById(
      R26_F05_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${R26_F05_FEATURE_CODE} forecast ${id} not found for tenant`,
      });
    }

    const checkpoints = await this.stateRepo.listCheckpoints(
      R26_F05_FEATURE_CODE,
      tenantId,
      id,
    );

    if (checkpoints.length === 0) {
      return {
        valid: false,
        resourceId: id,
        tenantId,
        checkpointsVerified: 0,
        latestDigestSha256: null,
        brokenAtSequence: 1,
        reason: 'No persisted audit checkpoints found for forecast',
        latencyMs: measureLatencyMs(startedAtMs),
      };
    }

    for (let index = 0; index < checkpoints.length; index += 1) {
      const checkpoint = checkpoints[index];
      const expectedSeq = index + 1;

      if (checkpoint.sequenceNo !== expectedSeq) {
        return {
          valid: false,
          resourceId: id,
          tenantId,
          checkpointsVerified: index,
          latestDigestSha256: checkpoint.digestSha256,
          brokenAtSequence: expectedSeq,
          reason: `Non-contiguous checkpoint sequence: expected ${expectedSeq}, found ${checkpoint.sequenceNo}`,
          latencyMs: measureLatencyMs(startedAtMs),
        };
      }

      if (!SHA256_HEX_REGEX.test(checkpoint.digestSha256)) {
        return {
          valid: false,
          resourceId: id,
          tenantId,
          checkpointsVerified: index,
          latestDigestSha256: checkpoint.digestSha256,
          brokenAtSequence: checkpoint.sequenceNo,
          reason: `Malformed SHA-256 digest at sequence ${checkpoint.sequenceNo}`,
          latencyMs: measureLatencyMs(startedAtMs),
        };
      }

      if (index > 0) {
        const previousCheckpoint = checkpoints[index - 1];
        const recordedPrevChecksum =
          checkpoint.metadataJson['previousChecksum'];
        if (
          typeof recordedPrevChecksum !== 'string' ||
          recordedPrevChecksum !== previousCheckpoint.digestSha256
        ) {
          return {
            valid: false,
            resourceId: id,
            tenantId,
            checkpointsVerified: index,
            latestDigestSha256: checkpoint.digestSha256,
            brokenAtSequence: checkpoint.sequenceNo,
            reason: `Broken SHA-256 chain link between sequence ${previousCheckpoint.sequenceNo} and ${checkpoint.sequenceNo}`,
            latencyMs: measureLatencyMs(startedAtMs),
          };
        }
      }
    }

    const latestCheckpoint = checkpoints[checkpoints.length - 1];
    if (latestCheckpoint.sequenceNo !== record.version) {
      return {
        valid: false,
        resourceId: id,
        tenantId,
        checkpointsVerified: checkpoints.length - 1,
        latestDigestSha256: latestCheckpoint.digestSha256,
        brokenAtSequence: latestCheckpoint.sequenceNo,
        reason: `Checkpoint sequence ${latestCheckpoint.sequenceNo} does not match state version ${record.version}`,
        latencyMs: measureLatencyMs(startedAtMs),
      };
    }

    const expectedCurrentDigest =
      record.version === 1
        ? computeSha256AuditChecksum({
            featureCode: R26_F05_FEATURE_CODE,
            tenantId: record.tenantId,
            idempotencyKey: record.idempotencyKey,
            id: record.id,
            actorId: record.createdBy,
            status: record.status,
            payloadJson: record.payloadJson,
          })
        : computeSha256AuditChecksum(
            {
              featureCode: R26_F05_FEATURE_CODE,
              tenantId: record.tenantId,
              id: record.id,
              status: record.status,
              payloadJson: record.payloadJson,
              version: record.version,
              actorId: latestCheckpoint.metadataJson['actorId'],
            },
            checkpoints[checkpoints.length - 2].digestSha256,
          );

    if (
      latestCheckpoint.digestSha256 !== record.auditChecksum ||
      latestCheckpoint.digestSha256 !== expectedCurrentDigest
    ) {
      return {
        valid: false,
        resourceId: id,
        tenantId,
        checkpointsVerified: checkpoints.length - 1,
        latestDigestSha256: latestCheckpoint.digestSha256,
        brokenAtSequence: latestCheckpoint.sequenceNo,
        reason: `Tampered checkpoint or state digest detected at sequence ${latestCheckpoint.sequenceNo}`,
        latencyMs: measureLatencyMs(startedAtMs),
      };
    }

    return {
      valid: true,
      resourceId: id,
      tenantId,
      checkpointsVerified: checkpoints.length,
      latestDigestSha256: latestCheckpoint.digestSha256,
      brokenAtSequence: null,
      reason: null,
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }

  public async streamProgressSse(
    principal: R26AuthenticatedPrincipal,
    id: string,
  ): Promise<string> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const record = await this.stateRepo.findById(
      R26_F05_FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${R26_F05_FEATURE_CODE} forecast ${id} not found for tenant`,
      });
    }

    const checkpoints = await this.stateRepo.listCheckpoints(
      R26_F05_FEATURE_CODE,
      principal.tenantId,
      id,
    );
    const forecast = extractForecastPayload(record);

    const frames: { id: string; event: string; data: unknown }[] =
      checkpoints.map((ckpt) => ({
        id: `${record.id}:ckpt:${ckpt.sequenceNo}`,
        event: 'forecast.checkpoint',
        data: {
          sequenceNo: ckpt.sequenceNo,
          stage: ckpt.stage,
          digestSha256: ckpt.digestSha256,
          createdAt: ckpt.createdAt,
        },
      }));

    frames.push({
      id: `${record.id}:summary:v${record.version}`,
      event: 'forecast.summary',
      data: {
        resourceId: record.id,
        fiscalQuarter: forecast.fiscalQuarter,
        version: record.version,
        status: record.status,
        metrics: forecast.metrics,
        auditChecksum: record.auditChecksum,
        latencyMs: measureLatencyMs(startedAtMs),
      },
    });

    frames.push({
      id: `${record.id}:done`,
      event: 'done',
      data: {
        resourceId: record.id,
        completed: true,
      },
    });

    return formatSseStream(frames);
  }

  public async setTenantDegraded(
    tenantId: string,
    rawInput: unknown,
  ): Promise<DegradedModeUpdateResult> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(tenantId);

    const input = parseOrThrowBadRequest(DegradedModeToggleSchema, rawInput);
    await this.resilienceGuard.setTenantDegraded(tenantId, input.degraded);

    return {
      tenantId,
      degraded: input.degraded,
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }

  public async getUsageSummary(tenantId: string): Promise<UsageSummaryResult> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(tenantId);

    const summary = await this.stateRepo.getUsageSummary(
      R26_F05_FEATURE_CODE,
      tenantId,
    );

    return {
      featureCode: R26_F05_FEATURE_CODE,
      tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }
}
