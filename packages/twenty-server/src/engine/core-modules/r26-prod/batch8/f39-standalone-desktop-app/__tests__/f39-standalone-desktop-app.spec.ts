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
  type R26Batch8CheckpointEntity,
  type R26Batch8UsageLedgerEntity,
  type R26F36RegionalShardDirectoryStateEntity,
  type R26F37EcosystemFederationLinkStateEntity,
  type R26F38WebWorkspaceSessionStateEntity,
  type R26F39DesktopSyncStateEntity,
  type R26F40PlatformIntegrationBindingStateEntity,
} from 'src/engine/core-modules/r26-prod/batch8/entities/r26-batch8.entities';
import { R26F39StandaloneDesktopAppController } from 'src/engine/core-modules/r26-prod/batch8/f39-standalone-desktop-app/f39-standalone-desktop-app.controller';
import {
  R26F39StandaloneDesktopAppService,
  evaluateDesktopSla,
  reconcileDesktopDeltaCursor,
} from 'src/engine/core-modules/r26-prod/batch8/f39-standalone-desktop-app/f39-standalone-desktop-app.service';
import { TypeOrmR26Batch8StateRepository } from 'src/engine/core-modules/r26-prod/batch8/repositories/r26-batch8-state.repository';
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

const SIGNING_SECRET = 'r26-f39-test-signing-secret-min-32-chars!!';
const VALID_UPDATER_DIGEST = `sha256:${'a'.repeat(64)}`;

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = 'r26-f39-test-encryption-key-min-32-chars!!';

  const envService = new R26ProdEnvService();
  const stateRepo = new TypeOrmR26Batch8StateRepository(
    createMockTypeOrmRepo<R26F36RegionalShardDirectoryStateEntity>(),
    createMockTypeOrmRepo<R26F37EcosystemFederationLinkStateEntity>(),
    createMockTypeOrmRepo<R26F38WebWorkspaceSessionStateEntity>(),
    createMockTypeOrmRepo<R26F39DesktopSyncStateEntity>(),
    createMockTypeOrmRepo<R26F40PlatformIntegrationBindingStateEntity>(),
    createMockTypeOrmRepo<R26Batch8UsageLedgerEntity>(),
    createMockTypeOrmRepo<R26Batch8CheckpointEntity>(),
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

  const service = new R26F39StandaloneDesktopAppService(stateRepo, envService);
  const controller = new R26F39StandaloneDesktopAppController(
    authGuard,
    service,
  );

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

describe('R26-F39 Standalone Desktop Application', () => {
  it('reconciles delta cursors deterministically with deduplication, stale filtering, conflict detection, and SHA-256 manifest', () => {
    const res = reconcileDesktopDeltaCursor(10, [
      {
        opId: 'op-stale',
        entity: 'account:1',
        opType: 'UPSERT',
        seq: 9,
        payloadDigest: 'abcd1234',
      },
      {
        opId: 'op-1',
        entity: 'opportunity:2',
        opType: 'UPSERT',
        seq: 11,
        payloadDigest: '1111aaaa',
      },
      {
        opId: 'op-1',
        entity: 'opportunity:2',
        opType: 'UPSERT',
        seq: 11,
        payloadDigest: '1111aaaa',
      },
      {
        opId: 'op-2',
        entity: 'opportunity:2',
        opType: 'DELETE',
        seq: 12,
        payloadDigest: '2222bbbb',
      },
      {
        opId: 'op-3',
        entity: 'contact:7',
        opType: 'UPSERT',
        seq: 13,
        payloadDigest: '3333cccc',
      },
    ]);

    expect(res.previousSeq).toBe(10);
    expect(res.nextSeq).toBe(13);
    expect(res.discardedStaleCount).toBe(1);
    expect(res.deduplicatedCount).toBe(1);
    expect(res.appliedCount).toBe(2);
    expect(res.conflictDetected).toBe(true);
    expect(res.conflictingEntities).toEqual(['opportunity:2']);
    expect(res.syncManifestSha256).toHaveLength(64);
    expect(
      res.appliedOps.find((op) => op.entity === 'opportunity:2')?.opId,
    ).toBe('op-2');
  });

  it('evaluates cold launch (< 1500ms) and idle RAM (< 180MB) SLAs accurately', () => {
    const pass = evaluateDesktopSla(920, 132);
    expect(pass.coldLaunchSlaMet).toBe(true);
    expect(pass.idleRamSlaMet).toBe(true);
    expect(pass.allSlaMet).toBe(true);

    const fail = evaluateDesktopSla(1500, 180);
    expect(fail.coldLaunchSlaMet).toBe(false);
    expect(fail.idleRamSlaMet).toBe(false);
    expect(fail.allSlaMet).toBe(false);
  });

  it('supports idempotent CRUD, optimistic locking 409, SSE stream, cross-tenant 404, cascading delete, and immutable ledger', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const body = {
        deviceId: 'macbook-pro-f39-01',
        osPlatform: 'MACOS',
        lastSeq: 5,
        pendingOps: [
          {
            opId: 'op-a1',
            entity: 'task:101',
            opType: 'UPSERT',
            seq: 6,
            payloadDigest: 'aaaa1111',
          },
          {
            opId: 'op-a2',
            entity: 'task:102',
            opType: 'DELETE',
            seq: 7,
            payloadDigest: 'bbbb2222',
          },
        ],
        keychainEnabled: true,
        airGappedMode: false,
        sqlCipherEnabled: true,
        autoUpdaterDigest: VALID_UPDATER_DIGEST,
        measuredColdLaunchMs: 880,
        measuredIdleRamMb: 124,
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f39-001',
        body,
      );
      expect(created.replayed).toBe(false);
      expect(created.reconciliation.nextSeq).toBe(7);
      expect(created.reconciliation.appliedCount).toBe(2);
      expect(created.slaEvaluation.allSlaMet).toBe(true);
      expect(created.cursorAttestationHmac).toHaveLength(64);

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f39-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);

      const updated = await controller.update(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
        {
          expectedVersion: 1,
          conflictResolution: 'MERGED',
          pendingOps: [
            {
              opId: 'op-a3',
              entity: 'task:103',
              opType: 'UPSERT',
              seq: 8,
              payloadDigest: 'cccc3333',
            },
          ],
          measuredColdLaunchMs: 910,
        },
      );
      expect(updated.record.version).toBe(2);
      expect(updated.reconciliation?.nextSeq).toBe(8);
      expect(updated.cursorAttestationHmac).toHaveLength(64);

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
        'com.meridian.r26.standalone_desktop_application.v1',
      );
      expect(sse).toContain('DESKTOP_SYNC_ADVANCED');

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
      expect(usage.totalUnits).toBe(3);
      expect(usage.totalEvents).toBe(3);
    } finally {
      cleanup();
    }
  });

  it('enforces 401/403/400 and triggers degraded-mode fallback when desktop sync gateway is degraded', async () => {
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
          'idem-f39-403',
          {},
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          'x',
          { deviceId: 'win-01' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          'idem-f39-bad-digest',
          {
            deviceId: 'win-desktop-01',
            osPlatform: 'WINDOWS',
            autoUpdaterDigest: 'md5:invalid',
          },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f39-deg',
        {
          deviceId: 'linux-airgap-09',
          osPlatform: 'LINUX',
          airGappedMode: true,
          autoUpdaterDigest: VALID_UPDATER_DIGEST,
          pendingOps: [
            {
              opId: 'op-deg-1',
              entity: 'contact:9',
              opType: 'UPSERT',
              seq: 1,
              payloadDigest: 'dddd4444',
            },
          ],
        },
      );

      expect(degradedRes.record.status).toBe('DEGRADED');
      expect(
        'fallback' in degradedRes &&
          degradedRes.fallback?.degraded_fallback_used,
      ).toBe(true);
    } finally {
      cleanup();
    }
  });
});
