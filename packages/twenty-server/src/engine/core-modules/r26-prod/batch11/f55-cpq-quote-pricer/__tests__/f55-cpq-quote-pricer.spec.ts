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
  type R26Batch11CheckpointEntity,
  type R26Batch11UsageLedgerEntity,
  type R26F51BuyerCommitteeGraphStateEntity,
  type R26F52MutualActionPlanStateEntity,
  type R26F53CompetitiveWinLossStateEntity,
  type R26F54RelationshipDecayScorerStateEntity,
  type R26F55CpqQuotePricerStateEntity,
} from 'src/engine/core-modules/r26-prod/batch11/entities/r26-batch11.entities';
import { R26F55CpqQuotePricerController } from 'src/engine/core-modules/r26-prod/batch11/f55-cpq-quote-pricer/f55-cpq-quote-pricer.controller';
import { F55_EVENT_TYPE } from 'src/engine/core-modules/r26-prod/batch11/f55-cpq-quote-pricer/f55-cpq-quote-pricer.schema';
import {
  R26F55CpqQuotePricerService,
  priceLineItemDeterministic,
} from 'src/engine/core-modules/r26-prod/batch11/f55-cpq-quote-pricer/f55-cpq-quote-pricer.service';
import { TypeOrmR26Batch11StateRepository } from 'src/engine/core-modules/r26-prod/batch11/repositories/r26-batch11-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SIGNING_SECRET = 'r26-batch11-f55-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch11-f55-encryption-key-0123456789abcde';

function createMockTypeOrmRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  const repo = {
    create: jest.fn((data: Partial<T>) => ({
      id: data.id ?? randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entity: T) => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = entity;
      } else {
        rows.push(entity);
      }
      return entity;
    }),
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      return (
        rows.find((row) =>
          Object.entries(opts.where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(
      async (opts?: { where?: Record<string, unknown>; take?: number }) => {
        const matched = rows.filter((row) =>
          Object.entries(opts?.where ?? {}).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        );
        return opts?.take ? matched.slice(0, opts.take) : matched;
      },
    ),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        partial: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (const row of rows) {
          const matches = Object.entries(criteria).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          );
          if (matches) {
            Object.assign(row, partial, { updatedAt: new Date() });
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i] as Record<string, unknown>;
        const matches = Object.entries(criteria).every(
          ([k, v]) => row[k] === v,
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

function buildReq(
  tenantId: string,
  userId: string,
  roles: R26Role[],
): R26AuthRequestLike {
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

describe('R26-F55 Native CPQ Quote Builder & Product-Catalog Pricer', () => {
  const origSigning = process.env.R26_SIGNING_SECRET;
  const origEncryption = process.env.R26_ENCRYPTION_KEY;
  let controller: R26F55CpqQuotePricerController;

  beforeAll(() => {
    process.env.R26_SIGNING_SECRET = TEST_SIGNING_SECRET;
    process.env.R26_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
  });

  afterAll(() => {
    process.env.R26_SIGNING_SECRET = origSigning;
    process.env.R26_ENCRYPTION_KEY = origEncryption;
  });

  beforeEach(() => {
    const envService = new R26ProdEnvService();
    const authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: async () => null },
      {
        findActiveMembership: async (userId: string, workspaceId: string) => ({
          userId,
          workspaceId,
          active: true,
          roles:
            userId === 'viewer-b'
              ? (['viewer'] as R26Role[])
              : (['viewer', 'member', 'operator', 'admin'] as R26Role[]),
        }),
      },
    );
    const repository = new TypeOrmR26Batch11StateRepository(
      createMockTypeOrmRepo<R26F51BuyerCommitteeGraphStateEntity>(),
      createMockTypeOrmRepo<R26F52MutualActionPlanStateEntity>(),
      createMockTypeOrmRepo<R26F53CompetitiveWinLossStateEntity>(),
      createMockTypeOrmRepo<R26F54RelationshipDecayScorerStateEntity>(),
      createMockTypeOrmRepo<R26F55CpqQuotePricerStateEntity>(),
      createMockTypeOrmRepo<R26Batch11UsageLedgerEntity>(),
      createMockTypeOrmRepo<R26Batch11CheckpointEntity>(),
    );
    const service = new R26F55CpqQuotePricerService(repository, envService);
    controller = new R26F55CpqQuotePricerController(authGuard, service);
  });

  const validQuote = {
    opportunityId: 'opp-cpq-01',
    pricebookVersion: 'pb-2027-ent-v2',
    currency: 'USD',
    quoteDurationSec: 38,
    lineItems: [
      {
        sku: 'R26-ENT-SEAT',
        productName: 'Meridian CRM Enterprise Seat',
        pricingModel: 'GRADUATED',
        quantity: 120,
        termMonths: 24,
        discountPct: 10,
        tiers: [
          { upToUnits: 50, unitPriceCents: 5000 },
          { upToUnits: 100, unitPriceCents: 4500 },
          { upToUnits: null, unitPriceCents: 4000 },
        ],
      },
      {
        sku: 'R26-AI-PACK',
        productName: 'AI RevOps Copilot Pack',
        pricingModel: 'FLAT',
        quantity: 1,
        termMonths: 24,
        discountPct: 0,
        tiers: [{ upToUnits: null, unitPriceCents: 100000 }],
      },
    ],
  };

  it('computes deterministic graduated & flat tier pricing in cents, replays idempotently, and flags >20% deal-desk discount', async () => {
    const reqA = buildReq('tenant-a', 'user-a', ['operator']);
    const created = await controller.create(reqA, 'idem-f55-1', validQuote);
    expect(created.featureCode).toBe('R26-F55');
    expect(created.replayed).toBe(false);
    expect(created.event.type).toBe(F55_EVENT_TYPE);
    // Graduated: 50*5000 + 50*4500 + 20*4000 = 250000 + 225000 + 80000 = 555000/mo; 10% off = 499500/mo
    // Flat: 100000/mo; total net monthly = 599500; 24 months = 14388000 cents
    expect('manifest' in created && created.manifest?.netTcvCents).toBe(
      14_388_000,
    );
    expect(
      'manifest' in created && created.manifest?.requiresDealDeskApproval,
    ).toBe(false);

    const replayed = await controller.create(reqA, 'idem-f55-1', validQuote);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record?.id).toBe(created.record?.id);

    const updated = await controller.update(reqA, created.record!.id, {
      expectedVersion: 1,
      lineItems: [
        {
          sku: 'R26-ENT-SEAT',
          productName: 'Meridian CRM Enterprise Seat',
          pricingModel: 'VOLUME',
          quantity: 120,
          termMonths: 12,
          discountPct: 25,
          tiers: [
            { upToUnits: 50, unitPriceCents: 5000 },
            { upToUnits: null, unitPriceCents: 4000 },
          ],
        },
      ],
    });
    expect(updated.record.version).toBe(2);
    expect(updated.manifest.requiresDealDeskApproval).toBe(true);

    await expect(
      controller.update(reqA, created.record!.id, {
        expectedVersion: 1,
        status: 'ACTIVE',
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(reqA, created.record!.id);
    expect(sse).toContain('event: r26.f55.checkpoint');
    expect(sse).toContain('CPQ_QUOTE_REPRICED');
  });

  it('rejects non-monotonic price tier bounds', () => {
    expect(() =>
      priceLineItemDeterministic({
        sku: 'BAD-TIER',
        productName: 'Broken Tier',
        pricingModel: 'GRADUATED',
        quantity: 20,
        termMonths: 12,
        discountPct: 0,
        tiers: [
          { upToUnits: 50, unitPriceCents: 5000 },
          { upToUnits: 25, unitPriceCents: 4000 },
        ],
      }),
    ).toThrow(BadRequestException);
  });

  it('enforces auth, RBAC, tenant isolation, immutable usage ledger on DELETE, and degraded mode', async () => {
    const reqA = buildReq('tenant-a', 'user-a', ['operator']);
    const reqB = buildReq('tenant-b', 'user-b', ['operator']);
    const reqViewerB = buildReq('tenant-b', 'viewer-b', ['viewer']);

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(reqViewerB, 'idem-viewer', validQuote),
    ).rejects.toThrow(ForbiddenException);

    const created = await controller.create(reqA, 'idem-iso', validQuote);
    await expect(controller.getOne(reqB, created.record!.id)).rejects.toThrow(
      NotFoundException,
    );

    const usageBefore = await controller.usage(reqA);
    expect(usageBefore.totalUnits).toBe(2);

    const del = await controller.remove(reqA, created.record!.id);
    expect(del.deleted).toBe(true);

    const usageAfter = await controller.usage(reqA);
    expect(usageAfter.totalUnits).toBe(2);

    await controller.setDegradedMode(reqA, { degraded: true });
    const degradedRes = await controller.create(reqA, 'idem-deg', validQuote);
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
