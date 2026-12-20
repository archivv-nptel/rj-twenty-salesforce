import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import {
  type R26Batch11CheckpointEntity,
  type R26Batch11UsageLedgerEntity,
  type R26F51BuyerCommitteeGraphStateEntity,
  type R26F52MutualActionPlanStateEntity,
  type R26F53CompetitiveWinLossStateEntity,
  type R26F54RelationshipDecayScorerStateEntity,
  type R26F55CpqQuotePricerStateEntity,
} from 'src/engine/core-modules/r26-prod/batch11/entities/r26-batch11.entities';
import { R26F54RelationshipDecayScorerController } from 'src/engine/core-modules/r26-prod/batch11/f54-relationship-decay-scorer/f54-relationship-decay-scorer.controller';
import {
  DEFAULT_PERSONAL_DOMAIN_BLOCKLIST,
  F54_ALIAS_ROUTE,
  F54_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch11/f54-relationship-decay-scorer/f54-relationship-decay-scorer.schema';
import {
  R26F54RelationshipDecayScorerService,
  buildRelationshipDecayManifest,
} from 'src/engine/core-modules/r26-prod/batch11/f54-relationship-decay-scorer/f54-relationship-decay-scorer.service';
import { TypeOrmR26Batch11StateRepository } from 'src/engine/core-modules/r26-prod/batch11/repositories/r26-batch11-state.repository';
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

const TEST_SIGNING_SECRET = 'r26-batch11-f54-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch11-f54-encryption-key-0123456789abcde';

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

describe('R26-F54 Relationship-Strength & Email/Calendar Decay Scorer', () => {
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
    const f51 = createMockTypeOrmRepo<R26F51BuyerCommitteeGraphStateEntity>();
    const f52 = createMockTypeOrmRepo<R26F52MutualActionPlanStateEntity>();
    const f53 = createMockTypeOrmRepo<R26F53CompetitiveWinLossStateEntity>();
    const f54 =
      createMockTypeOrmRepo<R26F54RelationshipDecayScorerStateEntity>();
    const f55 = createMockTypeOrmRepo<R26F55CpqQuotePricerStateEntity>();
    const ledger = createMockTypeOrmRepo<R26Batch11UsageLedgerEntity>();
    const ckpt = createMockTypeOrmRepo<R26Batch11CheckpointEntity>();

    const repository = new TypeOrmR26Batch11StateRepository(
      f51.repo,
      f52.repo,
      f53.repo,
      f54.repo,
      f55.repo,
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
    const service = new R26F54RelationshipDecayScorerService(
      repository,
      envService,
    );
    const controller = new R26F54RelationshipDecayScorerController(
      authGuard,
      service,
    );
    return { controller, ledger, ckpt };
  }

  it('registers primary and alias controller paths', () => {
    const pathMeta = Reflect.getMetadata(
      'path',
      R26F54RelationshipDecayScorerController,
    ) as string[];
    expect(pathMeta).toEqual([F54_PRIMARY_ROUTE, F54_ALIAS_ROUTE]);
  });

  it('filters personal email domains and computes deterministic exponential decay manifest', () => {
    const manifest = buildRelationshipDecayManifest({
      tenantId: 'tenant-f54',
      accountId: 'acc-acme-01',
      halfLifeDays: 14,
      personalDomainBlocklist: [...DEFAULT_PERSONAL_DOMAIN_BLOCKLIST],
      interactions: [
        {
          interactionId: 'int-cal-1',
          channel: 'CALENDAR',
          counterpartyEmail: 'vp@acme.com',
          daysAgo: 0,
          replyIntentScore: 1,
        },
        {
          interactionId: 'int-call-1',
          channel: 'CALL',
          counterpartyEmail: 'director@acme.com',
          daysAgo: 0,
          replyIntentScore: 1,
        },
        {
          interactionId: 'int-personal-1',
          channel: 'EMAIL',
          counterpartyEmail: 'personal@gmail.com',
          daysAgo: 0,
          replyIntentScore: 1,
        },
      ],
      refreshLagMinutes: 2.5,
      signingSecret: TEST_SIGNING_SECRET,
    });

    expect(manifest.totalInteractions).toBe(3);
    expect(manifest.retainedInteractions).toBe(2);
    expect(manifest.blockedPersonalCount).toBe(1);
    expect(manifest.relationshipScore).toBe(82.5);
    expect(manifest.healthTier).toBe('STRONG');
    expect(manifest.meetsRefreshSla).toBe(true);
    expect(manifest.decayDigestSha256).toHaveLength(64);
    expect(manifest.attestationHmac).toHaveLength(64);

    const atRisk = buildRelationshipDecayManifest({
      tenantId: 'tenant-f54',
      accountId: 'acc-stale-02',
      halfLifeDays: 14,
      personalDomainBlocklist: [...DEFAULT_PERSONAL_DOMAIN_BLOCKLIST],
      interactions: [
        {
          interactionId: 'int-blocked-only',
          channel: 'EMAIL',
          counterpartyEmail: 'someone@yahoo.com',
          daysAgo: 1,
          replyIntentScore: 0.9,
        },
      ],
      refreshLagMinutes: 7,
      signingSecret: TEST_SIGNING_SECRET,
    });
    expect(atRisk.retainedInteractions).toBe(0);
    expect(atRisk.blockedPersonalCount).toBe(1);
    expect(atRisk.relationshipScore).toBe(0);
    expect(atRisk.healthTier).toBe('AT_RISK');
    expect(atRisk.meetsRefreshSla).toBe(false);
  });

  it('supports CRUD, idempotency replay, optimistic lock 409, SSE stream, and cascading delete', async () => {
    const { controller, ledger, ckpt } = setup();
    const req = buildReq('tenant-f54-1', 'user-1', ['operator', 'member']);

    const payload = {
      accountId: 'acc-global-99',
      halfLifeDays: 14,
      interactions: [
        {
          interactionId: 'int-1',
          channel: 'CALENDAR',
          counterpartyEmail: 'cfo@globex.com',
          daysAgo: 1,
          replyIntentScore: 0.9,
        },
        {
          interactionId: 'int-2',
          channel: 'EMAIL',
          counterpartyEmail: 'exec@outlook.com',
          daysAgo: 0,
          replyIntentScore: 1,
        },
        {
          interactionId: 'int-3',
          channel: 'CALL',
          counterpartyEmail: 'vp@globex.com',
          daysAgo: 2,
          replyIntentScore: 0.8,
        },
      ],
      refreshLagMinutes: 1.5,
    };

    const created = await controller.create(req, 'idem-f54-0001', payload);
    expect(created.replayed).toBe(false);
    expect(created.manifest?.blockedPersonalCount).toBe(1);
    expect(created.manifest?.meetsRefreshSla).toBe(true);
    expect(created.event.specversion).toBe('1.0');

    const replayed = await controller.create(req, 'idem-f54-0001', payload);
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
    expect(stream).toContain('event: r26.f54.checkpoint');
    expect(stream).toContain('DECAY_SCORE_UPDATED');

    const usageBefore = await controller.usage(req);
    expect(usageBefore.totalUnits).toBe(4);

    const removed = await controller.remove(req, id);
    expect(removed.deleted).toBe(true);
    expect(removed.checkpointsRemoved).toBe(2);
    expect(ckpt.rows).toHaveLength(0);

    const usageAfter = await controller.usage(req);
    expect(usageAfter.totalUnits).toBe(4);
    expect(ledger.rows).toHaveLength(3);
  });

  it('enforces auth, RBAC, tenant isolation, and degraded fallback', async () => {
    const { controller } = setup();
    const tenantAReq = buildReq('tenant-a', 'user-a', ['operator', 'member']);
    const tenantBReq = buildReq('tenant-b', 'user-b', ['viewer']);

    await expect(
      controller.create({ headers: {} }, 'idem-unauth', {}),
    ).rejects.toThrow(UnauthorizedException);

    const created = await controller.create(tenantAReq, 'idem-iso-f54', {
      accountId: 'acc-iso-1',
      interactions: [
        {
          interactionId: 'int-iso-1',
          channel: 'EMAIL',
          counterpartyEmail: 'buyer@initech.com',
          daysAgo: 3,
          replyIntentScore: 0.7,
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
    const degradedRes = await controller.create(tenantAReq, 'idem-deg-f54', {
      accountId: 'acc-deg-1',
      interactions: [
        {
          interactionId: 'int-deg-1',
          channel: 'EMAIL',
          counterpartyEmail: 'buyer@initech.com',
          daysAgo: 3,
          replyIntentScore: 0.7,
        },
      ],
    });
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
