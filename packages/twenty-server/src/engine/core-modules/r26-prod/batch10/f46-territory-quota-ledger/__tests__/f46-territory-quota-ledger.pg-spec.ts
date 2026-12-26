import {
  featureRepository,
  featureStoreArgs,
  featureGuard,
  registerFeatureFixture,
} from 'src/engine/core-modules/r26-prod/testing/r26-feature-fixture';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';
registerFeatureFixture();

import {
  type R26Batch10CheckpointEntity,
  type R26Batch10UsageLedgerEntity,
} from 'src/engine/core-modules/r26-prod/batch10/entities/r26-batch10.entities';
import { R26F46TerritoryQuotaLedgerController } from 'src/engine/core-modules/r26-prod/batch10/f46-territory-quota-ledger/f46-territory-quota-ledger.controller';
import {
  F46_ALIAS_ROUTE,
  F46_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch10/f46-territory-quota-ledger/f46-territory-quota-ledger.schema';
import {
  R26F46TerritoryQuotaLedgerService,
  validateTerritoryPriorityDag,
} from 'src/engine/core-modules/r26-prod/batch10/f46-territory-quota-ledger/f46-territory-quota-ledger.service';
import { TypeOrmR26Batch10StateRepository } from 'src/engine/core-modules/r26-prod/batch10/repositories/r26-batch10-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockTypeOrmRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  const repo = {
    create: jest.fn((partial: Partial<T>) => ({ ...partial }) as unknown as T),
    save: jest.fn(async (entity: T) => {
      const now = new Date();
      const saved = {
        ...entity,
        id: entity.id ?? randomUUID(),
        createdAt: now,
        updatedAt: now,
      } as unknown as T;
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

const TEST_SIGNING_SECRET = 'r26-batch10-f46-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch10-f46-encryption-key-0123456789abcde';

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

describe('R26-F46 Dynamic Territory Assignment & Quota Attainment Ledger', () => {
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
    const ledger = createMockTypeOrmRepo<R26Batch10UsageLedgerEntity>();
    const ckpt = createMockTypeOrmRepo<R26Batch10CheckpointEntity>();

    const repository = new TypeOrmR26Batch10StateRepository(
      ...featureStoreArgs(),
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
    const service = new R26F46TerritoryQuotaLedgerService(
      featureGuard(),
      repository,
      envService,
    );
    const controller = new R26F46TerritoryQuotaLedgerController(
      authGuard,
      service,
    );
    return { controller, ledger, ckpt };
  }

  it('registers primary and alias controller paths', () => {
    const pathMeta = Reflect.getMetadata(
      'path',
      R26F46TerritoryQuotaLedgerController,
    ) as string[];
    expect(pathMeta).toEqual([F46_PRIMARY_ROUTE, F46_ALIAS_ROUTE]);
  });

  it('validates priority DAG and rejects cyclic territory rules', () => {
    const rules = [
      {
        ruleId: 'r1',
        territoryCode: 'NA-WEST-ENT',
        geoMatch: 'US-WEST',
        segment: 'ENTERPRISE' as const,
        ownerRepId: 'rep-1',
        quotaUsd: 500_000,
        attainedUsd: 400_000,
      },
      {
        ruleId: 'r2',
        territoryCode: 'NA-ALL',
        geoMatch: 'US-WEST',
        segment: 'ENTERPRISE' as const,
        ownerRepId: 'rep-2',
        quotaUsd: 500_000,
        attainedUsd: 350_000,
      },
    ];
    expect(
      validateTerritoryPriorityDag(rules, [
        { higherPriorityRuleId: 'r1', lowerPriorityRuleId: 'r2' },
      ]),
    ).toEqual(['r1', 'r2']);

    expect(() =>
      validateTerritoryPriorityDag(rules, [
        { higherPriorityRuleId: 'r1', lowerPriorityRuleId: 'r2' },
        { higherPriorityRuleId: 'r2', lowerPriorityRuleId: 'r1' },
      ]),
    ).toThrow(BadRequestException);
  });

  it('supports CRUD, idempotency replay, optimistic lock 409, SSE stream, and cascading delete', async () => {
    const { controller } = setup();
    const req = buildReq('tenant-f46-1', 'user-1', ['operator', 'member']);

    const payload = {
      fiscalQuarter: 'FY27-Q2',
      rules: [
        {
          ruleId: 'west-ent',
          territoryCode: 'US-WEST-ENT',
          geoMatch: 'US-WEST',
          segment: 'ENTERPRISE',
          ownerRepId: 'ae-alice',
          quotaUsd: 600_000,
          attainedUsd: 480_000,
        },
        {
          ruleId: 'east-ent',
          territoryCode: 'US-EAST-ENT',
          geoMatch: 'US-EAST',
          segment: 'ENTERPRISE',
          ownerRepId: 'ae-bob',
          quotaUsd: 400_000,
          attainedUsd: 320_000,
        },
      ],
      precedenceEdges: [
        { higherPriorityRuleId: 'west-ent', lowerPriorityRuleId: 'east-ent' },
      ],
      sampleLeadGeo: 'US-WEST',
      sampleLeadSegment: 'ENTERPRISE',
    };

    const created = await controller.create(req, 'idem-f46-0001', payload);
    expect(created.replayed).toBe(false);
    expect(created.manifest?.matchedOwnerRepId).toBe('ae-alice');
    expect(created.manifest?.attainmentPct).toBe(80);
    expect(created.event.specversion).toBe('1.0');

    const replayed = await controller.create(req, 'idem-f46-0001', payload);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record?.id).toBe(created.record?.id);

    const id = created.record!.id;
    const updated = await controller.update(req, id, {
      expectedVersion: 1,
      status: 'COMPLETED',
    });
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(req, id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    const stream = await controller.stream(req, id);
    expect(stream).toContain('event: r26.f46.checkpoint');
    expect(stream).toContain('TERRITORY_LEDGER_UPDATED');

    const usageBefore = await controller.usage(req);
    expect(usageBefore.totalUnits).toBe(3);

    const removed = await controller.remove(req, id);
    expect(removed.deleted).toBe(true);
    expect(removed.checkpointsRemoved).toBe(2);
    expect(await featureRepository(46, 'checkpoints').find()).toHaveLength(0);

    const usageAfter = await controller.usage(req);
    expect(usageAfter.totalUnits).toBe(3);
    expect(await featureRepository(46, 'usage_ledger').find()).toHaveLength(3);
  });

  it('persists the posting, actor and reversal with the same optimistic write', async () => {
    const { controller } = setup();
    const request = buildReq('tenant-f46-credits', 'operator-id', [
      'operator',
      'member',
    ]);
    const created = await controller.create(request, 'ledger-credits', {
      fiscalQuarter: 'FY28-Q1',
      rules: [
        {
          ruleId: 'aa',
          territoryCode: 'west',
          ownerRepId: 'first',
          geoMatch: 'CA',
          segment: 'SMB',
          quotaUsd: 100,
        },
      ],
    });
    const id = created.record!.id;
    const credit = await controller.update(request, id, {
      expectedVersion: 1,
      posting: {
        kind: 'CREDIT',
        entryId: 'p1',
        cents: 1255,
        sourceId: 'deal',
        leadGeo: 'CA',
        leadSegment: 'SMB',
      },
    });
    expect(credit.manifest.totalAttainedUsd).toBe(12.55);
    const reversal = await controller.update(request, id, {
      expectedVersion: 2,
      posting: { kind: 'REVERSE', entryId: 'p2', reverses: 'p1' },
    });
    expect(reversal.manifest.totalAttainedUsd).toBe(0);
    expect(reversal.record.payloadJson.history).toMatchObject([
      { actorId: 'operator-id', cents: 1255 },
      { actorId: 'operator-id', cents: -1255 },
    ]);
  });
  it('enforces auth, RBAC, tenant isolation, and degraded fallback', async () => {
    const { controller } = setup();
    const tenantAReq = buildReq('tenant-a', 'user-a', ['operator', 'member']);
    const tenantBReq = buildReq('tenant-b', 'user-b', ['viewer']);

    await expect(
      controller.create({ headers: {} }, 'idem-unauth', {}),
    ).rejects.toThrow(UnauthorizedException);

    const created = await controller.create(tenantAReq, 'idem-iso-f46', {
      fiscalQuarter: 'FY27-Q3',
      rules: [
        {
          ruleId: 'r-emea',
          territoryCode: 'EMEA-MM',
          geoMatch: 'EMEA',
          segment: 'MID_MARKET',
          ownerRepId: 'ae-claire',
          quotaUsd: 300_000,
          attainedUsd: 150_000,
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
    const degradedRes = await controller.create(tenantAReq, 'idem-deg-f46', {
      fiscalQuarter: 'FY27-Q4',
      rules: [
        {
          ruleId: 'r-emea',
          territoryCode: 'EMEA-MM',
          geoMatch: 'EMEA',
          segment: 'MID_MARKET',
          ownerRepId: 'ae-claire',
          quotaUsd: 300_000,
          attainedUsd: 150_000,
        },
      ],
    });
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
