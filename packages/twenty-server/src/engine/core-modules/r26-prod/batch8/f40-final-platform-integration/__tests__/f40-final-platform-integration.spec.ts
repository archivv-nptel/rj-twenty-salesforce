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
import { R26F40FinalPlatformIntegrationController } from 'src/engine/core-modules/r26-prod/batch8/f40-final-platform-integration/f40-final-platform-integration.controller';
import {
  F40_ALIAS_ROUTE,
  F40_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch8/f40-final-platform-integration/f40-final-platform-integration.schema';
import {
  R26F40FinalPlatformIntegrationService,
  validatePlatformWorkflowDag,
} from 'src/engine/core-modules/r26-prod/batch8/f40-final-platform-integration/f40-final-platform-integration.service';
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

const TEST_SIGNING_SECRET = 'r26-batch8-f40-signing-secret-0123456789abcdef';
const TEST_ENCRYPTION_KEY = 'r26-batch8-f40-encryption-key-0123456789abcdef';

function buildReq(tenantId: string, userId: string, roles: R26Role[]) {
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
    },
  };
}

describe('R26-F40 Final Platform Integration (P1 Meridian Revenue OS)', () => {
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
    const service = new R26F40FinalPlatformIntegrationService(
      repository,
      envService,
    );
    const controller = new R26F40FinalPlatformIntegrationController(
      authGuard,
      service,
    );

    return { controller, ledger, ckpt };
  }

  it('registers primary and alias controller paths', () => {
    const pathMeta = Reflect.getMetadata(
      'path',
      R26F40FinalPlatformIntegrationController,
    ) as string[];
    expect(pathMeta).toEqual([F40_PRIMARY_ROUTE, F40_ALIAS_ROUTE]);
  });

  it('validates acyclic workflow DAGs and rejects cycles or self-loops', () => {
    const order = validatePlatformWorkflowDag([
      { from: 'R12', to: 'R29' },
      { from: 'R29', to: 'R26' },
      { from: 'R26', to: 'R18' },
      { from: 'R18', to: 'R20' },
    ]);
    expect(order).toEqual(['R12', 'R29', 'R26', 'R18', 'R20']);

    expect(() =>
      validatePlatformWorkflowDag([{ from: 'R26', to: 'R26' }]),
    ).toThrow(BadRequestException);

    expect(() =>
      validatePlatformWorkflowDag([
        { from: 'R12', to: 'R26' },
        { from: 'R26', to: 'R20' },
        { from: 'R20', to: 'R12' },
      ]),
    ).toThrow(BadRequestException);
  });

  it('supports CRUD, idempotency replay, optimistic lock 409, SSE stream, and cascading delete', async () => {
    const { controller, ledger, ckpt } = setup();
    const req = buildReq('tenant-p1-1', 'user-1', ['operator', 'member']);

    const payload = {
      platformId: 'P1_MERIDIAN_REVENUE_OS',
      zedToken: 'zed-tok-987654321',
      participatingRepos: ['R12', 'R18', 'R20', 'R21', 'R22', 'R26', 'R29'],
      workflowEdges: [
        { from: 'R12', to: 'R29' },
        { from: 'R29', to: 'R26' },
        { from: 'R26', to: 'R18' },
        { from: 'R18', to: 'R20' },
      ],
      standaloneGuaranteeVerified: true,
      measuredHopOverheadMs: 9,
      slaHopOverheadMs: 25,
    };

    const created = await controller.create(req, 'idem-p1-0001', payload);
    expect(created.replayed).toBe(false);
    expect(created.manifest?.hopSlaMet).toBe(true);
    expect(created.manifest?.topologicalOrder).toEqual([
      'R12',
      'R29',
      'R26',
      'R18',
      'R20',
    ]);
    expect(created.event.specversion).toBe('1.0');

    const replayed = await controller.create(req, 'idem-p1-0001', payload);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record?.id).toBe(created.record?.id);

    const id = created.record!.id;
    const updated = await controller.update(req, id, {
      expectedVersion: 1,
      bindingStatus: 'STANDALONE_FALLBACK',
      measuredHopOverheadMs: 14,
    });
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(req, id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    const stream = await controller.stream(req, id);
    expect(stream).toContain('event: r26.f40.checkpoint');
    expect(stream).toContain('STANDALONE_FALLBACK_ACTIVE');

    const usageBefore = await controller.usage(req);
    expect(usageBefore.totalUnits).toBe(8);

    const removed = await controller.remove(req, id);
    expect(removed.deleted).toBe(true);
    expect(removed.checkpointsRemoved).toBe(2);
    expect(ckpt.rows).toHaveLength(0);

    const usageAfter = await controller.usage(req);
    expect(usageAfter.totalUnits).toBe(8);
    expect(ledger.rows).toHaveLength(3);
  });

  it('enforces auth, RBAC, tenant isolation, and degraded standalone fallback', async () => {
    const { controller } = setup();
    const tenantAReq = buildReq('tenant-a', 'user-a', ['operator', 'member']);
    const tenantBReq = buildReq('tenant-b', 'user-b', ['viewer']);

    await expect(
      controller.create({ headers: {} }, 'idem-unauth', {}),
    ).rejects.toThrow(UnauthorizedException);

    const created = await controller.create(tenantAReq, 'idem-iso-p1', {
      zedToken: 'zed-secret-token',
    });

    await expect(
      controller.getOne(tenantBReq, created.record!.id),
    ).rejects.toThrow(NotFoundException);

    await expect(
      controller.remove(tenantBReq, created.record!.id),
    ).rejects.toThrow(ForbiddenException);

    await controller.setDegradedMode(tenantAReq, { degraded: true });
    const degradedRes = await controller.create(tenantAReq, 'idem-deg-p1', {
      zedToken: 'zed-secret-token-2',
    });
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
