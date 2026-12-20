import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import {
  type R26Batch5CheckpointEntity,
  type R26Batch5UsageLedgerEntity,
  type R26F21PerfBenchmarkRunStateEntity,
  type R26F22CollabCrdtSnapshotStateEntity,
  type R26F23ReportScheduleStateEntity,
  type R26F24DocumentExportJobStateEntity,
  type R26F25ExperimentAssignmentStateEntity,
} from 'src/engine/core-modules/r26-prod/batch5/entities/r26-batch5.entities';
import { R26F21EdgeCachingController } from 'src/engine/core-modules/r26-prod/batch5/f21-edge-caching/f21-edge-caching.controller';
import {
  buildSingleflightKey,
  evaluateEdgeLatencyBenchmark,
  R26F21EdgeCachingService,
} from 'src/engine/core-modules/r26-prod/batch5/f21-edge-caching/f21-edge-caching.service';
import { TypeOrmR26Batch5StateRepository } from 'src/engine/core-modules/r26-prod/batch5/repositories/r26-batch5-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockTypeOrmRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  const repo = {
    create: jest.fn((partial: Partial<T>) => ({ ...partial }) as T),
    save: jest.fn(async (entity: T) => {
      const now = new Date();
      const saved = {
        ...entity,
        id: entity.id ?? randomUUID(),
        createdAt: now,
        updatedAt: now,
      } as T;
      const idx = rows.findIndex((r) => r.id === saved.id);
      if (idx >= 0) {
        rows[idx] = saved;
      } else {
        rows.push(saved);
      }
      return saved;
    }),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return (
        rows.find((r) =>
          Object.entries(where).every(
            ([k, v]) => (r as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(
      async ({
        where,
        take,
      }: {
        where?: Record<string, unknown>;
        take?: number;
      }) => {
        const filtered = where
          ? rows.filter((r) =>
              Object.entries(where).every(
                ([k, v]) => (r as Record<string, unknown>)[k] === v,
              ),
            )
          : [...rows];
        return typeof take === 'number' ? filtered.slice(0, take) : filtered;
      },
    ),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        partial: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          const match = Object.entries(criteria).every(
            ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
          );
          if (match) {
            rows[i] = { ...rows[i], ...partial, updatedAt: new Date() } as T;
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const match = Object.entries(criteria).every(
          ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
        );
        if (match) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
  return repo as unknown as Repository<T> & {
    save: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
}

describe('R26-F21 Edge Caching, Streaming & Latency Optimization (4-Layer Production)', () => {
  const SECRET = 'f21-edge-caching-test-signing-secret-min-32-chars!!';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let f21Repo: ReturnType<
    typeof createMockTypeOrmRepo<R26F21PerfBenchmarkRunStateEntity>
  >;
  let service: R26F21EdgeCachingService;
  let controller: R26F21EdgeCachingController;

  const makeReq = (
    workspaceId: string,
    sub: string,
    roles: R26Role[],
  ): R26AuthRequestLike => ({
    headers: {
      authorization: `Bearer ${signR26Token(
        {
          sub,
          workspaceId,
          roles,
          iss: 'rj-twenty-salesforce',
          aud: 'meridian-r26-api',
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        SECRET,
      )}`,
    },
  });

  beforeEach(() => {
    process.env.R26_SIGNING_SECRET = SECRET;
    process.env.R26_ENCRYPTION_KEY = 'f21-encryption-key-must-be-32-chars!!';
    envService = new R26ProdEnvService();
    authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(async (userId, workspaceId) => ({
          userId,
          workspaceId,
          active: true,
          roles: (userId.startsWith('op-')
            ? ['operator', 'member', 'viewer']
            : userId.startsWith('viewer-')
              ? ['viewer']
              : ['member', 'viewer']) as R26Role[],
        })),
      },
    );

    f21Repo = createMockTypeOrmRepo<R26F21PerfBenchmarkRunStateEntity>();
    const stateRepo = new TypeOrmR26Batch5StateRepository(
      f21Repo,
      createMockTypeOrmRepo<R26F22CollabCrdtSnapshotStateEntity>(),
      createMockTypeOrmRepo<R26F23ReportScheduleStateEntity>(),
      createMockTypeOrmRepo<R26F24DocumentExportJobStateEntity>(),
      createMockTypeOrmRepo<R26F25ExperimentAssignmentStateEntity>(),
      createMockTypeOrmRepo<R26Batch5UsageLedgerEntity>(),
      createMockTypeOrmRepo<R26Batch5CheckpointEntity>(),
    );

    service = new R26F21EdgeCachingService(stateRepo);
    controller = new R26F21EdgeCachingController(authGuard, service);
  });

  it('computes 40%+ P95 latency reduction and tenant-scoped singleflight SHA-256 keys', () => {
    const evalRes = evaluateEdgeLatencyBenchmark({
      baselineLatenciesMs: [180, 190, 200, 220, 250],
      optimizedLatenciesMs: [60, 70, 80, 90, 100],
      concurrentRequests: 50,
      originCallsExecuted: 1,
      targetReductionPercent: 40,
    });
    expect(evalRes.p95ReductionPercent).toBeGreaterThanOrEqual(40);
    expect(evalRes.slaReductionMet).toBe(true);
    expect(evalRes.coalescingRatio).toBe(0.98);

    const k1 = buildSingleflightKey('tenant-a', '/api/deals', 'q=open');
    const k2 = buildSingleflightKey('tenant-b', '/api/deals', 'q=open');
    expect(k1).toHaveLength(64);
    expect(k1).not.toBe(k2);
  });

  it('persists benchmark run, replays idempotently, updates optimistically, streams SSE, and preserves immutable ledger on delete', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const opReq = makeReq('tenant-a', 'op-1', ['operator']);

    const created = await controller.create(
      memberReq,
      {
        routePattern: '/api/v2/deals',
        cachePolicy: 'SINGLEFLIGHT_COALESCE',
        ttlSeconds: 90,
        coalesceKey: 'pipeline-q4',
        baselineLatenciesMs: [150, 180, 200, 240, 300],
        optimizedLatenciesMs: [50, 60, 70, 80, 100],
        concurrentRequests: 100,
        originCallsExecuted: 2,
      },
      'idem-f21-001',
    );

    expect(created.replayed).toBe(false);
    expect(created.evaluation.slaReductionMet).toBe(true);
    expect(created.record.status).toBe('COMPLETED');
    expect(f21Repo.save).toHaveBeenCalled();

    const replay = await controller.create(
      memberReq,
      {
        routePattern: '/api/v2/deals',
        cachePolicy: 'SINGLEFLIGHT_COALESCE',
        ttlSeconds: 90,
        coalesceKey: 'pipeline-q4',
        baselineLatenciesMs: [150, 180, 200, 240, 300],
        optimizedLatenciesMs: [50, 60, 70, 80, 100],
        concurrentRequests: 100,
        originCallsExecuted: 2,
      },
      'idem-f21-001',
    );
    expect(replay.replayed).toBe(true);

    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      ttlSeconds: 120,
    });
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 1,
        ttlSeconds: 30,
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: checkpoint');

    const usageBefore = await controller.usage(memberReq);
    const deleted = await controller.remove(opReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    const usageAfter = await controller.usage(memberReq);
    expect(usageAfter.totalUnits).toBe(usageBefore.totalUnits);
  });

  it('enforces auth, RBAC, validation, cross-tenant isolation, and degraded edge-bypass fallback', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const viewerReq = makeReq('tenant-a', 'viewer-1', ['viewer']);
    const opReq = makeReq('tenant-a', 'op-1', ['operator']);
    const otherTenantReq = makeReq('tenant-b', 'member-2', ['member']);

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(viewerReq, {
        routePattern: '/api/deals',
        coalesceKey: 'k1',
        baselineLatenciesMs: [100, 120],
        optimizedLatenciesMs: [40, 50],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.create(memberReq, { routePattern: '' }),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(opReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      {
        routePattern: '/api/deals',
        coalesceKey: 'k-deg',
        baselineLatenciesMs: [100, 150],
        optimizedLatenciesMs: [40, 50],
      },
      'idem-f21-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.record.payloadJson.cachePolicy).toBe('EDGE_BYPASS');
    expect(degraded.degradedFallback?.degraded_fallback_used).toBe(true);

    await expect(
      controller.getOne(otherTenantReq, degraded.record.id),
    ).rejects.toThrow(NotFoundException);
  });
});
