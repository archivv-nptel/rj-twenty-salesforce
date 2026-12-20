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
import { R26F36MultiRegionGeoReplicationController } from 'src/engine/core-modules/r26-prod/batch8/f36-multi-region-geo-replication/f36-multi-region-geo-replication.controller';
import {
  F36_ALIAS_ROUTE,
  F36_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch8/f36-multi-region-geo-replication/f36-multi-region-geo-replication.schema';
import {
  R26F36MultiRegionGeoReplicationService,
  validateRegionalShards,
} from 'src/engine/core-modules/r26-prod/batch8/f36-multi-region-geo-replication/f36-multi-region-geo-replication.service';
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
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const matches = Object.entries(where).every(
          ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
        );
        if (matches) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
  return { repo: repo as unknown as Repository<T>, rows };
}

const TEST_SIGNING_SECRET = 'r26-batch8-f36-signing-secret-0123456789abcdef';
const TEST_ENCRYPTION_KEY = 'r26-batch8-f36-encryption-key-0123456789abcdef';

function buildReq(
  tenantId: string,
  userId: string,
  roles: R26Role[],
  extraHeaders?: Record<string, string>,
) {
  const token = signR26Token(
    {
      sub: userId,
      workspaceId: tenantId,
      roles,
      iss: 'rj-twenty-salesforce',
      aud: 'meridian-r26-api',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    TEST_SIGNING_SECRET,
  );
  return {
    headers: {
      authorization: `Bearer ${token}`,
      ...extraHeaders,
    },
  };
}

describe('R26-F36 Active-Active Multi-Region Geo-Replication', () => {
  const origSigning = process.env.R26_SIGNING_SECRET;
  const origEncryption = process.env.R26_ENCRYPTION_KEY;

  beforeAll(() => {
    process.env.R26_SIGNING_SECRET = TEST_SIGNING_SECRET;
    process.env.R26_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
  });

  afterAll(() => {
    process.env.R26_SIGNING_SECRET = origSigning;
    process.env.R26_ENCRYPTION_KEY = origEncryption;
  });

  function setup() {
    const f36 =
      createMockTypeOrmRepo<R26F36RegionalShardDirectoryStateEntity>();
    const f37 =
      createMockTypeOrmRepo<R26F37EcosystemFederationLinkStateEntity>();
    const f38 = createMockTypeOrmRepo<R26F38WebWorkspaceSessionStateEntity>();
    const f39 = createMockTypeOrmRepo<R26F39DesktopSyncStateEntity>();
    const f40 =
      createMockTypeOrmRepo<R26F40PlatformIntegrationBindingStateEntity>();
    const ledger = createMockTypeOrmRepo<R26Batch8UsageLedgerEntity>();
    const ckpt = createMockTypeOrmRepo<R26Batch8CheckpointEntity>();

    const repository = new TypeOrmR26Batch8StateRepository(
      f36.repo,
      f37.repo,
      f38.repo,
      f39.repo,
      f40.repo,
      ledger.repo,
      ckpt.repo,
    );
    const envService = new R26ProdEnvService();
    const authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: async () => null },
      {
        findActiveMembership: async (userId, workspaceId) => ({
          userId,
          workspaceId,
          roles:
            userId === 'user-b'
              ? ['viewer']
              : ['viewer', 'member', 'operator', 'admin'],
          active: true,
        }),
      },
    );
    const service = new R26F36MultiRegionGeoReplicationService(
      repository,
      envService,
    );
    const controller = new R26F36MultiRegionGeoReplicationController(
      authGuard,
      service,
    );

    return { controller, f36, ledger, ckpt };
  }

  it('registers primary and alias controller paths', () => {
    const pathMeta = Reflect.getMetadata(
      'path',
      R26F36MultiRegionGeoReplicationController,
    ) as string[];
    expect(pathMeta).toEqual([F36_PRIMARY_ROUTE, F36_ALIAS_ROUTE]);
  });

  it('supports create, idempotency replay, optimistic update, SSE stream, and cascading delete', async () => {
    const { controller, ledger, ckpt } = setup();
    const req = buildReq('tenant-geo-1', 'user-1', ['operator', 'member']);

    const payload = {
      homeRegion: 'us-east-1',
      geoDnsHost: 'geo.meridian.example',
      replicationMode: 'ACTIVE_ACTIVE',
      consistencyLevel: 'BOUNDED_STALENESS',
      shards: [
        {
          region: 'us-east-1',
          role: 'PRIMARY',
          weight: 60,
          replicationLagMs: 4,
          healthy: true,
        },
        {
          region: 'eu-central-1',
          role: 'ACTIVE_REPLICA',
          weight: 40,
          replicationLagMs: 18,
          healthy: true,
        },
      ],
      measuredEdgeTtfbMs: 41,
      slaEdgeTtfbMs: 80,
    };

    const created = await controller.create(req, 'idem-geo-0001', payload);
    expect(created.replayed).toBe(false);
    expect(created.record?.version).toBe(1);
    expect(created.manifest?.ttfbSlaMet).toBe(true);
    expect(created.manifest?.attestationHmac).toMatch(/^[a-f0-9]{64}$/);
    expect(created.event.specversion).toBe('1.0');

    const replayed = await controller.create(req, 'idem-geo-0001', payload);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record?.id).toBe(created.record?.id);

    const id = created.record!.id;
    const updated = await controller.update(req, id, {
      expectedVersion: 1,
      failoverActive: true,
      measuredEdgeTtfbMs: 52,
    });
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(req, id, { expectedVersion: 1, failoverActive: false }),
    ).rejects.toThrow(ConflictException);

    const stream = await controller.stream(req, id);
    expect(stream).toContain('event: r26.f36.checkpoint');
    expect(stream).toContain('FAILOVER_EXECUTED');

    const usageBefore = await controller.usage(req);
    expect(usageBefore.totalUnits).toBe(3);

    const removed = await controller.remove(req, id);
    expect(removed.deleted).toBe(true);
    expect(removed.checkpointsRemoved).toBe(2);
    expect(ckpt.rows).toHaveLength(0);

    const usageAfter = await controller.usage(req);
    expect(usageAfter.totalUnits).toBe(3);
    expect(ledger.rows).toHaveLength(3);
  });

  it('enforces tenant isolation, auth failures, role RBAC, and Zod validation', async () => {
    const { controller } = setup();
    const tenantAReq = buildReq('tenant-a', 'user-a', ['member', 'operator']);
    const tenantBReq = buildReq('tenant-b', 'user-b', ['viewer']);

    await expect(
      controller.create({ headers: {} }, 'idem-unauth', {}),
    ).rejects.toThrow(UnauthorizedException);

    await expect(controller.create(tenantAReq, 'x', {})).rejects.toThrow(
      BadRequestException,
    );

    await expect(
      controller.create(tenantAReq, 'idem-bad-1', { homeRegion: '!' }),
    ).rejects.toThrow(BadRequestException);

    const created = await controller.create(tenantAReq, 'idem-iso-1', {
      homeRegion: 'ap-south-1',
      geoDnsHost: 'in.meridian.example',
      shards: [
        {
          region: 'ap-south-1',
          role: 'PRIMARY',
          weight: 100,
          replicationLagMs: 5,
          healthy: true,
        },
      ],
    });

    await expect(
      controller.getOne(tenantBReq, created.record!.id),
    ).rejects.toThrow(NotFoundException);

    await expect(
      controller.remove(tenantBReq, created.record!.id),
    ).rejects.toThrow(ForbiddenException);
  });

  it('returns SES-2 degraded fallback when tenant degraded mode is active', async () => {
    const { controller } = setup();
    const req = buildReq('tenant-deg-f36', 'user-1', ['operator', 'member']);
    await controller.setDegradedMode(req, { degraded: true });

    const degradedRes = await controller.create(req, 'idem-deg-001', {
      homeRegion: 'us-west-2',
      geoDnsHost: 'west.meridian.example',
      shards: [
        {
          region: 'us-west-2',
          role: 'PRIMARY',
          weight: 100,
          replicationLagMs: 6,
          healthy: true,
        },
      ],
    });
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });

  it('rejects duplicate shard regions and missing home region', () => {
    expect(() =>
      validateRegionalShards('us-east-1', [
        {
          region: 'eu-west-1',
          role: 'PRIMARY',
          weight: 100,
          replicationLagMs: 5,
          healthy: true,
        },
      ]),
    ).toThrow(BadRequestException);

    expect(() =>
      validateRegionalShards('us-east-1', [
        {
          region: 'us-east-1',
          role: 'PRIMARY',
          weight: 50,
          replicationLagMs: 5,
          healthy: true,
        },
        {
          region: 'US-EAST-1',
          role: 'ACTIVE_REPLICA',
          weight: 50,
          replicationLagMs: 8,
          healthy: true,
        },
      ]),
    ).toThrow(BadRequestException);
  });
});
