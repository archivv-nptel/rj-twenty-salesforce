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
  type R26Batch7CheckpointEntity,
  type R26Batch7UsageLedgerEntity,
  type R26F31DeploymentReleaseMetaStateEntity,
  type R26F32InstalledExtensionStateEntity,
  type R26F33I18nOverrideBundleStateEntity,
  type R26F34MobileSyncCursorStateEntity,
  type R26F35AutonomousAgentRunStateEntity,
} from 'src/engine/core-modules/r26-prod/batch7/entities/r26-batch7.entities';
import { R26F34OfflinePwaSyncController } from 'src/engine/core-modules/r26-prod/batch7/f34-offline-pwa-sync/f34-offline-pwa-sync.controller';
import {
  R26F34OfflinePwaSyncService,
  evaluateLighthousePwaReadiness,
  reconcileOfflineMutationQueue,
  signWebPushPayload,
} from 'src/engine/core-modules/r26-prod/batch7/f34-offline-pwa-sync/f34-offline-pwa-sync.service';
import { TypeOrmR26Batch7StateRepository } from 'src/engine/core-modules/r26-prod/batch7/repositories/r26-batch7-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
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
      async (where: Record<string, unknown>, patch: Partial<T>) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i];
          const matches = Object.entries(where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          );
          if (matches) {
            rows[i] = { ...row, ...patch, updatedAt: new Date() };
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (where: Record<string, unknown>) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i];
        const matches = Object.entries(where).every(
          ([k, v]) => (row as Record<string, unknown>)[k] === v,
        );
        if (matches) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };
  return repo as unknown as Repository<T>;
}

const SIGNING_SECRET = 'r26-f34-test-signing-secret-min-32-chars!!';

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = 'r26-f34-test-encryption-key-min-32-chars!!';

  const envService = new R26ProdEnvService();
  const stateRepo = new TypeOrmR26Batch7StateRepository(
    createMockTypeOrmRepo<R26F31DeploymentReleaseMetaStateEntity>(),
    createMockTypeOrmRepo<R26F32InstalledExtensionStateEntity>(),
    createMockTypeOrmRepo<R26F33I18nOverrideBundleStateEntity>(),
    createMockTypeOrmRepo<R26F34MobileSyncCursorStateEntity>(),
    createMockTypeOrmRepo<R26F35AutonomousAgentRunStateEntity>(),
    createMockTypeOrmRepo<R26Batch7UsageLedgerEntity>(),
    createMockTypeOrmRepo<R26Batch7CheckpointEntity>(),
  );

  const authGuard = new R26ProdAuthGuard(
    envService,
    { findActiveByHash: async () => null },
    {
      findActiveMembership: async (userId: string, workspaceId: string) => ({
        userId,
        workspaceId,
        roles: (userId === 'viewer-1'
          ? ['viewer']
          : userId === 'operator-1'
            ? ['operator']
            : ['member']) as R26Role[],
        active: true,
      }),
    },
  );

  const service = new R26F34OfflinePwaSyncService(stateRepo, envService);
  const controller = new R26F34OfflinePwaSyncController(authGuard, service);

  const issueBearer = (tenantId: string, actorId: string, roles: R26Role[]) =>
    signR26Token(
      {
        sub: actorId,
        workspaceId: tenantId,
        roles,
        iss: 'rj-twenty-salesforce',
        aud: 'meridian-r26-api',
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      SIGNING_SECRET,
    );

  const cleanup = () => {
    process.env.R26_SIGNING_SECRET = prevSecret;
    process.env.R26_ENCRYPTION_KEY = prevEnc;
  };

  return { controller, issueBearer, cleanup };
}

describe('R26-F34 Offline-First Responsive PWA & Push Alerts', () => {
  it('reconciles offline mutation queue with deduplication, cursor filtering, and deterministic LWW conflict resolution', () => {
    const res = reconcileOfflineMutationQueue(10, [
      {
        mutationId: 'm-stale',
        entityKey: 'opportunity:1',
        operation: 'PATCH',
        clientSeq: 9,
        clientTimestampMs: 1000,
        patch: { stage: 'OLD' },
      },
      {
        mutationId: 'm-1',
        entityKey: 'opportunity:2',
        operation: 'PATCH',
        clientSeq: 11,
        clientTimestampMs: 2000,
        patch: { amount: 100 },
      },
      {
        mutationId: 'm-1', // duplicate
        entityKey: 'opportunity:2',
        operation: 'PATCH',
        clientSeq: 11,
        clientTimestampMs: 2000,
        patch: { amount: 100 },
      },
      {
        mutationId: 'm-2', // newer timestamp wins
        entityKey: 'opportunity:2',
        operation: 'PATCH',
        clientSeq: 12,
        clientTimestampMs: 3000,
        patch: { amount: 250 },
      },
      {
        mutationId: 'm-tie-a',
        entityKey: 'account:7',
        operation: 'UPSERT',
        clientSeq: 13,
        clientTimestampMs: 4000,
        patch: { name: 'Alpha' },
      },
      {
        mutationId: 'm-tie-z', // tie-breaker by mutationId
        entityKey: 'account:7',
        operation: 'UPSERT',
        clientSeq: 14,
        clientTimestampMs: 4000,
        patch: { name: 'Zeta' },
      },
    ]);

    expect(res.previousCursor).toBe(10);
    expect(res.nextCursor).toBe(14);
    expect(res.discardedStaleCount).toBe(1);
    expect(res.discardedMutationIds).toEqual(['m-stale']);
    expect(res.deduplicatedCount).toBe(1);
    expect(res.conflictCount).toBe(2);
    expect(res.appliedCount).toBe(2);
    expect(res.syncStateDigestSha256).toHaveLength(64);
    expect(
      res.appliedMutations.find((m) => m.entityKey === 'opportunity:2')
        ?.mutationId,
    ).toBe('m-2');
    expect(
      res.appliedMutations.find((m) => m.entityKey === 'account:7')?.mutationId,
    ).toBe('m-tie-z');
  });

  it('signs Web Push payloads <= 4096 bytes, rejects oversize payloads with 400, and evaluates Lighthouse PWA SLA >= 95', () => {
    const signed = signWebPushPayload(
      'https://push.example.com/sub/abc',
      { title: 'Deal Won', body: 'Acme Corp signed $120k ARR' },
      SIGNING_SECRET,
    );
    expect(signed.payloadBytes).toBeLessThanOrEqual(4096);
    expect(signed.vapidSignatureHmac).toHaveLength(64);
    expect(signed.payloadDigestSha256).toHaveLength(64);

    expect(() =>
      signWebPushPayload(
        'https://push.example.com/sub/abc',
        { blob: 'x'.repeat(4200) },
        SIGNING_SECRET,
      ),
    ).toThrow(BadRequestException);

    const passEval = evaluateLighthousePwaReadiness({
      performance: 96,
      accessibility: 98,
      bestPractices: 95,
      seo: 97,
      installable: true,
      offlineCapable: true,
      serviceWorkerRegistered: true,
    });
    expect(passEval.compositeScore).toBe(96.5);
    expect(passEval.slaMet).toBe(true);

    const failEval = evaluateLighthousePwaReadiness({
      performance: 92,
      accessibility: 93,
      bestPractices: 94,
      seo: 91,
      installable: true,
      offlineCapable: false,
      serviceWorkerRegistered: true,
    });
    expect(failEval.compositeScore).toBe(92.5);
    expect(failEval.pwaChecksPassed).toBe(false);
    expect(failEval.slaMet).toBe(false);
  });

  it('supports idempotent CRUD, optimistic locking 409, SSE stream, cross-tenant 404, cascading delete, and immutable ledger', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const body = {
        deviceId: 'ios-pwa-001',
        storageBackend: 'OPFS',
        lastCursor: 5,
        mutations: [
          {
            mutationId: 'mut-a1',
            entityKey: 'task:101',
            operation: 'UPSERT',
            clientSeq: 6,
            clientTimestampMs: 5000,
            patch: { status: 'DONE' },
          },
          {
            mutationId: 'mut-a2',
            entityKey: 'task:102',
            operation: 'PATCH',
            clientSeq: 7,
            clientTimestampMs: 5100,
            patch: { title: 'Follow up' },
          },
        ],
        pushAlert: {
          endpoint: 'https://push.example.com/sub/tenant-a',
          title: 'Sync Complete',
          body: '2 offline edits merged',
          urgency: 'high',
        },
        lighthouseMetrics: {
          performance: 97,
          accessibility: 99,
          bestPractices: 96,
          seo: 98,
          installable: true,
          offlineCapable: true,
          serviceWorkerRegistered: true,
        },
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f34-001',
        body,
      );
      expect(created.replayed).toBe(false);
      expect(created.reconciliation.nextCursor).toBe(7);
      expect(created.reconciliation.appliedCount).toBe(2);
      expect(created.pushSignature?.vapidSignatureHmac).toHaveLength(64);
      expect(created.lighthouseEvaluation?.slaMet).toBe(true);

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f34-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);

      const updated = await controller.update(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
        {
          expectedVersion: 1,
          mutations: [
            {
              mutationId: 'mut-a3',
              entityKey: 'task:103',
              operation: 'UPSERT',
              clientSeq: 8,
              clientTimestampMs: 6000,
              patch: { status: 'OPEN' },
            },
          ],
        },
      );
      expect(updated.record.version).toBe(2);
      expect(updated.reconciliation?.nextCursor).toBe(8);

      await expect(
        controller.update(
          { headers: { authorization: `Bearer ${tokenA}` } },
          created.record.id,
          { expectedVersion: 1, status: 'FAILED' },
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      const sse = await controller.stream(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
      );
      expect(sse).toContain(
        'com.meridian.r26.offline_first_responsive_pwa_push_alerts.v1',
      );
      expect(sse).toContain('PWA_SYNC_ADVANCED');

      await expect(
        controller.getOne(
          { headers: { authorization: `Bearer ${tokenB}` } },
          created.record.id,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);

      const deleted = await controller.remove(
        { headers: { authorization: `Bearer ${opTokenA}` } },
        created.record.id,
      );
      expect(deleted.deleted).toBe(true);
      expect(deleted.checkpointsRemoved).toBe(2);

      const usage = await controller.usage({
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(usage.totalUnits).toBe(3); // 2 applied on create + 1 on update; delete never refunds
      expect(usage.totalEvents).toBe(3);
    } finally {
      cleanup();
    }
  });

  it('enforces 401/403/400 and triggers SES-2 degraded-mode fallback when push gateway is degraded', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const memberToken = issueBearer('tenant-deg', 'member-1', ['member']);
      const viewerToken = issueBearer('tenant-deg', 'viewer-1', ['viewer']);
      const opToken = issueBearer('tenant-deg', 'operator-1', ['operator']);

      await expect(controller.list({ headers: {} })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${viewerToken}` } },
          'idem-f34-403',
          {},
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          'x',
          { deviceId: 'dev-1' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f34-deg',
        {
          deviceId: 'android-pwa-009',
          lastCursor: 0,
          mutations: [
            {
              mutationId: 'm-deg-1',
              entityKey: 'contact:9',
              operation: 'PATCH',
              clientSeq: 1,
              clientTimestampMs: 7000,
              patch: { phone: '+1-555-0100' },
            },
          ],
          pushAlert: {
            endpoint: 'https://push.example.com/sub/deg',
            title: 'Deferred Alert',
            body: 'Queued while push gateway degraded',
          },
        },
      );

      expect(degradedRes.record.status).toBe('DEGRADED');
      expect(degradedRes.pushSignature).toBeNull();
      expect(
        'fallback' in degradedRes &&
          degradedRes.fallback?.degraded_fallback_used,
      ).toBe(true);
    } finally {
      cleanup();
    }
  });
});
