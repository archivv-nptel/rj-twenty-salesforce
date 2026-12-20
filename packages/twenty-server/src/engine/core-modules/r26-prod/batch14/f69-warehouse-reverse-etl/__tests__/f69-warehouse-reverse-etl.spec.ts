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
  type R26Batch14CheckpointEntity,
  type R26Batch14UsageLedgerEntity,
  type R26F66PartnerPrmDealRegStateEntity,
  type R26F67CsRenewalPlaybooksStateEntity,
  type R26F68FuzzyDedupeMergeStateEntity,
  type R26F69WarehouseReverseEtlStateEntity,
  type R26F70AccountEnrichmentWorkerStateEntity,
} from 'src/engine/core-modules/r26-prod/batch14/entities/r26-batch14.entities';
import { R26F69WarehouseReverseEtlController } from 'src/engine/core-modules/r26-prod/batch14/f69-warehouse-reverse-etl/f69-warehouse-reverse-etl.controller';
import {
  F69_ALIAS_ROUTE,
  F69_EVENT_TYPE,
  F69_FEATURE_CODE,
  F69_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch14/f69-warehouse-reverse-etl/f69-warehouse-reverse-etl.schema';
import {
  decryptColumnMappings,
  R26F69WarehouseReverseEtlService,
} from 'src/engine/core-modules/r26-prod/batch14/f69-warehouse-reverse-etl/f69-warehouse-reverse-etl.service';
import { TypeOrmR26Batch14StateRepository } from 'src/engine/core-modules/r26-prod/batch14/repositories/r26-batch14-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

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

describe('R26-F69 Bidirectional Warehouse Reverse-ETL (Snowflake/BQ/CH)', () => {
  const signingSecret = 'r26-test-signing-secret-f69-32bytes!!';

  function buildHarness() {
    process.env.R26_SIGNING_SECRET = signingSecret;
    process.env.R26_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const f66Repo = createMockRepo<R26F66PartnerPrmDealRegStateEntity>();
    const f67Repo = createMockRepo<R26F67CsRenewalPlaybooksStateEntity>();
    const f68Repo = createMockRepo<R26F68FuzzyDedupeMergeStateEntity>();
    const f69Repo = createMockRepo<R26F69WarehouseReverseEtlStateEntity>();
    const f70Repo = createMockRepo<R26F70AccountEnrichmentWorkerStateEntity>();
    const ledgerRepo = createMockRepo<R26Batch14UsageLedgerEntity>();
    const cpRepo = createMockRepo<R26Batch14CheckpointEntity>();

    const stateRepo = new TypeOrmR26Batch14StateRepository(
      f66Repo as unknown as Repository<R26F66PartnerPrmDealRegStateEntity>,
      f67Repo as unknown as Repository<R26F67CsRenewalPlaybooksStateEntity>,
      f68Repo as unknown as Repository<R26F68FuzzyDedupeMergeStateEntity>,
      f69Repo as unknown as Repository<R26F69WarehouseReverseEtlStateEntity>,
      f70Repo as unknown as Repository<R26F70AccountEnrichmentWorkerStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch14UsageLedgerEntity>,
      cpRepo as unknown as Repository<R26Batch14CheckpointEntity>,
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

    const service = new R26F69WarehouseReverseEtlService(stateRepo, envService);
    const controller = new R26F69WarehouseReverseEtlController(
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

    return { controller, service, f69Repo, ledgerRepo, cpRepo, makeReq };
  }

  const basePayload = {
    pipelineName: 'rev-etl-accounts-sync',
    engine: 'SNOWFLAKE' as const,
    syncDirection: 'BIDIRECTIONAL' as const,
    sourceTable: 'ANALYTICS.MART.ACCOUNT_SCORES',
    targetObject: 'company',
    watermarkColumn: 'updated_at',
    lastWatermarkCursor: '2026-12-19T00:00:00.000Z',
    estimatedRowCount: 12_500,
    batchSize: 5000,
    columnMappings: [
      {
        sourceColumn: 'acct_email_secret',
        targetCrmField: 'primaryEmail',
        transform: 'LOWERCASE' as const,
        sensitive: true,
      },
      {
        sourceColumn: 'arr_cents',
        targetCrmField: 'annualRevenueCents',
        transform: 'CAST_NUMERIC' as const,
        sensitive: false,
      },
    ],
  };

  it('registers both primary and alias routes on the controller', () => {
    const routes = Reflect.getMetadata(
      PATH_METADATA,
      R26F69WarehouseReverseEtlController,
    );
    expect(routes).toEqual([F69_PRIMARY_ROUTE, F69_ALIAS_ROUTE]);
  });

  it('creates Snowflake, BigQuery, and ClickHouse sync plans with AES-256-GCM encryption, COPY batching, SLA check, idempotency replay, 409 conflicts, SSE, and immutable usage ledger', async () => {
    const { controller, f69Repo, ledgerRepo, cpRepo, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    const created = await controller.create(
      memberReq,
      basePayload,
      'idem-f69-snow-01',
    );
    expect(created.feature).toBe(F69_FEATURE_CODE);
    expect(created.replayed).toBe(false);
    expect(created.syncPlan.batchCount).toBe(3);
    expect(created.syncPlan.copyBatchPlan).toHaveLength(3);
    expect(created.syncPlan.copyBatchPlan[0].copyStrategy).toBe(
      'POSTGRES_COPY_UPSERT',
    );
    expect(created.syncPlan.slaWithin5MinLag).toBe(true);
    expect(created.syncPlan.mappedColumnCount).toBe(2);
    expect(created.syncPlan.ivHex).toMatch(/^[a-f0-9]{24}$/);
    expect(created.syncPlan.authTagHex).toMatch(/^[a-f0-9]{32}$/);
    expect(created.syncPlan.columnMapCiphertext.length).toBeGreaterThan(16);
    expect(created.syncPlan.syncPlanDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(created.syncPlan.attestationHmac).toMatch(/^[a-f0-9]{64}$/);
    expect(created.cloudEvent.type).toBe(F69_EVENT_TYPE);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.measuredLatencyMs).toBeGreaterThanOrEqual(0);

    const persistedJson = JSON.stringify(f69Repo.rows[0].payloadJson);
    expect(persistedJson).not.toContain('acct_email_secret');
    expect(persistedJson).not.toContain('primaryEmail');

    const decrypted = decryptColumnMappings(signingSecret, 'ws-alpha', {
      algorithm: 'aes-256-gcm',
      columnMapCiphertext: created.syncPlan.columnMapCiphertext,
      ivHex: created.syncPlan.ivHex,
      authTagHex: created.syncPlan.authTagHex,
    });
    expect(decrypted).toEqual(basePayload.columnMappings);

    const bq = await controller.create(
      memberReq,
      { ...basePayload, engine: 'BIGQUERY', syncDirection: 'WAREHOUSE_TO_CRM' },
      'idem-f69-bq-01',
    );
    expect(bq.syncPlan.engine).toBe('BIGQUERY');
    expect(bq.syncPlan.slaWithin5MinLag).toBe(true);

    const ch = await controller.create(
      memberReq,
      {
        ...basePayload,
        engine: 'CLICKHOUSE',
        syncDirection: 'CRM_TO_WAREHOUSE',
        estimatedRowCount: 2_500_000,
      },
      'idem-f69-ch-01',
    );
    expect(ch.syncPlan.engine).toBe('CLICKHOUSE');
    expect(ch.syncPlan.batchCount).toBe(500);
    expect(ch.syncPlan.slaWithin5MinLag).toBe(false);

    const replay = await controller.create(
      memberReq,
      basePayload,
      'idem-f69-snow-01',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    await expect(
      controller.create(
        memberReq,
        { ...basePayload, estimatedRowCount: 99_999 },
        'idem-f69-snow-01',
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      lastWatermarkCursor: '2026-12-19T12:00:00.000Z',
      estimatedRowCount: 20_000,
    });
    expect(updated.record.version).toBe(2);
    expect(updated.syncPlan.batchCount).toBe(4);
    expect(updated.syncPlan.mappedColumnCount).toBe(2);

    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 1,
        estimatedRowCount: 25_000,
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: SYNC_PLANNED_SNOWFLAKE_BIDIRECTIONAL');
    expect(sse).toContain('event: SYNC_UPDATED_SNOWFLAKE_BIDIRECTIONAL');

    const usageBeforeDelete = await controller.usage(memberReq);
    expect(usageBeforeDelete.totalUnits).toBeGreaterThan(0);

    const cpBeforeDelete = cpRepo.rows.filter(
      (c) => c.parentStateId === created.record.id,
    ).length;
    expect(cpBeforeDelete).toBe(2);

    const removed = await controller.remove(operatorReq, created.record.id);
    expect(removed.deleted).toBe(true);
    expect(removed.checkpointsRemoved).toBe(2);

    const usageAfterDelete = await controller.usage(memberReq);
    expect(usageAfterDelete.totalUnits).toBe(usageBeforeDelete.totalUnits);
    expect(
      ledgerRepo.rows.some(
        (r) => r.resourceId === created.record.id && r.action === 'DELETE',
      ),
    ).toBe(true);
  });

  it('rejects duplicate target CRM fields, unauthenticated requests, viewer mutations, and isolates degraded mode', async () => {
    const { controller, makeReq } = buildHarness();
    const viewerReq = makeReq('viewer-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const memberReq = makeReq('member-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(viewerReq, basePayload, 'idem-f69-viewer'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.setDegradedMode(memberReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.create(
        memberReq,
        {
          ...basePayload,
          columnMappings: [
            {
              sourceColumn: 'col_a',
              targetCrmField: 'primaryEmail',
              transform: 'DIRECT',
              sensitive: false,
            },
            {
              sourceColumn: 'col_b',
              targetCrmField: 'primaryEmail',
              transform: 'LOWERCASE',
              sensitive: false,
            },
          ],
        },
        'idem-f69-dup-target',
      ),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degradedAlpha = await controller.create(
      memberReq,
      basePayload,
      'idem-f69-deg-alpha',
    );
    expect(degradedAlpha.record.status).toBe('DEGRADED');
    expect(degradedAlpha.fallback?.degraded_fallback_used).toBe(true);

    const healthyBeta = await controller.create(
      otherTenantReq,
      basePayload,
      'idem-f69-healthy-beta',
    );
    expect(healthyBeta.record.status).toBe('COMPLETED');
    expect(healthyBeta.fallback).toBeUndefined();
  });

  it('opens circuit breaker after repeated non-4xx repository failures', async () => {
    const { controller, f69Repo, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-cb');

    f69Repo.save.mockRejectedValue(new Error('PG_CONNECTION_RESET'));
    for (let i = 0; i < 5; i += 1) {
      await expect(
        controller.create(memberReq, basePayload, `idem-f69-cb-${i}`),
      ).rejects.toThrow('PG_CONNECTION_RESET');
    }

    f69Repo.save.mockImplementation(async (entity) => {
      f69Repo.rows.push(entity);
      return entity;
    });

    const afterTrip = await controller.create(
      memberReq,
      basePayload,
      'idem-f69-cb-after',
    );
    expect(afterTrip.record.status).toBe('DEGRADED');
    expect(afterTrip.fallback?.degraded_fallback_used).toBe(true);
  });
});
