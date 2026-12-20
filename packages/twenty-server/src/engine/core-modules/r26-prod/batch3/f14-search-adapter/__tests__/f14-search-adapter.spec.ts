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
import { R26F14SearchAdapterController } from 'src/engine/core-modules/r26-prod/batch3/f14-search-adapter/f14-search-adapter.controller';
import {
  computeQuantizedCosineSimilarity,
  F14_EVENT_TYPE,
  quantizeToInt8,
  R26F14SearchAdapterService,
} from 'src/engine/core-modules/r26-prod/batch3/f14-search-adapter/f14-search-adapter.service';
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

describe('R26-F14 R24 Hybrid Lexical-Vector Search Adapter (4-Layer Production)', () => {
  const SECRET = 'f14-search-adapter-test-signing-secret-32chars!!';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let f14Repo: ReturnType<
    typeof createMockTypeOrmRepo<R26F14SearchSyncCheckpointStateEntity>
  >;
  let ledgerRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch3UsageLedgerEntity>
  >;
  let checkpointRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch3CheckpointEntity>
  >;
  let stateRepo: TypeOrmR26Batch3StateRepository;
  let service: R26F14SearchAdapterService;
  let controller: R26F14SearchAdapterController;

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
    queryText: 'enterprise annual contract renewal',
    queryEmbedding: [0.9, 0.4, 0.1, -0.2],
    syncCursor: 'cursor-2026-12-18T00:00:00Z#0042',
    deletedCount: 2,
    rrfK: 60,
    topK: 10,
    slaBudgetMs: 45,
    documents: [
      {
        recordId: 'doc-lexical-leader',
        objectType: 'opportunity' as const,
        title: 'Enterprise Renewal Q4',
        bm25Score: 24.5,
        embedding: [0.1, -0.8, 0.7, 0.5],
        deleted: false,
      },
      {
        recordId: 'doc-hybrid-best',
        objectType: 'account' as const,
        title: 'Acme Enterprise Annual Contract',
        bm25Score: 21.0,
        embedding: [0.89, 0.41, 0.09, -0.21],
        deleted: false,
      },
      {
        recordId: 'doc-vector-only',
        objectType: 'note' as const,
        title: 'Semantic Alignment Brief',
        bm25Score: 4.0,
        embedding: [0.85, 0.38, 0.12, -0.18],
        deleted: false,
      },
      {
        recordId: 'doc-tombstoned',
        objectType: 'contact' as const,
        title: 'Deleted Lead Record',
        bm25Score: 99.0,
        embedding: [0.9, 0.4, 0.1, -0.2],
        deleted: true,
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

    f14Repo = createMockTypeOrmRepo<R26F14SearchSyncCheckpointStateEntity>();
    ledgerRepo = createMockTypeOrmRepo<R26Batch3UsageLedgerEntity>();
    checkpointRepo = createMockTypeOrmRepo<R26Batch3CheckpointEntity>();

    stateRepo = new TypeOrmR26Batch3StateRepository(
      createMockTypeOrmRepo<R26F11TelemetrySloWindowStateEntity>(),
      createMockTypeOrmRepo<R26F12McpToolInvocationStateEntity>(),
      createMockTypeOrmRepo<R26F13CloudEventsOutboxStateEntity>(),
      f14Repo,
      createMockTypeOrmRepo<R26F15CiQualitySnapshotStateEntity>(),
      ledgerRepo,
      checkpointRepo,
    );

    service = new R26F14SearchAdapterService(stateRepo);
    controller = new R26F14SearchAdapterController(authGuard, service);
  });

  it('quantizes float embeddings to int8, scores quantized cosine similarity, fuses BM25+ANN via RRF, and tracks sync checkpoint digest', async () => {
    const q = quantizeToInt8([1.0, -0.5, 0.25, 0.0]);
    expect(q.values).toEqual([127, -63, 32, 0]);
    expect(q.dimensions).toBe(4);
    expect(q.values.every((v) => v >= -127 && v <= 127)).toBe(true);

    const sameCos = computeQuantizedCosineSimilarity(q.values, q.values);
    expect(sameCos).toBeCloseTo(1, 5);
    const orthoCos = computeQuantizedCosineSimilarity([127, 0], [0, 127]);
    expect(orthoCos).toBe(0);

    const token = makeToken('tenant-alpha', 'actor-1', ['member']);
    const result = await controller.create(
      makeReq(token),
      samplePayload(),
      'f14-idem-001',
    );

    expect(result.feature).toBe('R26-F14');
    expect(result.replayed).toBe(false);
    expect(result.rankingMode).toBe('HYBRID_INT8_RRF');
    // Tombstoned document is excluded from hits and counted in deletedCount (2 + 1 = 3)
    expect(result.checkpoint.syncCursor).toBe(
      'cursor-2026-12-18T00:00:00Z#0042',
    );
    expect(result.checkpoint.indexedCount).toBe(3);
    expect(result.checkpoint.deletedCount).toBe(3);
    expect(result.checkpoint.checkpointDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    // Hybrid RRF ranks doc-hybrid-best #1 (bm25Rank=2, annRank=1) ahead of doc-lexical-leader (bm25Rank=1, annRank=3)
    expect(result.hits.map((h) => h.recordId)).toEqual([
      'doc-hybrid-best',
      'doc-lexical-leader',
      'doc-vector-only',
    ]);
    expect(result.hits[0].bm25Rank).toBe(2);
    expect(result.hits[0].annRank).toBe(1);
    expect(result.hits[0].quantizedCosineSimilarity).toBeGreaterThan(0.99);
    expect(result.hits[0].rrfScore).toBeCloseTo(1 / 62 + 1 / 61, 6);
    expect(result.p95SlaMs).toBe(45);
    expect(result.withinSla).toBe(true);
    expect(result.cloudEvent.type).toBe(F14_EVENT_TYPE);
    expect(result.cloudEvent.type).toBe(
      'com.meridian.r26.r24_hybrid_lexical_vector_search_adapter.v1',
    );
    expect(f14Repo.save).toHaveBeenCalledTimes(1);
    expect(ledgerRepo.save).toHaveBeenCalledTimes(1);
    expect(checkpointRepo.save).toHaveBeenCalledTimes(1);
  });

  it('replays idempotently on duplicate Idempotency-Key, advances sync checkpoint via PATCH, and enforces optimistic locking 409', async () => {
    const token = makeToken('tenant-alpha', 'actor-1', ['member']);
    const first = await controller.create(
      makeReq(token),
      samplePayload(),
      'f14-idem-dup',
    );
    const replay = await controller.create(
      makeReq(token),
      samplePayload(),
      'f14-idem-dup',
    );

    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(first.record.id);
    expect(f14Repo.save).toHaveBeenCalledTimes(1);

    const listed = await controller.list(makeReq(token), '10');
    expect(listed.count).toBe(1);

    const fetched = await controller.getOne(makeReq(token), first.record.id);
    expect(fetched.record.id).toBe(first.record.id);

    const updated = await controller.update(makeReq(token), first.record.id, {
      expectedVersion: 1,
      syncCursor: 'cursor-2026-12-18T00:05:00Z#0099',
      deletedCount: 5,
      topK: 2,
    });
    expect(updated.record.version).toBe(2);
    expect(updated.checkpoint.syncCursor).toBe(
      'cursor-2026-12-18T00:05:00Z#0099',
    );
    expect(updated.checkpoint.deletedCount).toBe(6);
    expect(updated.checkpoint.checkpointDigestSha256).not.toBe(
      first.checkpoint.checkpointDigestSha256,
    );
    expect(updated.hits).toHaveLength(2);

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
      'f14-iso-001',
    );

    await expect(
      controller.getOne(makeReq(betaViewer), created.record.id),
    ).rejects.toThrow(NotFoundException);
    await expect(
      controller.stream(makeReq(betaViewer), created.record.id),
    ).rejects.toThrow(NotFoundException);

    const sse = await controller.stream(makeReq(alphaOp), created.record.id);
    expect(sse).toContain('event: r26.f14.checkpoint');
    expect(sse).toContain('event: r26.f14.complete');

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

  it('falls back to lexical-only BM25 ranking in degraded mode and rejects 401/403/400 requests', async () => {
    const opToken = makeToken('tenant-alpha', 'op-1', ['operator']);
    const viewerToken = makeToken('tenant-alpha', 'viewer-1', ['viewer']);

    await controller.setDegradedMode(makeReq(opToken), { degraded: true });
    const degradedRes = await controller.create(
      makeReq(opToken),
      samplePayload(),
      'f14-degraded-001',
    );

    expect(degradedRes.degradedFallback?.code).toBe(
      'OWN16_PROVIDER_UNAVAILABLE',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');
    expect(degradedRes.rankingMode).toBe('LEXICAL_BM25_FALLBACK');
    // Lexical-only BM25 puts doc-lexical-leader (24.5) ahead of doc-hybrid-best (21.0)
    expect(degradedRes.hits[0].recordId).toBe('doc-lexical-leader');
    expect(degradedRes.hits[0].annRank).toBeNull();
    expect(degradedRes.hits[0].quantizedCosineSimilarity).toBe(0);

    await expect(controller.list(makeReq(undefined))).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.setDegradedMode(makeReq(viewerToken), { degraded: false }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.create(makeReq(opToken), { queryText: '' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.update(makeReq(opToken), randomUUID(), { expectedVersion: 0 }),
    ).rejects.toThrow(BadRequestException);
  });
});
