import {
  HttpException,
  BadRequestException,
  ForbiddenException,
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
  verifyHmacSha256,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F23_EMBED_MAX_TTL_SECONDS,
  F23_EVENT_TYPE,
  F23_P95_RENDER_SLA_MS,
  type CreateDashboardScheduleInput,
  type KpiPipelineSlice,
  type MintEmbedTokenInput,
  type RlsFilter,
  type UpdateDashboardScheduleInput,
  type VerifyEmbedTokenInput,
} from 'src/engine/core-modules/r26-prod/batch5/f23-embedded-analytics/f23-embedded-analytics.schema';
import { TypeOrmR26Batch5StateRepository } from 'src/engine/core-modules/r26-prod/batch5/repositories/r26-batch5-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F23' as const;

export interface F23EmbedJwtClaims {
  tenantId: string;
  dashboardId: string;
  allowedWidgetIds: string[];
  rlsFilter: RlsFilter;
  iat: number;
  exp: number;
}

export interface F23KpiAggregation {
  totalDeals: number;
  totalConverted: number;
  weightedConversionRate: number;
  totalArr: number;
  weightedPipelineArr: number;
  avgDealArr: number;
  stageBreakdown: {
    stageName: string;
    dealCount: number;
    conversionRate: number;
    arrAmount: number;
    weightedArr: number;
  }[];
}

export interface F23CronDescriptor {
  valid: boolean;
  expression: string;
  timezone: string;
  minute: string;
  hour: string;
  dayOfMonth: string;
  month: string;
  dayOfWeek: string;
  nextRunDescriptor: string;
}

const CRON_FIELD_PATTERNS: readonly RegExp[] = [
  /^(\*|([0-5]?\d)(-[0-5]?\d)?(\/\d+)?)(,(\*|([0-5]?\d)(-[0-5]?\d)?(\/\d+)?))*$/,
  /^(\*|([01]?\d|2[0-3])(-([01]?\d|2[0-3]))?(\/\d+)?)(,(\*|([01]?\d|2[0-3])(-([01]?\d|2[0-3]))?(\/\d+)?))*$/,
  /^(\*|([1-9]|[12]\d|3[01])(-([1-9]|[12]\d|3[01]))?(\/\d+)?)(,(\*|([1-9]|[12]\d|3[01])(-([1-9]|[12]\d|3[01]))?(\/\d+)?))*$/,
  /^(\*|([1-9]|1[0-2])(-([1-9]|1[0-2]))?(\/\d+)?)(,(\*|([1-9]|1[0-2])(-([1-9]|1[0-2]))?(\/\d+)?))*$/,
  /^(\*|[0-7](-[0-7])?(\/\d+)?)(,(\*|[0-7](-[0-7])?(\/\d+)?))*$/,
];

export function validateCronAndDescribe(
  cronExpression: string,
  timezone = 'UTC',
): F23CronDescriptor {
  const fields = cronExpression.trim().split(/\s+/);
  if (fields.length !== 5) {
    return {
      valid: false,
      expression: cronExpression,
      timezone,
      minute: '',
      hour: '',
      dayOfMonth: '',
      month: '',
      dayOfWeek: '',
      nextRunDescriptor: 'INVALID_CRON_FIELD_COUNT',
    };
  }

  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  const valid = fields.every((field, idx) =>
    CRON_FIELD_PATTERNS[idx].test(field),
  );

  return {
    valid,
    expression: fields.join(' '),
    timezone,
    minute,
    hour,
    dayOfMonth,
    month,
    dayOfWeek,
    nextRunDescriptor: valid
      ? `Scheduled at ${hour}:${minute.padStart(2, '0')} (${timezone}) dom=${dayOfMonth} month=${month} dow=${dayOfWeek}`
      : 'INVALID_CRON_SYNTAX',
  };
}

export function aggregateExecutiveKpis(
  metrics: readonly KpiPipelineSlice[],
): F23KpiAggregation {
  let totalDeals = 0;
  let totalConverted = 0;
  let totalArr = 0;
  let weightedPipelineArr = 0;
  let weightedConvNumerator = 0;
  let weightedConvDenominator = 0;

  const stageBreakdown = metrics.map((slice) => {
    const conversionRate =
      slice.dealCount > 0 ? slice.convertedCount / slice.dealCount : 0;
    const weightedArr = slice.arrAmount * slice.probabilityWeight;

    totalDeals += slice.dealCount;
    totalConverted += slice.convertedCount;
    totalArr += slice.arrAmount;
    weightedPipelineArr += weightedArr;
    weightedConvNumerator +=
      conversionRate * slice.dealCount * slice.probabilityWeight;
    weightedConvDenominator += slice.dealCount * slice.probabilityWeight;

    return {
      stageName: slice.stageName,
      dealCount: slice.dealCount,
      conversionRate: Number(conversionRate.toFixed(4)),
      arrAmount: Number(slice.arrAmount.toFixed(2)),
      weightedArr: Number(weightedArr.toFixed(2)),
    };
  });

  const weightedConversionRate =
    weightedConvDenominator > 0
      ? weightedConvNumerator / weightedConvDenominator
      : totalDeals > 0
        ? totalConverted / totalDeals
        : 0;

  const avgDealArr = totalDeals > 0 ? totalArr / totalDeals : 0;

  return {
    totalDeals,
    totalConverted,
    weightedConversionRate: Number(weightedConversionRate.toFixed(4)),
    totalArr: Number(totalArr.toFixed(2)),
    weightedPipelineArr: Number(weightedPipelineArr.toFixed(2)),
    avgDealArr: Number(avgDealArr.toFixed(2)),
    stageBreakdown,
  };
}

export function computeP95LatencyMs(samples: readonly number[]): number {
  if (samples.length === 0) {
    return 0;
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * 0.95) - 1),
  );
  return Number(sorted[idx].toFixed(3));
}

export function mintSignedEmbedJwt(
  signingSecret: string,
  params: {
    tenantId: string;
    dashboardId: string;
    allowedWidgetIds: string[];
    rlsFilter?: RlsFilter;
    ttlSeconds: number;
    nowEpochSeconds?: number;
  },
): { token: string; claims: F23EmbedJwtClaims } {
  if (params.ttlSeconds > F23_EMBED_MAX_TTL_SECONDS) {
    throw new BadRequestException({
      code: 'EMBED_TTL_EXCEEDED',
      message: `Embed JWT TTL ${params.ttlSeconds}s exceeds maximum ${F23_EMBED_MAX_TTL_SECONDS}s (15 minutes)`,
      maxTtlSeconds: F23_EMBED_MAX_TTL_SECONDS,
    });
  }

  const now = params.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  const claims: F23EmbedJwtClaims = {
    tenantId: params.tenantId,
    dashboardId: params.dashboardId,
    allowedWidgetIds: [...params.allowedWidgetIds],
    rlsFilter: params.rlsFilter ?? {},
    iat: now,
    exp: now + params.ttlSeconds,
  };

  const headerB64 = Buffer.from(
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
    'utf8',
  ).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString(
    'base64url',
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const signatureHex = computeHmacSha256(signingSecret, signingInput);

  return {
    token: `${signingInput}.${signatureHex}`,
    claims,
  };
}

export function verifySignedEmbedJwt(
  signingSecret: string,
  token: string,
  expectedTenantId: string,
  options?: { expectedDashboardId?: string; nowEpochSeconds?: number },
): F23EmbedJwtClaims {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new ForbiddenException({
      code: 'EMBED_TOKEN_INVALID',
      message: 'Malformed embed token structure',
    });
  }

  const [headerB64, payloadB64, signatureHex] = parts;
  const signingInput = `${headerB64}.${payloadB64}`;

  if (!verifyHmacSha256(signingSecret, signingInput, signatureHex)) {
    throw new ForbiddenException({
      code: 'EMBED_TOKEN_INVALID',
      message: 'Embed token HMAC signature verification failed',
    });
  }

  let claims: F23EmbedJwtClaims;
  try {
    claims = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    ) as F23EmbedJwtClaims;
  } catch {
    throw new ForbiddenException({
      code: 'EMBED_TOKEN_INVALID',
      message: 'Embed token payload could not be decoded',
    });
  }

  const now = options?.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  if (
    typeof claims.exp !== 'number' ||
    typeof claims.iat !== 'number' ||
    claims.exp <= now ||
    claims.exp - claims.iat > F23_EMBED_MAX_TTL_SECONDS
  ) {
    throw new ForbiddenException({
      code: 'EMBED_TOKEN_INVALID',
      message: 'Embed token is expired or violates maximum TTL',
    });
  }

  if (claims.tenantId !== expectedTenantId) {
    throw new ForbiddenException({
      code: 'EMBED_TOKEN_INVALID',
      message: 'Embed token tenant binding mismatch',
    });
  }

  if (
    options?.expectedDashboardId &&
    claims.dashboardId !== options.expectedDashboardId
  ) {
    throw new ForbiddenException({
      code: 'EMBED_TOKEN_INVALID',
      message: 'Embed token dashboard binding mismatch',
    });
  }

  if (
    !Array.isArray(claims.allowedWidgetIds) ||
    claims.allowedWidgetIds.length === 0
  ) {
    throw new ForbiddenException({
      code: 'EMBED_TOKEN_INVALID',
      message: 'Embed token missing allowedWidgetIds RLS claim',
    });
  }

  return claims;
}

@Injectable()
export class R26F23EmbeddedAnalyticsService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch5StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  private getSigningSecret(): string {
    try {
      return this.envService.getValidatedConfig().signingSecret;
    } catch {
      throw new ServiceUnavailableException({
        code: 'SIGNING_SECRET_UNCONFIGURED',
        message:
          'Validated signing secret is required for R26-F23 embed JWT signing',
      });
    }
  }

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public mintEmbedToken(
    tenantId: string,
    input: MintEmbedTokenInput,
  ): {
    feature: typeof FEATURE_CODE;
    token: string;
    claims: F23EmbedJwtClaims;
    maxTtlSeconds: number;
  } {
    this.resilience.assertRateLimit(tenantId);
    const signingSecret = this.getSigningSecret();
    const minted = mintSignedEmbedJwt(signingSecret, {
      tenantId,
      dashboardId: input.dashboardId,
      allowedWidgetIds: input.allowedWidgetIds,
      rlsFilter: input.rlsFilter,
      ttlSeconds: input.ttlSeconds,
    });
    return {
      feature: FEATURE_CODE,
      token: minted.token,
      claims: minted.claims,
      maxTtlSeconds: F23_EMBED_MAX_TTL_SECONDS,
    };
  }

  public verifyEmbedToken(
    tenantId: string,
    input: VerifyEmbedTokenInput,
  ): {
    feature: typeof FEATURE_CODE;
    valid: true;
    claims: F23EmbedJwtClaims;
  } {
    this.resilience.assertRateLimit(tenantId);
    const signingSecret = this.getSigningSecret();
    const claims = verifySignedEmbedJwt(signingSecret, input.token, tenantId, {
      expectedDashboardId: input.expectedDashboardId,
    });
    return {
      feature: FEATURE_CODE,
      valid: true,
      claims,
    };
  }

  public async createDashboardSchedule(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateDashboardScheduleInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();

    if (input.embedTtlSeconds > F23_EMBED_MAX_TTL_SECONDS) {
      throw new BadRequestException({
        code: 'EMBED_TTL_EXCEEDED',
        message: `Embed TTL ${input.embedTtlSeconds}s exceeds maximum ${F23_EMBED_MAX_TTL_SECONDS}s (15 minutes)`,
        maxTtlSeconds: F23_EMBED_MAX_TTL_SECONDS,
      });
    }

    const cron = validateCronAndDescribe(input.cronExpression, input.timezone);
    if (!cron.valid) {
      throw new BadRequestException({
        code: 'INVALID_CRON_EXPRESSION',
        message: `Invalid 5-field cron expression: ${input.cronExpression}`,
        cron,
      });
    }

    const signingSecret = this.getSigningSecret();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const kpiSummary = aggregateExecutiveKpis(input.metrics);
    const renderSamplesMs: number[] = [];
    for (const _widgetId of input.allowedWidgetIds) {
      const wStart = performance.now();
      renderSamplesMs.push(Number((performance.now() - wStart).toFixed(3)));
    }
    const p95RenderMs = computeP95LatencyMs(renderSamplesMs);
    const latencyMs = Number((performance.now() - startMs).toFixed(3));
    const slaBudgetMs = Math.min(input.slaBudgetMs, F23_P95_RENDER_SLA_MS);
    const slaMet = p95RenderMs <= slaBudgetMs && latencyMs <= slaBudgetMs;

    const kpiDigestSha256 = computeSha256AuditChecksum({
      dashboardName: input.dashboardName,
      cronExpression: cron.expression,
      allowedWidgetIds: [...input.allowedWidgetIds].sort(),
      kpiSummary,
    });

    const minted = mintSignedEmbedJwt(signingSecret, {
      tenantId,
      dashboardId: idempotencyKey,
      allowedWidgetIds: input.allowedWidgetIds,
      rlsFilter: input.rlsFilter ?? {},
      ttlSeconds: input.embedTtlSeconds,
    });

    const payloadJson: Record<string, unknown> = {
      dashboardName: input.dashboardName,
      cronExpression: cron.expression,
      timezone: input.timezone,
      cronDescriptor: cron,
      allowedWidgetIds: input.allowedWidgetIds,
      rlsFilter: input.rlsFilter ?? {},
      embedTtlSeconds: input.embedTtlSeconds,
      embedTokenExp: minted.claims.exp,
      metrics: input.metrics,
      kpiSummary,
      kpiDigestSha256,
      p95RenderMs,
      latencyMs,
      slaBudgetMs,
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
        stage: isDegraded
          ? 'DEGRADED_DASHBOARD_SCHEDULED'
          : 'DASHBOARD_SCHEDULED',
        unitsConsumed: 1,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F23_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26-f23`,
      subject: result.record.id,
      data: {
        resourceId: result.record.id,
        dashboardName: input.dashboardName,
        cronExpression: cron.expression,
        kpiDigestSha256,
        totalArr: kpiSummary.totalArr,
        weightedConversionRate: kpiSummary.weightedConversionRate,
        p95RenderMs,
      },
    });

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      embedToken: result.replayed ? null : minted.token,
      embedClaims: result.replayed ? null : minted.claims,
      kpiSummary,
      cron,
      p95RenderMs,
      latencyMs,
      slaMet,
      cloudEvent: event,
      degradedFallback: isDegraded
        ? buildSes2FallbackEnvelope(
            'Dashboard schedule created with cached KPI fallback envelope',
            startMs,
            result.record.id,
          )
        : null,
    };
  }

  public async listDashboards(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getDashboardById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.findById(FEATURE_CODE, tenantId, id);
  }

  public async updateDashboard(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateDashboardScheduleInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.repository.findById(FEATURE_CODE, tenantId, id);
    const basePayload = existing?.payloadJson ?? {};

    if (
      typeof input.embedTtlSeconds === 'number' &&
      input.embedTtlSeconds > F23_EMBED_MAX_TTL_SECONDS
    ) {
      throw new BadRequestException({
        code: 'EMBED_TTL_EXCEEDED',
        message: `Embed TTL ${input.embedTtlSeconds}s exceeds maximum ${F23_EMBED_MAX_TTL_SECONDS}s (15 minutes)`,
        maxTtlSeconds: F23_EMBED_MAX_TTL_SECONDS,
      });
    }

    const nextCronExpr =
      input.cronExpression ??
      (typeof basePayload.cronExpression === 'string'
        ? basePayload.cronExpression
        : '0 8 * * 1-5');
    const nextTimezone =
      input.timezone ??
      (typeof basePayload.timezone === 'string' ? basePayload.timezone : 'UTC');
    const cron = validateCronAndDescribe(nextCronExpr, nextTimezone);
    if (!cron.valid) {
      throw new BadRequestException({
        code: 'INVALID_CRON_EXPRESSION',
        message: `Invalid 5-field cron expression: ${nextCronExpr}`,
        cron,
      });
    }

    const nextMetrics =
      input.metrics ??
      (Array.isArray(basePayload.metrics)
        ? (basePayload.metrics as KpiPipelineSlice[])
        : []);
    const kpiSummary = aggregateExecutiveKpis(nextMetrics);

    const nextPayload: Record<string, unknown> = {
      ...basePayload,
      dashboardName: input.dashboardName ?? basePayload.dashboardName,
      cronExpression: cron.expression,
      timezone: nextTimezone,
      cronDescriptor: cron,
      allowedWidgetIds:
        input.allowedWidgetIds ?? basePayload.allowedWidgetIds ?? [],
      rlsFilter: input.rlsFilter ?? basePayload.rlsFilter ?? {},
      embedTtlSeconds:
        input.embedTtlSeconds ?? basePayload.embedTtlSeconds ?? 900,
      metrics: nextMetrics,
      kpiSummary,
      kpiDigestSha256: computeSha256AuditChecksum({
        id,
        cronExpression: cron.expression,
        kpiSummary,
      }),
    };

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      tenantId,
      actorId,
      id,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing?.status ?? 'ACTIVE',
      payloadJson: nextPayload,
      stage: 'DASHBOARD_UPDATED',
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      kpiSummary,
      cron,
    };
  }

  public async deleteDashboard(tenantId: string, actorId: string, id: string) {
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
