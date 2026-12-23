import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { type Repository } from 'typeorm';

import {
  type R26Batch15CheckpointEntity,
  type R26Batch15UsageLedgerEntity,
  type R26F71SfdcHubspotMigratorStateEntity,
  type R26F72R22RebacRowFieldSecurityStateEntity,
  type R26F73RevenueMcpServerStateEntity,
  type R26F74GraphqlSqlReadReplicaStateEntity,
  type R26F75SovereignResidencyShardsStateEntity,
} from 'src/engine/core-modules/r26-prod/batch15/entities/r26-batch15.entities';
import { R26F74GraphqlSqlReadReplicaController } from 'src/engine/core-modules/r26-prod/batch15/f74-graphql-sql-read-replica/f74-graphql-sql-read-replica.controller';
import {
  F74_ALIAS_ROUTE,
  F74_EVENT_TYPE,
  F74_FEATURE_CODE,
  F74_MAX_STATEMENT_TIMEOUT_MS,
  F74_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch15/f74-graphql-sql-read-replica/f74-graphql-sql-read-replica.schema';
import { R26F74GraphqlSqlReadReplicaService } from 'src/engine/core-modules/r26-prod/batch15/f74-graphql-sql-read-replica/f74-graphql-sql-read-replica.service';
import { TypeOrmR26Batch15StateRepository } from 'src/engine/core-modules/r26-prod/batch15/repositories/r26-batch15-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { type R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
import { type R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';

function createMockRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  let seq = 1;
  return {
    rows,
    create: jest.fn((data: Partial<T>) => ({
      id: `id-${seq++}`,
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entity: T) => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = entity;
      } else {
        rows.push(entity);
      }
      return entity;
    }),
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      return (
        rows.find((row) =>
          Object.entries(opts.where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      if (!opts?.where) {
        return [...rows];
      }
      return rows.filter((row) =>
        Object.entries(opts.where ?? {}).every(
          ([k, v]) => (row as Record<string, unknown>)[k] === v,
        ),
      );
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        const target = rows.find((row) =>
          Object.entries(criteria).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        );
        if (!target) {
          return { affected: 0 };
        }
        Object.assign(target, patch);
        return { affected: 1 };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i] as Record<string, unknown>;
        if (Object.entries(criteria).every(([k, v]) => row[k] === v)) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
}

describe('R26-F74 GraphQL + SQL-Over-API Read Replica for RevOps & R37', () => {
  const signingSecret = 'r26-test-signing-secret-f74-32bytes!!';

  function buildHarness(options?: {
    rlsSession?: R26TenantRlsSessionService;
    cloudEventBus?: R26CloudEventBusService;
  }) {
    process.env.R26_SIGNING_SECRET = signingSecret;
    process.env.R26_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const f71Repo = createMockRepo<R26F71SfdcHubspotMigratorStateEntity>();
    const f72Repo = createMockRepo<R26F72R22RebacRowFieldSecurityStateEntity>();
    const f73Repo = createMockRepo<R26F73RevenueMcpServerStateEntity>();
    const f74Repo = createMockRepo<R26F74GraphqlSqlReadReplicaStateEntity>();
    const f75Repo = createMockRepo<R26F75SovereignResidencyShardsStateEntity>();
    const ledgerRepo = createMockRepo<R26Batch15UsageLedgerEntity>();
    const cpRepo = createMockRepo<R26Batch15CheckpointEntity>();

    const stateRepo = new TypeOrmR26Batch15StateRepository(
      f71Repo as unknown as Repository<R26F71SfdcHubspotMigratorStateEntity>,
      f72Repo as unknown as Repository<R26F72R22RebacRowFieldSecurityStateEntity>,
      f73Repo as unknown as Repository<R26F73RevenueMcpServerStateEntity>,
      f74Repo as unknown as Repository<R26F74GraphqlSqlReadReplicaStateEntity>,
      f75Repo as unknown as Repository<R26F75SovereignResidencyShardsStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch15UsageLedgerEntity>,
      cpRepo as unknown as Repository<R26Batch15CheckpointEntity>,
    );

    const envService = new R26ProdEnvService();
    const resolveRoles = (userId: string): R26Role[] =>
      userId.includes('viewer')
        ? ['viewer']
        : userId.includes('operator')
          ? ['operator']
          : ['member'];

    const authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles: resolveRoles(userId),
          }),
        ),
      },
    );

    const service = new R26F74GraphqlSqlReadReplicaService(
      stateRepo,
      envService,
      options?.rlsSession,
      options?.cloudEventBus,
    );
    const controller = new R26F74GraphqlSqlReadReplicaController(
      authGuard,
      service,
    );

    const cfg = envService.getValidatedConfig();
    const makeReq = (
      userId: string,
      workspaceId: string,
    ): R26AuthRequestLike => ({
      headers: {
        authorization: `Bearer ${signR26Token(
          {
            sub: userId,
            workspaceId,
            roles: resolveRoles(userId),
            iss: cfg.issuer,
            aud: cfg.audience,
            exp: Math.floor(Date.now() / 1000) + 3600,
          },
          signingSecret,
        )}`,
      },
    });

    return { controller, service, f74Repo, ledgerRepo, cpRepo, makeReq };
  }

  const baseSqlPayload = {
    queryName: 'revops-r37-arr-cohort-join',
    mode: 'SQL' as const,
    queryText:
      'SELECT a.id, SUM(o.amount_cents) FROM revops_r37_analytics_v a JOIN opportunities_v o ON o.account_id = a.id GROUP BY a.id',
    rlsView: 'revops_r37_analytics_v',
    statementTimeoutMs: 5000,
    estimatedJoinCount: 2,
    expectedRowLimit: 500,
    replicaPool: 'ANALYTICS_RO_REPLICA' as const,
  };

  it('registers both primary and alias routes on the controller', () => {
    const routes = Reflect.getMetadata(
      PATH_METADATA,
      R26F74GraphqlSqlReadReplicaController,
    );
    expect(routes).toEqual([F74_PRIMARY_ROUTE, F74_ALIAS_ROUTE]);
  });

  it('executes read-only SQL SELECT/WITH and GraphQL queries with RLS wrapping, 10s statement_timeout cap, idempotency replay, 409 conflicts, SSE, and immutable ledger', async () => {
    const { controller, ledgerRepo, cpRepo, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    const created = await controller.create(
      memberReq,
      baseSqlPayload,
      'idem-f74-sql-01',
    );
    expect(created.feature).toBe(F74_FEATURE_CODE);
    expect(created.replayed).toBe(false);
    expect(created.executionPlan.mode).toBe('SQL');
    expect(created.executionPlan.slaWithin200ms).toBe(true);
    expect(created.executionPlan.maxStatementTimeoutMs).toBe(
      F74_MAX_STATEMENT_TIMEOUT_MS,
    );
    expect(created.executionPlan.effectiveStatementTimeoutMs).toBe(5000);
    expect(created.executionPlan.timeoutClamped).toBe(false);
    expect(created.executionPlan.executionWrapperSql).toContain(
      "SET LOCAL statement_timeout = '5000'; SET LOCAL app.tenant_id = 'ws-alpha';",
    );
    expect(created.executionPlan.queryPlanFingerprintSha256).toMatch(
      /^[a-f0-9]{64}$/,
    );
    expect(created.executionPlan.receiptHmacSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(created.cloudEvent.type).toBe(F74_EVENT_TYPE);
    expect(created.cloudEvent.specversion).toBe('1.0');

    // CTE WITH query + statement_timeout > 10s clamped to 10000ms
    const cteClamped = await controller.create(
      memberReq,
      {
        ...baseSqlPayload,
        queryName: 'revops-r37-cte-pipeline',
        queryText:
          'WITH active_accts AS (SELECT id FROM revops_r37_analytics_v) SELECT * FROM active_accts;',
        statementTimeoutMs: 25_000,
      },
      'idem-f74-cte-01',
    );
    expect(cteClamped.executionPlan.requestedStatementTimeoutMs).toBe(25_000);
    expect(cteClamped.executionPlan.effectiveStatementTimeoutMs).toBe(10_000);
    expect(cteClamped.executionPlan.timeoutClamped).toBe(true);
    expect(cteClamped.executionPlan.executionWrapperSql).toContain(
      "SET LOCAL statement_timeout = '10000'; SET LOCAL app.tenant_id = 'ws-alpha';",
    );

    // GraphQL read-only query
    const gql = await controller.create(
      memberReq,
      {
        queryName: 'revops-r37-graphql-summary',
        mode: 'GRAPHQL',
        queryText:
          'query RevOpsSummary { accounts { id arrCents opportunities { stage } } }',
        rlsView: 'revops_r37_analytics_v',
        statementTimeoutMs: 4000,
        replicaPool: 'REVOPS_R37_DEDICATED',
      },
      'idem-f74-gql-01',
    );
    expect(gql.executionPlan.mode).toBe('GRAPHQL');
    expect(gql.executionPlan.executionWrapperSql).toContain(
      "SET LOCAL statement_timeout = '4000'; SET LOCAL app.tenant_id = 'ws-alpha';",
    );

    // Idempotency replay
    const replay = await controller.create(
      memberReq,
      baseSqlPayload,
      'idem-f74-sql-01',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    // Idempotency 409 payload conflict
    await expect(
      controller.create(
        memberReq,
        { ...baseSqlPayload, expectedRowLimit: 9999 },
        'idem-f74-sql-01',
      ),
    ).rejects.toThrow(ConflictException);

    // Cross-tenant isolation
    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    // Optimistic locking update
    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      expectedRowLimit: 1200,
      statementTimeoutMs: 15_000,
    });
    expect(updated.record.version).toBe(2);
    expect(updated.executionPlan.effectiveStatementTimeoutMs).toBe(10_000);
    expect(updated.executionPlan.timeoutClamped).toBe(true);

    // Stale version 409 conflict
    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 1,
        expectedRowLimit: 2000,
      }),
    ).rejects.toThrow(ConflictException);

    // SSE stream
    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: QUERY_EXECUTED_SQL_ANALYTICS_RO_REPLICA');
    expect(sse).toContain('event: QUERY_UPDATED_SQL_ANALYTICS_RO_REPLICA');

    // Usage ledger + cascading delete
    const usageBeforeDelete = await controller.usage(memberReq);
    expect(usageBeforeDelete.totalUnits).toBeGreaterThan(0);

    const cpBeforeDelete = cpRepo.rows.filter(
      (c) => c.resourceId === created.record.id,
    ).length;
    expect(cpBeforeDelete).toBe(2);

    const removed = await controller.remove(operatorReq, created.record.id);
    expect(removed.deleted).toBe(true);
    expect(removed.checkpointsRemoved).toBe(2);

    const usageAfterDelete = await controller.usage(memberReq);
    expect(usageAfterDelete.totalUnits).toBe(usageBeforeDelete.totalUnits);
    expect(
      ledgerRepo.rows.some(
        (r) => r.resourceId === created.record.id && r.operation === 'DELETE',
      ),
    ).toBe(true);
  });

  it('executes live read-only SQL via R26TenantRlsSessionService with clamped timeout, blocks DML/DDL beforehand, and publishes CloudEvent', async () => {
    const liveRows: Record<string, unknown>[] = [
      { id: 'acct-1', amount_cents: 125_000 },
      { id: 'acct-2', amount_cents: 250_000 },
    ];
    const executeReadOnlyTenantQuery = jest.fn(async () => ({
      executedLive: true,
      rows: liveRows,
      rowCount: liveRows.length,
      appliedStatementTimeoutMs: 10_000,
      tenantRlsContext: 'ws-alpha',
      executionLatencyMs: 12.345,
    }));
    const mockRlsSession = {
      executeReadOnlyTenantQuery,
    } as unknown as R26TenantRlsSessionService;

    const publish = jest.fn(() => ({
      eventId: 'evt-1',
      eventType: F74_EVENT_TYPE,
      channel: 'r26.cloudevent.r26-f74',
      emittedLive: true,
      emittedAtIso: new Date().toISOString(),
    }));
    const mockCloudEventBus = {
      publish,
    } as unknown as R26CloudEventBusService;

    const { controller, makeReq } = buildHarness({
      rlsSession: mockRlsSession,
      cloudEventBus: mockCloudEventBus,
    });
    const memberReq = makeReq('member-1', 'ws-alpha');

    // Dangerous SQL must be rejected BEFORE rlsSession is ever invoked
    await expect(
      controller.create(
        memberReq,
        {
          ...baseSqlPayload,
          queryText:
            'SELECT * FROM revops_r37_analytics_v; DROP TABLE revops_r37_analytics_v',
        },
        'idem-f74-live-blocked',
      ),
    ).rejects.toThrow(BadRequestException);
    expect(executeReadOnlyTenantQuery).not.toHaveBeenCalled();

    // Valid SQL with timeout > 10s must clamp timeout to 10000ms and invoke RLS session
    const created = await controller.create(
      memberReq,
      {
        ...baseSqlPayload,
        statementTimeoutMs: 25_000,
      },
      'idem-f74-live-ok',
    );

    expect(executeReadOnlyTenantQuery).toHaveBeenCalledTimes(1);
    expect(executeReadOnlyTenantQuery).toHaveBeenCalledWith({
      tenantId: 'ws-alpha',
      sql: baseSqlPayload.queryText,
      statementTimeoutMs: 10_000,
    });
    expect(created.liveExecution).toEqual({
      executedLive: true,
      rowCount: 2,
      appliedStatementTimeoutMs: 10_000,
      tenantRlsContext: 'ws-alpha',
      executionLatencyMs: 12.345,
      sampleRows: liveRows,
    });
    expect(
      (created.record.payloadJson as Record<string, unknown>).liveExecution,
    ).toEqual(created.liveExecution);

    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(F74_FEATURE_CODE, created.cloudEvent);
  });

  it('rejects SQL DML/DDL keywords, multi-statement injection, and GraphQL mutations with 400', async () => {
    const { controller, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');

    const forbiddenSqlStatements = [
      'INSERT INTO revops_r37_analytics_v VALUES (1)',
      'UPDATE revops_r37_analytics_v SET arr = 0',
      'DELETE FROM revops_r37_analytics_v WHERE id = 1',
      'SELECT * FROM revops_r37_analytics_v; DROP TABLE revops_r37_analytics_v',
      'SELECT * FROM revops_r37_analytics_v WHERE 1=1; SELECT 2',
      'ALTER TABLE revops_r37_analytics_v ADD COLUMN x int',
      'TRUNCATE revops_r37_analytics_v',
      'GRANT ALL ON revops_r37_analytics_v TO public',
      'REVOKE SELECT ON revops_r37_analytics_v FROM public',
      "COPY revops_r37_analytics_v TO '/tmp/out.csv'",
      'CREATE TABLE evil(id int)',
      'EXEC sp_executesql',
      'DO $$ BEGIN PERFORM 1; END $$',
    ];

    for (let i = 0; i < forbiddenSqlStatements.length; i += 1) {
      await expect(
        controller.create(
          memberReq,
          {
            ...baseSqlPayload,
            queryText: forbiddenSqlStatements[i],
          },
          `idem-f74-bad-sql-${i}`,
        ),
      ).rejects.toThrow(BadRequestException);
    }

    await expect(
      controller.create(
        memberReq,
        {
          queryName: 'bad-gql-mutation',
          mode: 'GRAPHQL',
          queryText:
            'mutation DeleteAcct($id: ID!) { deleteCompany(id: $id) { id } }',
          rlsView: 'revops_r37_analytics_v',
        },
        'idem-f74-bad-gql-01',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('enforces fail-closed 401/403 auth and tenant-scoped degraded mode', async () => {
    const { controller, makeReq } = buildHarness();
    const viewerReq = makeReq('viewer-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const memberReq = makeReq('member-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(viewerReq, baseSqlPayload, 'idem-f74-viewer'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.setDegradedMode(memberReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);

    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degradedAlpha = await controller.create(
      memberReq,
      baseSqlPayload,
      'idem-f74-deg-alpha',
    );
    expect(degradedAlpha.record.status).toBe('DEGRADED');
    expect(degradedAlpha.fallback?.degraded_fallback_used).toBe(true);

    const healthyBeta = await controller.create(
      otherTenantReq,
      baseSqlPayload,
      'idem-f74-healthy-beta',
    );
    expect(healthyBeta.record.status).toBe('COMPLETED');
    expect(healthyBeta.fallback).toBeUndefined();
  });

  it('opens circuit breaker after repeated non-4xx repository failures', async () => {
    const { controller, f74Repo, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-cb');

    f74Repo.save.mockRejectedValue(new Error('PG_REPLICA_RESET'));
    for (let i = 0; i < 5; i += 1) {
      await expect(
        controller.create(memberReq, baseSqlPayload, `idem-f74-cb-${i}`),
      ).rejects.toThrow('PG_REPLICA_RESET');
    }

    f74Repo.save.mockImplementation(async (entity) => {
      f74Repo.rows.push(entity);
      return entity;
    });

    const afterTrip = await controller.create(
      memberReq,
      baseSqlPayload,
      'idem-f74-cb-after',
    );
    expect(afterTrip.record.status).toBe('DEGRADED');
    expect(afterTrip.fallback?.degraded_fallback_used).toBe(true);
  });
});
