import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  canonicalJson,
  computeHmacSha256,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F74_ALIAS_ROUTE,
  F74_EVENT_TYPE,
  F74_FEATURE_CODE,
  F74_MAX_STATEMENT_TIMEOUT_MS,
  F74_TARGET_BI_JOIN_LATENCY_MS,
  type ExecuteReadReplicaQueryInput,
  type QueryMode,
  type ReplicaPool,
  type UpdateReadReplicaQueryInput,
} from 'src/engine/core-modules/r26-prod/batch15/f74-graphql-sql-read-replica/f74-graphql-sql-read-replica.schema';
import { TypeOrmR26Batch15StateRepository } from 'src/engine/core-modules/r26-prod/batch15/repositories/r26-batch15-state.repository';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';

export type F74LiveExecutionSummary = {
  executedLive: boolean;
  rowCount: number;
  appliedStatementTimeoutMs: number;
  tenantRlsContext: string;
  executionLatencyMs: number;
  sampleRows: Record<string, unknown>[];
};

export type ReadReplicaExecutionPlan = {
  queryName: string;
  mode: QueryMode;
  normalizedQuery: string;
  rlsView: string;
  replicaPool: ReplicaPool;
  requestedStatementTimeoutMs: number;
  effectiveStatementTimeoutMs: number;
  maxStatementTimeoutMs: typeof F74_MAX_STATEMENT_TIMEOUT_MS;
  timeoutClamped: boolean;
  estimatedJoinCount: number;
  expectedRowLimit: number;
  estimatedLatencyMs: number;
  slaWithin200ms: boolean;
  executionWrapperSql: string;
  queryPlanFingerprintSha256: string;
  receiptHmacSha256: string;
};

const FORBIDDEN_SQL_KEYWORD_PATTERNS: readonly RegExp[] = [
  /\bINSERT\b/i,
  /\bUPDATE\b/i,
  /\bDELETE\b/i,
  /\bDROP\b/i,
  /\bALTER\b/i,
  /\bTRUNCATE\b/i,
  /\bGRANT\b/i,
  /\bREVOKE\b/i,
  /\bCOPY\b/i,
  /\bCREATE\b/i,
  /\bEXEC\b/i,
  /\bDO\s/i,
];

function escapeSqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

function sanitizeRlsViewName(rlsView: string): string {
  const trimmed = rlsView.trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(trimmed)) {
    throw new BadRequestException({
      code: 'INVALID_RLS_VIEW',
      message: `Invalid RLS view identifier '${rlsView}'`,
    });
  }
  return trimmed;
}

export function validateReadOnlyQuery(
  mode: QueryMode,
  queryText: string,
): string {
  const trimmed = queryText.trim();

  if (mode === 'SQL') {
    const withoutSingleTrailingSemicolon = trimmed.endsWith(';')
      ? trimmed.slice(0, -1).trim()
      : trimmed;

    if (withoutSingleTrailingSemicolon.includes(';')) {
      throw new BadRequestException({
        code: 'READ_ONLY_SQL_VIOLATION',
        message: 'Multi-statement SQL injection is prohibited on read replica',
      });
    }

    if (!/^(SELECT|WITH)\b/i.test(withoutSingleTrailingSemicolon)) {
      throw new BadRequestException({
        code: 'READ_ONLY_SQL_VIOLATION',
        message: 'SQL read-replica queries must start with SELECT or WITH',
      });
    }

    for (const pattern of FORBIDDEN_SQL_KEYWORD_PATTERNS) {
      if (pattern.test(withoutSingleTrailingSemicolon)) {
        throw new BadRequestException({
          code: 'READ_ONLY_SQL_VIOLATION',
          message: `Forbidden SQL DML/DDL/admin keyword matched (${pattern.source})`,
        });
      }
    }

    return withoutSingleTrailingSemicolon.replace(/\s+/g, ' ');
  }

  // GRAPHQL mode
  if (
    /^\s*mutation\b/i.test(trimmed) ||
    /\bmutation\s+[A-Za-z_][A-Za-z0-9_]*\s*[({]/i.test(trimmed) ||
    /\bmutation\s*\{/i.test(trimmed)
  ) {
    throw new BadRequestException({
      code: 'READ_ONLY_GRAPHQL_VIOLATION',
      message: 'GraphQL mutations are prohibited on read replica',
    });
  }

  if (!/^(query\b|\{)/i.test(trimmed)) {
    throw new BadRequestException({
      code: 'READ_ONLY_GRAPHQL_VIOLATION',
      message:
        'GraphQL read-replica operations must be read-only query documents',
    });
  }

  return trimmed.replace(/\s+/g, ' ');
}

export function buildReadReplicaExecutionPlan(
  tenantId: string,
  input: ExecuteReadReplicaQueryInput,
  signingSecret: string,
): ReadReplicaExecutionPlan {
  const normalizedQuery = validateReadOnlyQuery(input.mode, input.queryText);
  const safeRlsView = sanitizeRlsViewName(input.rlsView);
  const safeTenantId = escapeSqlLiteral(tenantId);

  const requestedStatementTimeoutMs = input.statementTimeoutMs;
  const effectiveStatementTimeoutMs = Math.min(
    requestedStatementTimeoutMs,
    F74_MAX_STATEMENT_TIMEOUT_MS,
  );
  const timeoutClamped =
    requestedStatementTimeoutMs > F74_MAX_STATEMENT_TIMEOUT_MS;

  const executionWrapperSql =
    `SET LOCAL statement_timeout = '${effectiveStatementTimeoutMs}'; ` +
    `SET LOCAL app.tenant_id = '${safeTenantId}'; ` +
    `/* replica_pool=${input.replicaPool} rls_view=${safeRlsView} mode=${input.mode} */`;

  const estimatedLatencyMs =
    12 +
    input.estimatedJoinCount * 18 +
    Math.ceil(input.expectedRowLimit / 250);
  const slaWithin200ms = estimatedLatencyMs <= F74_TARGET_BI_JOIN_LATENCY_MS;

  const queryPlanFingerprintSha256 = createHash('sha256')
    .update(
      canonicalJson({
        feature: F74_FEATURE_CODE,
        tenantId,
        queryName: input.queryName,
        mode: input.mode,
        normalizedQuery,
        rlsView: safeRlsView,
        replicaPool: input.replicaPool,
        effectiveStatementTimeoutMs,
        estimatedJoinCount: input.estimatedJoinCount,
        expectedRowLimit: input.expectedRowLimit,
      }),
      'utf8',
    )
    .digest('hex');

  const receiptHmacSha256 = computeHmacSha256(
    signingSecret,
    `${F74_FEATURE_CODE}:${tenantId}:${queryPlanFingerprintSha256}:${effectiveStatementTimeoutMs}`,
  );

  return {
    queryName: input.queryName,
    mode: input.mode,
    normalizedQuery,
    rlsView: safeRlsView,
    replicaPool: input.replicaPool,
    requestedStatementTimeoutMs,
    effectiveStatementTimeoutMs,
    maxStatementTimeoutMs: F74_MAX_STATEMENT_TIMEOUT_MS,
    timeoutClamped,
    estimatedJoinCount: input.estimatedJoinCount,
    expectedRowLimit: input.expectedRowLimit,
    estimatedLatencyMs,
    slaWithin200ms,
    executionWrapperSql,
    queryPlanFingerprintSha256,
    receiptHmacSha256,
  };
}

type StoredF74Payload = {
  queryName: string;
  mode: QueryMode;
  normalizedQuery: string;
  rlsView: string;
  replicaPool: ReplicaPool;
  requestedStatementTimeoutMs: number;
  effectiveStatementTimeoutMs: number;
  maxStatementTimeoutMs: typeof F74_MAX_STATEMENT_TIMEOUT_MS;
  timeoutClamped: boolean;
  estimatedJoinCount: number;
  expectedRowLimit: number;
  estimatedLatencyMs: number;
  slaWithin200ms: boolean;
  executionWrapperSql: string;
  queryPlanFingerprintSha256: string;
  receiptHmacSha256: string;
  degradedFallbackUsed: boolean;
  liveExecution?: F74LiveExecutionSummary;
};

@Injectable()
export class R26F74GraphqlSqlReadReplicaService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch15StateRepository)
    private readonly store: TypeOrmR26Batch15StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
    @Optional()
    private readonly rlsSession?: R26TenantRlsSessionService,
    @Optional()
    private readonly cloudEventBus?: R26CloudEventBusService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F74_FEATURE_CODE,
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async executeQuery(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: ExecuteReadReplicaQueryInput,
  ): Promise<{
    feature: typeof F74_FEATURE_CODE;
    replayed: boolean;
    record: R26StateRow;
    executionPlan: ReadReplicaExecutionPlan;
    cloudEvent: ReturnType<typeof buildCloudEvent>;
    measuredLatencyMs: number;
    liveExecution?: F74LiveExecutionSummary;
    fallback?: R26Ses2FallbackEnvelope;
  }> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const executionPlan = buildReadReplicaExecutionPlan(
      tenantId,
      input,
      signingSecret,
    );
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    let liveExecution: F74LiveExecutionSummary | undefined;
    if (this.rlsSession && executionPlan.mode === 'SQL' && !isDegraded) {
      try {
        const rlsResult = await this.rlsSession.executeReadOnlyTenantQuery({
          tenantId,
          sql: executionPlan.normalizedQuery,
          statementTimeoutMs: executionPlan.effectiveStatementTimeoutMs,
        });
        liveExecution = {
          executedLive: rlsResult.executedLive,
          rowCount: rlsResult.rowCount,
          appliedStatementTimeoutMs: rlsResult.appliedStatementTimeoutMs,
          tenantRlsContext: rlsResult.tenantRlsContext,
          executionLatencyMs: rlsResult.executionLatencyMs,
          sampleRows: rlsResult.rows.slice(0, 50),
        };
      } catch (error: unknown) {
        if (!(error instanceof HttpException)) {
          this.resilience.recordFailure(tenantId);
        }
        throw error;
      }
    }

    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'COMPLETED';
    const payloadJson: StoredF74Payload = {
      queryName: executionPlan.queryName,
      mode: executionPlan.mode,
      normalizedQuery: executionPlan.normalizedQuery,
      rlsView: executionPlan.rlsView,
      replicaPool: executionPlan.replicaPool,
      requestedStatementTimeoutMs: executionPlan.requestedStatementTimeoutMs,
      effectiveStatementTimeoutMs: executionPlan.effectiveStatementTimeoutMs,
      maxStatementTimeoutMs: executionPlan.maxStatementTimeoutMs,
      timeoutClamped: executionPlan.timeoutClamped,
      estimatedJoinCount: executionPlan.estimatedJoinCount,
      expectedRowLimit: executionPlan.expectedRowLimit,
      estimatedLatencyMs: executionPlan.estimatedLatencyMs,
      slaWithin200ms: executionPlan.slaWithin200ms,
      executionWrapperSql: executionPlan.executionWrapperSql,
      queryPlanFingerprintSha256: executionPlan.queryPlanFingerprintSha256,
      receiptHmacSha256: executionPlan.receiptHmacSha256,
      degradedFallbackUsed: isDegraded,
      ...(liveExecution ? { liveExecution } : {}),
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(F74_FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson: payloadJson as unknown as Record<string, unknown>,
        stage: isDegraded
          ? 'DEGRADED_READ_REPLICA_QUEUED'
          : `QUERY_EXECUTED_${executionPlan.mode}_${executionPlan.replicaPool}`,
        unitsConsumed: Math.max(1, executionPlan.estimatedJoinCount + 1),
      });
      this.resilience.recordSuccess(tenantId);
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const { record, replayed } = idempotentResult;
    const measuredLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const cloudEvent = buildCloudEvent({
      eventType: F74_EVENT_TYPE,
      source: `/${F74_ALIAS_ROUTE}`,
      subject: record.id,
      data: {
        tenantId,
        queryName: executionPlan.queryName,
        mode: executionPlan.mode,
        rlsView: executionPlan.rlsView,
        replicaPool: executionPlan.replicaPool,
        effectiveStatementTimeoutMs: executionPlan.effectiveStatementTimeoutMs,
        timeoutClamped: executionPlan.timeoutClamped,
        estimatedLatencyMs: executionPlan.estimatedLatencyMs,
        slaWithin200ms: executionPlan.slaWithin200ms,
        queryPlanFingerprintSha256: executionPlan.queryPlanFingerprintSha256,
        replayed,
      },
    });
    this.cloudEventBus?.publish(F74_FEATURE_CODE, cloudEvent);

    if (isDegraded) {
      return {
        feature: F74_FEATURE_CODE,
        replayed,
        record,
        executionPlan,
        cloudEvent,
        measuredLatencyMs,
        fallback: buildSes2FallbackEnvelope(
          `Read replica pool ${executionPlan.replicaPool} degraded; serving cached plan envelope`,
          startMs,
        ),
      };
    }

    return {
      feature: F74_FEATURE_CODE,
      replayed,
      record,
      executionPlan,
      cloudEvent,
      measuredLatencyMs,
      ...(liveExecution ? { liveExecution } : {}),
    };
  }

  public async listQueries(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.store.listByTenant(F74_FEATURE_CODE, tenantId);
    return {
      feature: F74_FEATURE_CODE,
      tenantId,
      count: items.length,
      items,
    };
  }

  public async getQuery(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F74_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(
        `Read-replica query record '${id}' not found`,
      );
    }
    return { feature: F74_FEATURE_CODE, record };
  }

  public async streamQuery(tenantId: string, id: string): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F74_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(
        `Read-replica query record '${id}' not found`,
      );
    }
    const checkpoints = await this.store.listCheckpoints(
      F74_FEATURE_CODE,
      tenantId,
      id,
    );
    const events = checkpoints.map((cp) => ({
      id: cp.id,
      event: cp.stage,
      data: {
        feature: F74_FEATURE_CODE,
        stateId: id,
        digestSha256: cp.digestSha256,
        createdAt: cp.createdAt.toISOString(),
      },
    }));
    return formatSseStream(events);
  }

  public async updateQuery(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateReadReplicaQueryInput,
  ) {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.store.findById(F74_FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException(
        `Read-replica query record '${id}' not found`,
      );
    }

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const prev = existing.payloadJson as unknown as StoredF74Payload;

    const merged: ExecuteReadReplicaQueryInput = {
      queryName: prev.queryName,
      mode: prev.mode,
      queryText: input.queryText ?? prev.normalizedQuery,
      rlsView: input.rlsView ?? prev.rlsView,
      statementTimeoutMs:
        input.statementTimeoutMs ?? prev.requestedStatementTimeoutMs,
      estimatedJoinCount: input.estimatedJoinCount ?? prev.estimatedJoinCount,
      expectedRowLimit: input.expectedRowLimit ?? prev.expectedRowLimit,
      replicaPool: input.replicaPool ?? prev.replicaPool,
    };

    const executionPlan = buildReadReplicaExecutionPlan(
      tenantId,
      merged,
      signingSecret,
    );
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const payloadJson: StoredF74Payload = {
      queryName: executionPlan.queryName,
      mode: executionPlan.mode,
      normalizedQuery: executionPlan.normalizedQuery,
      rlsView: executionPlan.rlsView,
      replicaPool: executionPlan.replicaPool,
      requestedStatementTimeoutMs: executionPlan.requestedStatementTimeoutMs,
      effectiveStatementTimeoutMs: executionPlan.effectiveStatementTimeoutMs,
      maxStatementTimeoutMs: executionPlan.maxStatementTimeoutMs,
      timeoutClamped: executionPlan.timeoutClamped,
      estimatedJoinCount: executionPlan.estimatedJoinCount,
      expectedRowLimit: executionPlan.expectedRowLimit,
      estimatedLatencyMs: executionPlan.estimatedLatencyMs,
      slaWithin200ms: executionPlan.slaWithin200ms,
      executionWrapperSql: executionPlan.executionWrapperSql,
      queryPlanFingerprintSha256: executionPlan.queryPlanFingerprintSha256,
      receiptHmacSha256: executionPlan.receiptHmacSha256,
      degradedFallbackUsed: isDegraded,
    };

    let updated: R26StateRow;
    try {
      updated = await this.store.updateOptimistic(F74_FEATURE_CODE, {
        tenantId,
        id,
        expectedVersion: input.expectedVersion,
        status: input.status ?? (isDegraded ? 'DEGRADED' : 'COMPLETED'),
        payloadJson: payloadJson as unknown as Record<string, unknown>,
        stage: `QUERY_UPDATED_${executionPlan.mode}_${executionPlan.replicaPool}`,
        actorId,
        unitsConsumed: 1,
      });
      this.resilience.recordSuccess(tenantId);
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    return {
      feature: F74_FEATURE_CODE,
      record: updated,
      executionPlan,
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async deleteQuery(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.store.deleteCascading(
      F74_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
    return {
      feature: F74_FEATURE_CODE,
      ...result,
    };
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.store.getUsageSummary(
      F74_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F74_FEATURE_CODE,
      tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
  }
}
