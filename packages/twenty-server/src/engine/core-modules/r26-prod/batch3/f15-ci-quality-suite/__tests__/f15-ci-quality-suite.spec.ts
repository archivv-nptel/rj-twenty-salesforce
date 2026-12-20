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
  type R26Batch3CheckpointEntity,
  type R26Batch3UsageLedgerEntity,
  type R26F11TelemetrySloWindowStateEntity,
  type R26F12McpToolInvocationStateEntity,
  type R26F13CloudEventsOutboxStateEntity,
  type R26F14SearchSyncCheckpointStateEntity,
  type R26F15CiQualitySnapshotStateEntity,
} from 'src/engine/core-modules/r26-prod/batch3/entities/r26-batch3.entities';
import { R26F15CiQualitySuiteController } from 'src/engine/core-modules/r26-prod/batch3/f15-ci-quality-suite/f15-ci-quality-suite.controller';
import { R26F15CiQualitySuiteService } from 'src/engine/core-modules/r26-prod/batch3/f15-ci-quality-suite/f15-ci-quality-suite.service';
import { TypeOrmR26Batch3StateRepository } from 'src/engine/core-modules/r26-prod/batch3/repositories/r26-batch3-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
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

describe('R26-F15 Automated Contract, Load & Regression CI Suite (4-Layer Production)', () => {
  const SECRET = 'f15-ci-quality-suite-test-signing-secret-32chars!';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let f15Repo: ReturnType<
    typeof createMockTypeOrmRepo<R26F15CiQualitySnapshotStateEntity>
  >;
  let ledgerRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch3UsageLedgerEntity>
  >;
  let checkpointRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch3CheckpointEntity>
  >;
  let stateRepo: TypeOrmR26Batch3StateRepository;
  let service: R26F15CiQualitySuiteService;
  let controller: R26F15CiQualitySuiteController;

  const makeToken = (tenantId: string, actorId: string, roles: string[]) => {
    const now = Math.floor(Date.now() / 1000);
    return signR26Token(
      {
        sub: actorId,
        workspaceId: tenantId,
        roles: roles as ('viewer' | 'member' | 'operator' | 'admin')[],
        iss: 'rj-twenty-salesforce',
        aud: 'meridian-r26-api',
        exp: now + 3600,
      },
      SECRET,
    );
  };

  const makeReq = (token?: string): R26AuthRequestLike => ({
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

  const passingPayload = () => ({
    commitSha: 'cfb4334e',
    branchName: 'prod/batch-3-r26-f11-f15',
    maxPipelineSeconds: 480,
    hermeticFixtures: ['postgres-16', 'redis-7'] as const,
    contractChecks: [
      {
        contractId: 'contracts.crm.graph.graphql.v1',
        expectedSemVer: '1.0.0',
        observedSemVer: '1.2.0',
        breakingFieldsRemoved: 0,
      },
    ],
    loadBenchmarks: [
      {
        suiteName: 'hybrid-search-p95',
        baselineP95Ms: 40,
        observedP95Ms: 42,
        maxAllowedRegressionPct: 15,
        errorRatePct: 0,
        maxErrorRatePct: 0.5,
      },
    ],
    regressionSuites: [
      {
        suiteName: 'r26-prod-server',
        passedCount: 82,
        failedCount: 0,
        skippedCount: 0,
        durationSeconds: 38.5,
      },
    ],
  });

  beforeEach(() => {
    envService = new R26ProdEnvService({
      get: (key: string) => (key === 'APP_SECRET' ? SECRET : undefined),
    });
    authGuard = new R26ProdAuthGuard(
      envService,
      {
        findActiveByHash: jest.fn(async () => null),
      },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles: (userId.startsWith('op')
              ? ['operator']
              : userId.startsWith('viewer')
                ? ['viewer']
                : ['member']) as ('viewer' | 'member' | 'operator' | 'admin')[],
          }),
        ),
      },
    );

    f15Repo = createMockTypeOrmRepo<R26F15CiQualitySnapshotStateEntity>();
    ledgerRepo = createMockTypeOrmRepo<R26Batch3UsageLedgerEntity>();
    checkpointRepo = createMockTypeOrmRepo<R26Batch3CheckpointEntity>();

    stateRepo = new TypeOrmR26Batch3StateRepository(
      createMockTypeOrmRepo<R26F11TelemetrySloWindowStateEntity>(),
      createMockTypeOrmRepo<R26F12McpToolInvocationStateEntity>(),
      createMockTypeOrmRepo<R26F13CloudEventsOutboxStateEntity>(),
      createMockTypeOrmRepo<R26F14SearchSyncCheckpointStateEntity>(),
      f15Repo,
      ledgerRepo,
      checkpointRepo,
    );

    service = new R26F15CiQualitySuiteService(stateRepo);
    controller = new R26F15CiQualitySuiteController(authGuard, service);
  });

  it('passes quality gate when contracts, load P95, zero-skip regression, and SLA budget are green', async () => {
    const token = makeToken('tenant-alpha', 'actor-1', ['member']);
    const result = await controller.create(
      makeReq(token),
      passingPayload(),
      'f15-idem-001',
    );

    expect(result.feature).toBe('R26-F15');
    expect(result.evaluation.verdict).toBe('PASSED');
    expect(result.evaluation.violations).toEqual([]);
    expect(result.evaluation.withinRuntimeSla).toBe(true);
    expect(result.record.status).toBe('COMPLETED');
    expect(result.cloudEvent.type).toBe(
      'com.meridian.r26.automated_contract_load_regression_ci_suite.v1',
    );
    expect(f15Repo.save).toHaveBeenCalledTimes(1);
  });

  it('flags FAILED verdict on SemVer break, P95 load regression, skipped tests, and SLA overrun', async () => {
    const token = makeToken('tenant-alpha', 'actor-1', ['member']);
    const result = await controller.create(
      makeReq(token),
      {
        ...passingPayload(),
        maxPipelineSeconds: 30,
        contractChecks: [
          {
            contractId: 'contracts.crm.v1',
            expectedSemVer: '1.2.0',
            observedSemVer: '2.0.0',
            breakingFieldsRemoved: 2,
          },
        ],
        loadBenchmarks: [
          {
            suiteName: 'dialer-p95',
            baselineP95Ms: 50,
            observedP95Ms: 90,
            maxAllowedRegressionPct: 10,
            errorRatePct: 2.0,
            maxErrorRatePct: 0.5,
          },
        ],
        regressionSuites: [
          {
            suiteName: 'r26-prod',
            passedCount: 40,
            failedCount: 1,
            skippedCount: 2,
            durationSeconds: 45,
          },
        ],
      },
      'f15-fail-001',
    );

    expect(result.evaluation.verdict).toBe('FAILED');
    expect(result.record.status).toBe('FAILED');
    expect(result.evaluation.violations.length).toBeGreaterThanOrEqual(6);
  });

  it('enforces idempotency replay, optimistic locking 409, cross-tenant 404, cascading delete, immutable ledger, and SSE stream', async () => {
    const opToken = makeToken('tenant-alpha', 'op-1', ['operator']);
    const betaViewer = makeToken('tenant-beta', 'viewer-2', ['viewer']);

    const first = await controller.create(
      makeReq(opToken),
      passingPayload(),
      'f15-idem-dup',
    );
    const replay = await controller.create(
      makeReq(opToken),
      passingPayload(),
      'f15-idem-dup',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(first.record.id);

    await expect(
      controller.getOne(makeReq(betaViewer), first.record.id),
    ).rejects.toThrow(NotFoundException);

    const updated = await controller.update(makeReq(opToken), first.record.id, {
      expectedVersion: 1,
      maxPipelineSeconds: 600,
    });
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(makeReq(opToken), first.record.id, {
        expectedVersion: 1,
        maxPipelineSeconds: 500,
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(makeReq(opToken), first.record.id);
    expect(sse).toContain('event: r26.f15.checkpoint');
    expect(sse).toContain('event: r26.f15.complete');

    const usageBefore = await controller.usage(makeReq(opToken));
    const deleted = await controller.remove(makeReq(opToken), first.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBeGreaterThanOrEqual(1);
    const usageAfter = await controller.usage(makeReq(opToken));
    expect(usageAfter.totalUnits).toBe(usageBefore.totalUnits);
  });

  it('supports degraded-mode SES-2 fallback and rejects 401/403/400 requests', async () => {
    const opToken = makeToken('tenant-alpha', 'op-1', ['operator']);
    const viewerToken = makeToken('tenant-alpha', 'viewer-1', ['viewer']);

    await controller.setDegradedMode(makeReq(opToken), { degraded: true });
    const degradedRes = await controller.create(
      makeReq(opToken),
      passingPayload(),
      'f15-degraded-001',
    );
    expect(degradedRes.degradedFallback?.code).toBe(
      'OWN16_PROVIDER_UNAVAILABLE',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');

    await expect(controller.list(makeReq(undefined))).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.setDegradedMode(makeReq(viewerToken), { degraded: false }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.create(makeReq(opToken), { commitSha: 'bad' }),
    ).rejects.toThrow(BadRequestException);
  });
});
