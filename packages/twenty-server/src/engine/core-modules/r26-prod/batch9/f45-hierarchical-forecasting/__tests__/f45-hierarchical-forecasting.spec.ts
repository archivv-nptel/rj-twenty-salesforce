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
  type R26Batch9CheckpointEntity,
  type R26Batch9UsageLedgerEntity,
  type R26F41PolymorphicObjectRollupStateEntity,
  type R26F42FormulaDagFieldStateEntity,
  type R26F43BitemporalRecordHistoryStateEntity,
  type R26F44SandboxSchemaPromotionStateEntity,
  type R26F45HierarchicalForecastStateEntity,
} from 'src/engine/core-modules/r26-prod/batch9/entities/r26-batch9.entities';
import { R26F45HierarchicalForecastingController } from 'src/engine/core-modules/r26-prod/batch9/f45-hierarchical-forecasting/f45-hierarchical-forecasting.controller';
import {
  F45_ALIAS_ROUTE,
  F45_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch9/f45-hierarchical-forecasting/f45-hierarchical-forecasting.schema';
import {
  R26F45HierarchicalForecastingService,
  computeHierarchicalForecastRollup,
} from 'src/engine/core-modules/r26-prod/batch9/f45-hierarchical-forecasting/f45-hierarchical-forecasting.service';
import { TypeOrmR26Batch9StateRepository } from 'src/engine/core-modules/r26-prod/batch9/repositories/r26-batch9-state.repository';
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

const TEST_SIGNING_SECRET = 'r26-batch9-f45-signing-secret-0123456789abcdef';
const TEST_ENCRYPTION_KEY = 'r26-batch9-f45-encryption-key-0123456789abcdef';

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
  return { headers: { authorization: `Bearer ${token}` } };
}

describe('R26-F45 Hierarchical Rollup Forecasting (Commit/Best-Case/Upside)', () => {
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
    const f41 =
      createMockTypeOrmRepo<R26F41PolymorphicObjectRollupStateEntity>();
    const f42 = createMockTypeOrmRepo<R26F42FormulaDagFieldStateEntity>();
    const f43 =
      createMockTypeOrmRepo<R26F43BitemporalRecordHistoryStateEntity>();
    const f44 =
      createMockTypeOrmRepo<R26F44SandboxSchemaPromotionStateEntity>();
    const f45 = createMockTypeOrmRepo<R26F45HierarchicalForecastStateEntity>();
    const ledger = createMockTypeOrmRepo<R26Batch9UsageLedgerEntity>();
    const ckpt = createMockTypeOrmRepo<R26Batch9CheckpointEntity>();

    const repository = new TypeOrmR26Batch9StateRepository(
      f41.repo,
      f42.repo,
      f43.repo,
      f44.repo,
      f45.repo,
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
    const service = new R26F45HierarchicalForecastingService(
      repository,
      envService,
    );
    const controller = new R26F45HierarchicalForecastingController(
      authGuard,
      service,
    );
    return { controller, ledger, ckpt };
  }

  it('registers primary and alias controller paths', () => {
    const pathMeta = Reflect.getMetadata(
      'path',
      R26F45HierarchicalForecastingController,
    ) as string[];
    expect(pathMeta).toEqual([F45_PRIMARY_ROUTE, F45_ALIAS_ROUTE]);
  });

  it('computes bias-adjusted rollup and rejects self-cycles', () => {
    const manifest = computeHierarchicalForecastRollup({
      tenantId: 'tenant-1',
      fiscalQuarter: 'FY27-Q1',
      currency: 'USD',
      quotaTargetUsd: 1_000_000,
      nodes: [
        {
          nodeId: 'rep-1',
          parentNodeId: 'mgr-1',
          ownerRole: 'REP',
          commitUsd: 400_000,
          bestCaseUsd: 550_000,
          upsideUsd: 700_000,
          repAccuracyScore: 0.95,
        },
        {
          nodeId: 'rep-2',
          parentNodeId: 'mgr-1',
          ownerRole: 'REP',
          commitUsd: 600_000,
          bestCaseUsd: 750_000,
          upsideUsd: 900_000,
          repAccuracyScore: 1.05,
        },
      ],
      applyBiasAdjustment: true,
      actualClosedUsd: 1_000_000,
      maxVariancePct: 5,
      signingSecret: TEST_SIGNING_SECRET,
    });
    expect(manifest.totalCommitUsd).toBe(1_000_000);
    expect(manifest.biasAdjustedCommitUsd).toBe(1_010_000);
    expect(manifest.variancePct).toBe(1);
    expect(manifest.varianceSlaMet).toBe(true);

    expect(() =>
      computeHierarchicalForecastRollup({
        tenantId: 'tenant-1',
        fiscalQuarter: 'FY27-Q1',
        currency: 'USD',
        quotaTargetUsd: 500_000,
        nodes: [
          {
            nodeId: 'loop-1',
            parentNodeId: 'loop-1',
            ownerRole: 'MANAGER',
            commitUsd: 100_000,
            bestCaseUsd: 120_000,
            upsideUsd: 150_000,
            repAccuracyScore: 1,
          },
        ],
        applyBiasAdjustment: true,
        maxVariancePct: 5,
        signingSecret: TEST_SIGNING_SECRET,
      }),
    ).toThrow(BadRequestException);
  });

  it('supports CRUD, idempotency replay, optimistic lock 409, SSE stream, and cascading delete', async () => {
    const { controller, ledger, ckpt } = setup();
    const req = buildReq('tenant-f45-1', 'user-1', ['operator', 'member']);

    const payload = {
      fiscalQuarter: 'FY27-Q2',
      currency: 'USD',
      quotaTargetUsd: 2_000_000,
      nodes: [
        {
          nodeId: 'team-na',
          parentNodeId: null,
          ownerRole: 'VP',
          commitUsd: 1_500_000,
          bestCaseUsd: 1_900_000,
          upsideUsd: 2_300_000,
          repAccuracyScore: 1.0,
        },
        {
          nodeId: 'team-emea',
          parentNodeId: null,
          ownerRole: 'VP',
          commitUsd: 500_000,
          bestCaseUsd: 650_000,
          upsideUsd: 800_000,
          repAccuracyScore: 0.98,
        },
      ],
      actualClosedUsd: 2_000_000,
    };

    const created = await controller.create(req, 'idem-f45-0001', payload);
    expect(created.replayed).toBe(false);
    expect(created.manifest?.varianceSlaMet).toBe(true);
    expect(created.event.specversion).toBe('1.0');

    const replayed = await controller.create(req, 'idem-f45-0001', payload);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record?.id).toBe(created.record?.id);

    const id = created.record!.id;
    const updated = await controller.update(req, id, {
      expectedVersion: 1,
      actualClosedUsd: 1_980_000,
    });
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(req, id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    const stream = await controller.stream(req, id);
    expect(stream).toContain('event: r26.f45.checkpoint');
    expect(stream).toContain('FORECAST_OVERRIDE_APPLIED');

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

  it('enforces auth, RBAC, tenant isolation, and degraded fallback', async () => {
    const { controller } = setup();
    const tenantAReq = buildReq('tenant-a', 'user-a', ['operator', 'member']);
    const tenantBReq = buildReq('tenant-b', 'user-b', ['viewer']);

    await expect(
      controller.create({ headers: {} }, 'idem-unauth', {}),
    ).rejects.toThrow(UnauthorizedException);

    const created = await controller.create(tenantAReq, 'idem-iso-f45', {
      fiscalQuarter: 'FY27-Q3',
      quotaTargetUsd: 500_000,
      nodes: [
        {
          nodeId: 'rep-a',
          ownerRole: 'REP',
          commitUsd: 480_000,
          bestCaseUsd: 520_000,
          upsideUsd: 600_000,
        },
      ],
    });

    await expect(
      controller.getOne(tenantBReq, created.record!.id),
    ).rejects.toThrow(NotFoundException);

    await expect(
      controller.remove(tenantBReq, created.record!.id),
    ).rejects.toThrow(ForbiddenException);

    await controller.setDegradedMode(tenantAReq, { degraded: true });
    const degradedRes = await controller.create(tenantAReq, 'idem-deg-f45', {
      fiscalQuarter: 'FY27-Q4',
      quotaTargetUsd: 500_000,
      nodes: [
        {
          nodeId: 'rep-a',
          ownerRole: 'REP',
          commitUsd: 480_000,
          bestCaseUsd: 520_000,
          upsideUsd: 600_000,
        },
      ],
    });
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
