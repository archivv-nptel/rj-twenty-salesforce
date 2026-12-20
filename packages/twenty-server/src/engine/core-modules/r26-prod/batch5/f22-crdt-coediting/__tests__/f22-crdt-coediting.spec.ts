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
import { R26F22CrdtCoeditingController } from 'src/engine/core-modules/r26-prod/batch5/f22-crdt-coediting/f22-crdt-coediting.controller';
import { F22_EVENT_TYPE } from 'src/engine/core-modules/r26-prod/batch5/f22-crdt-coediting/f22-crdt-coediting.schema';
import {
  computeDeltaSinceStateVector,
  mergeCrdtUpdates,
  pruneExpiredPresence,
  R26F22CrdtCoeditingService,
} from 'src/engine/core-modules/r26-prod/batch5/f22-crdt-coediting/f22-crdt-coediting.service';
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

describe('R26-F22 R11 CRDT Multiplayer Co-Editing & Presence (4-Layer Production)', () => {
  const SECRET = 'f22-crdt-coediting-test-signing-secret-32chars!!';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let f22Repo: ReturnType<
    typeof createMockTypeOrmRepo<R26F22CollabCrdtSnapshotStateEntity>
  >;
  let ledgerRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch5UsageLedgerEntity>
  >;
  let ckptRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch5CheckpointEntity>
  >;
  let service: R26F22CrdtCoeditingService;
  let controller: R26F22CrdtCoeditingController;

  const makeReq = (
    workspaceId: string,
    sub: string,
    roles: ('viewer' | 'member' | 'operator' | 'admin')[],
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
    process.env.R26_ENCRYPTION_KEY = 'f22-encryption-secret-must-be-32-chars!!';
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

    f22Repo = createMockTypeOrmRepo<R26F22CollabCrdtSnapshotStateEntity>();
    ledgerRepo = createMockTypeOrmRepo<R26Batch5UsageLedgerEntity>();
    ckptRepo = createMockTypeOrmRepo<R26Batch5CheckpointEntity>();

    const stateRepo = new TypeOrmR26Batch5StateRepository(
      createMockTypeOrmRepo<R26F21PerfBenchmarkRunStateEntity>(),
      f22Repo,
      createMockTypeOrmRepo<R26F23ReportScheduleStateEntity>(),
      createMockTypeOrmRepo<R26F24DocumentExportJobStateEntity>(),
      createMockTypeOrmRepo<R26F25ExperimentAssignmentStateEntity>(),
      ledgerRepo,
      ckptRepo,
    );

    service = new R26F22CrdtCoeditingService(stateRepo, envService);
    controller = new R26F22CrdtCoeditingController(authGuard, service);
  });

  it('converges commutatively on out-of-order CRDT updates and deterministic SHA-256 digest', () => {
    const updateA = {
      clientId: 'client-a',
      clock: 1,
      lamportTimestamp: 10,
      fieldPath: 'stage',
      value: 'DISCOVERY',
    };
    const updateB = {
      clientId: 'client-b',
      clock: 1,
      lamportTimestamp: 10,
      fieldPath: 'stage',
      value: 'NEGOTIATION',
    };
    const updateC = {
      clientId: 'client-a',
      clock: 2,
      lamportTimestamp: 12,
      fieldPath: 'amount',
      value: 250000,
    };

    const mergeOrder1 = mergeCrdtUpdates({}, [updateA, updateB, updateC]);
    const mergeOrder2 = mergeCrdtUpdates({}, [updateC, updateA, updateB]);
    const mergeOrder3 = mergeCrdtUpdates({}, [updateB, updateC, updateA]);

    // Tie on lamportTimestamp=10 & clock=1 breaks deterministically by clientId ('client-b' > 'client-a').
    expect(mergeOrder1.documentState).toEqual({
      amount: 250000,
      stage: 'NEGOTIATION',
    });
    expect(mergeOrder2.documentState).toEqual(mergeOrder1.documentState);
    expect(mergeOrder3.documentState).toEqual(mergeOrder1.documentState);

    expect(mergeOrder1.stateVector).toEqual({ 'client-a': 2, 'client-b': 1 });
    expect(mergeOrder2.stateVector).toEqual(mergeOrder1.stateVector);
    expect(mergeOrder3.stateVector).toEqual(mergeOrder1.stateVector);

    expect(mergeOrder1.snapshotDigestSha256).toHaveLength(64);
    expect(mergeOrder2.snapshotDigestSha256).toBe(
      mergeOrder1.snapshotDigestSha256,
    );
    expect(mergeOrder3.snapshotDigestSha256).toBe(
      mergeOrder1.snapshotDigestSha256,
    );
  });

  it('computes reconnect delta since state vector and prunes expired presence entries', () => {
    const updates = [
      {
        clientId: 'client-a',
        clock: 1,
        lamportTimestamp: 1,
        fieldPath: 'name',
        value: 'Alpha',
      },
      {
        clientId: 'client-a',
        clock: 2,
        lamportTimestamp: 3,
        fieldPath: 'name',
        value: 'Beta',
      },
      {
        clientId: 'client-b',
        clock: 1,
        lamportTimestamp: 2,
        fieldPath: 'owner',
        value: 'u-2',
      },
    ];

    const delta = computeDeltaSinceStateVector(updates, { 'client-a': 1 });
    expect(delta).toHaveLength(2);
    expect(delta.map((u) => `${u.clientId}:${u.clock}`)).toEqual([
      'client-b:1',
      'client-a:2',
    ]);

    const nowIso = '2026-12-19T10:00:30.000Z';
    const pruned = pruneExpiredPresence(
      [
        {
          clientId: 'fresh-1',
          userId: 'u-1',
          lastSeenIso: '2026-12-19T10:00:20.000Z',
        },
        {
          clientId: 'expired-1',
          userId: 'u-2',
          lastSeenIso: '2026-12-19T09:59:50.000Z',
        },
      ],
      nowIso,
      30_000,
    );

    expect(pruned.activePresence.map((p) => p.clientId)).toEqual(['fresh-1']);
    expect(pruned.evictedCount).toBe(1);
    expect(pruned.evictedClientIds).toEqual(['expired-1']);
  });

  it('supports CRUD, idempotency replay, optimistic locking 409, delta catch-up, SSE stream, and immutable ledger on delete', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const opReq = makeReq('tenant-a', 'op-1', ['operator']);
    const nowIso = '2026-12-19T10:00:30.000Z';

    const created = await controller.create(
      memberReq,
      {
        documentId: 'opp-101',
        entityType: 'opportunity',
        initialState: { title: 'Initial Deal' },
        updates: [
          {
            clientId: 'client-a',
            clock: 1,
            lamportTimestamp: 5,
            fieldPath: 'title',
            value: 'Meridian Deal',
          },
        ],
        presence: [
          {
            clientId: 'client-a',
            userId: 'member-1',
            cursorField: 'title',
            lastSeenIso: '2026-12-19T10:00:25.000Z',
          },
          {
            clientId: 'client-stale',
            userId: 'member-9',
            lastSeenIso: '2026-12-19T09:59:00.000Z',
          },
        ],
        nowIso,
      },
      'idem-f22-001',
    );

    expect(created.replayed).toBe(false);
    expect(created.cloudEvent.type).toBe(F22_EVENT_TYPE);
    expect(created.documentState).toEqual({ title: 'Meridian Deal' });
    expect(created.activePresence).toHaveLength(1);
    expect(created.evictedPresenceCount).toBe(1);
    expect(created.slaMet).toBe(true);
    expect(f22Repo.save).toHaveBeenCalled();

    const replay = await controller.create(
      memberReq,
      {
        documentId: 'opp-101',
        entityType: 'opportunity',
        initialState: { title: 'Initial Deal' },
        updates: [
          {
            clientId: 'client-a',
            clock: 1,
            lamportTimestamp: 5,
            fieldPath: 'title',
            value: 'Meridian Deal',
          },
        ],
        presence: [
          {
            clientId: 'client-a',
            userId: 'member-1',
            cursorField: 'title',
            lastSeenIso: '2026-12-19T10:00:25.000Z',
          },
          {
            clientId: 'client-stale',
            userId: 'member-9',
            lastSeenIso: '2026-12-19T09:59:00.000Z',
          },
        ],
        nowIso,
      },
      'idem-f22-001',
    );
    expect(replay.replayed).toBe(true);

    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      incomingUpdates: [
        {
          clientId: 'client-b',
          clock: 1,
          lamportTimestamp: 8,
          fieldPath: 'amount',
          value: 42000,
        },
      ],
      sinceStateVector: { 'client-a': 1 },
      nowIso,
    });
    expect(updated.record.version).toBe(2);
    expect(updated.stateVector).toEqual({ 'client-a': 1, 'client-b': 1 });
    expect(updated.deltaSinceVector).toHaveLength(1);
    expect(updated.deltaSinceVector[0]?.fieldPath).toBe('amount');
    expect(updated.p95LatencyMs).toBeLessThan(40);

    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 1,
        incomingUpdates: [],
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('CRDT_DELTA_MERGED');

    const usageBefore = await controller.usage(memberReq);
    const deleted = await controller.remove(opReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    const usageAfter = await controller.usage(memberReq);
    expect(usageAfter.totalUnits).toBe(usageBefore.totalUnits);
  });

  it('rejects 401/403/400/cross-tenant 404 and returns SES-2 fallback in degraded mode', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const viewerReq = makeReq('tenant-a', 'viewer-1', ['viewer']);
    const opReq = makeReq('tenant-a', 'op-1', ['operator']);
    const otherTenantReq = makeReq('tenant-b', 'member-2', ['member']);

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(viewerReq, {
        documentId: 'opp-blocked',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.create(memberReq, {
        documentId: 'x',
      }),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(opReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      {
        documentId: 'opp-degraded',
      },
      'idem-f22-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.degradedFallback?.degraded_fallback_used).toBe(true);

    await expect(
      controller.getOne(otherTenantReq, degraded.record.id),
    ).rejects.toThrow(NotFoundException);
  });
});
