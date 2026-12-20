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
  type R26Batch2CheckpointEntity,
  type R26Batch2UsageLedgerEntity,
  type R26F06HybridSearchStateEntity,
  type R26F07WebRtcDialerStateEntity,
  type R26F08CrmMigratorStateEntity,
  type R26F09RebacIsolationStateEntity,
  type R26F10AiRouterDlpStateEntity,
} from 'src/engine/core-modules/r26-prod/batch2/entities/r26-batch2.entities';
import { R26F06HybridSearchController } from 'src/engine/core-modules/r26-prod/batch2/f06-hybrid-search/f06-hybrid-search.controller';
import { R26F06HybridSearchService } from 'src/engine/core-modules/r26-prod/batch2/f06-hybrid-search/f06-hybrid-search.service';
import { TypeOrmR26Batch2StateRepository } from 'src/engine/core-modules/r26-prod/batch2/repositories/r26-batch2-state.repository';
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

describe('R26-F06 R24 Sub-Second Hybrid CRM Search (4-Layer Production)', () => {
  const SECRET = 'f06-hybrid-search-test-signing-secret-32chars!!';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let f06Repo: ReturnType<
    typeof createMockTypeOrmRepo<R26F06HybridSearchStateEntity>
  >;
  let ledgerRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch2UsageLedgerEntity>
  >;
  let checkpointRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch2CheckpointEntity>
  >;
  let stateRepo: TypeOrmR26Batch2StateRepository;
  let service: R26F06HybridSearchService;
  let controller: R26F06HybridSearchController;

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

  const samplePayload = () => ({
    queryText: 'enterprise renewal acme',
    objectTypes: ['opportunity', 'account'] as const,
    filters: [
      {
        field: 'region',
        operator: 'eq' as const,
        value: 'EMEA',
        estimatedSelectivity: 0.4,
      },
      {
        field: 'arrUsd',
        operator: 'gte' as const,
        value: 50000,
        estimatedSelectivity: 0.1,
      },
    ],
    rrfK: 60,
    topK: 10,
    allowedRebacBits: [1, 2],
    candidates: [
      {
        recordId: 'opp-1',
        objectType: 'opportunity' as const,
        title: 'Acme EMEA Renewal',
        bm25Score: 18.5,
        vectorScore: 0.91,
        rebacBitIndex: 1,
        attributes: { region: 'EMEA', arrUsd: 120000 },
      },
      {
        recordId: 'opp-2',
        objectType: 'opportunity' as const,
        title: 'Acme Expansion',
        bm25Score: 12.0,
        vectorScore: 0.96,
        rebacBitIndex: 2,
        attributes: { region: 'EMEA', arrUsd: 80000 },
      },
      {
        recordId: 'opp-forbidden',
        objectType: 'opportunity' as const,
        title: 'Restricted Secret Deal',
        bm25Score: 99.0,
        vectorScore: 0.99,
        rebacBitIndex: 99, // NOT in allowedRebacBits
        attributes: { region: 'EMEA', arrUsd: 900000 },
      },
      {
        recordId: 'opp-small',
        objectType: 'opportunity' as const,
        title: 'Small SMB Deal',
        bm25Score: 15.0,
        vectorScore: 0.85,
        rebacBitIndex: 1,
        attributes: { region: 'EMEA', arrUsd: 10000 }, // filtered by arrUsd >= 50000
      },
    ],
    sloBudgetMs: 250,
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

    f06Repo = createMockTypeOrmRepo<R26F06HybridSearchStateEntity>();
    ledgerRepo = createMockTypeOrmRepo<R26Batch2UsageLedgerEntity>();
    checkpointRepo = createMockTypeOrmRepo<R26Batch2CheckpointEntity>();

    stateRepo = new TypeOrmR26Batch2StateRepository(
      f06Repo,
      createMockTypeOrmRepo<R26F07WebRtcDialerStateEntity>(),
      createMockTypeOrmRepo<R26F08CrmMigratorStateEntity>(),
      createMockTypeOrmRepo<R26F09RebacIsolationStateEntity>(),
      createMockTypeOrmRepo<R26F10AiRouterDlpStateEntity>(),
      ledgerRepo,
      checkpointRepo,
    );

    service = new R26F06HybridSearchService(stateRepo);
    controller = new R26F06HybridSearchController(authGuard, service);
  });

  it('orders predicates by lowest selectivity, enforces R22 ReBAC bitmap pre-filter, computes RRF, and persists via TypeORM', async () => {
    const token = makeToken('tenant-alpha', 'actor-1', ['member']);
    const result = await controller.create(
      makeReq(token),
      samplePayload(),
      'f06-idem-001',
    );

    expect(result.feature).toBe('R26-F06');
    expect(result.replayed).toBe(false);
    expect(result.queryPlan.strategy).toBe('PREDICATE_PUSHDOWN_BITMAP_RRF');
    // Lowest selectivity predicate (arrUsd: 0.1) pushed before region (0.4)
    expect(result.queryPlan.pushedFilters[0].field).toBe('arrUsd');
    expect(result.queryPlan.pushedFilters[1].field).toBe('region');
    // R22 bitmap pre-filter blocks opp-forbidden even though its scores are 99.0 / 0.99
    expect(result.filteredOutByRebac).toBe(1);
    expect(result.filteredOutByPredicate).toBe(1);
    expect(result.hits.map((h) => h.recordId)).toEqual(['opp-1', 'opp-2']);
    expect(result.hits[0].rrfScore).toBeGreaterThan(0);
    expect(result.cloudEvent.type).toBe(
      'com.meridian.r26.r24_sub_second_hybrid_crm_search.v1',
    );
    expect(f06Repo.save).toHaveBeenCalledTimes(1);
    expect(ledgerRepo.save).toHaveBeenCalledTimes(1);
    expect(checkpointRepo.save).toHaveBeenCalledTimes(1);
  });

  it('replays idempotently on duplicate Idempotency-Key and enforces optimistic locking 409', async () => {
    const token = makeToken('tenant-alpha', 'actor-1', ['member']);
    const first = await controller.create(
      makeReq(token),
      samplePayload(),
      'f06-idem-dup',
    );
    const replay = await controller.create(
      makeReq(token),
      samplePayload(),
      'f06-idem-dup',
    );

    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(first.record.id);

    const updated = await controller.update(makeReq(token), first.record.id, {
      expectedVersion: 1,
      topK: 1,
    });
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(makeReq(token), first.record.id, {
        expectedVersion: 1,
        topK: 5,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces cross-tenant 404 isolation, cascading delete, immutable ledger, and SSE stream', async () => {
    const alphaOp = makeToken('tenant-alpha', 'op-1', ['operator']);
    const betaViewer = makeToken('tenant-beta', 'viewer-2', ['viewer']);

    const created = await controller.create(
      makeReq(alphaOp),
      samplePayload(),
      'f06-iso-001',
    );

    await expect(
      controller.getOne(makeReq(betaViewer), created.record.id),
    ).rejects.toThrow(NotFoundException);

    const sse = await controller.stream(makeReq(alphaOp), created.record.id);
    expect(sse).toContain('event: r26.f06.checkpoint');
    expect(sse).toContain('event: r26.f06.complete');

    const usageBefore = await controller.usage(makeReq(alphaOp));
    expect(usageBefore.totalUnits).toBeGreaterThanOrEqual(1);

    const deleted = await controller.remove(
      makeReq(alphaOp),
      created.record.id,
    );
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBeGreaterThanOrEqual(1);

    const usageAfter = await controller.usage(makeReq(alphaOp));
    expect(usageAfter.totalUnits).toBe(usageBefore.totalUnits);
  });

  it('supports per-tenant degraded-mode SES-2 fallback and rejects unauthenticated/unauthorized/invalid requests', async () => {
    const opToken = makeToken('tenant-alpha', 'op-1', ['operator']);
    const viewerToken = makeToken('tenant-alpha', 'viewer-1', ['viewer']);

    await controller.setDegradedMode(makeReq(opToken), { degraded: true });
    const degradedRes = await controller.create(
      makeReq(opToken),
      samplePayload(),
      'f06-degraded-001',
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
      controller.create(makeReq(opToken), { queryText: '' }),
    ).rejects.toThrow(BadRequestException);
  });
});
