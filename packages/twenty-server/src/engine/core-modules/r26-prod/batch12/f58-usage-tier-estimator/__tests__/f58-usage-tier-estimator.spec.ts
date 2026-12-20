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
  type R26Batch12CheckpointEntity,
  type R26Batch12UsageLedgerEntity,
  type R26F56DealDeskApprovalStateEntity,
  type R26F59NativeSalesSequencesStateEntity,
  type R26F57QuoteEsignInvoiceStateEntity,
  type R26F58UsageTierEstimatorStateEntity,
  type R26F60SpeedToLeadRouterStateEntity,
} from 'src/engine/core-modules/r26-prod/batch12/entities/r26-batch12.entities';
import { R26F58UsageTierEstimatorController } from 'src/engine/core-modules/r26-prod/batch12/f58-usage-tier-estimator/f58-usage-tier-estimator.controller';
import { F58_EVENT_TYPE } from 'src/engine/core-modules/r26-prod/batch12/f58-usage-tier-estimator/f58-usage-tier-estimator.schema';
import {
  R26F58UsageTierEstimatorService,
  computeHybridConsumptionEstimate,
} from 'src/engine/core-modules/r26-prod/batch12/f58-usage-tier-estimator/f58-usage-tier-estimator.service';
import { TypeOrmR26Batch12StateRepository } from 'src/engine/core-modules/r26-prod/batch12/repositories/r26-batch12-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SIGNING_SECRET = 'r26-batch12-f58-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch12-f58-encryption-key-0123456789abcde';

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

describe('R26-F58 Usage-Based & Consumption-Tier Deal Estimator', () => {
  const origSigning = process.env.R26_SIGNING_SECRET;
  const origEncryption = process.env.R26_ENCRYPTION_KEY;
  let controller: R26F58UsageTierEstimatorController;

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
    const repository = new TypeOrmR26Batch12StateRepository(
      createMockTypeOrmRepo<R26F56DealDeskApprovalStateEntity>(),
      createMockTypeOrmRepo<R26F57QuoteEsignInvoiceStateEntity>(),
      createMockTypeOrmRepo<R26F58UsageTierEstimatorStateEntity>(),
      createMockTypeOrmRepo<R26F59NativeSalesSequencesStateEntity>(),
      createMockTypeOrmRepo<R26F60SpeedToLeadRouterStateEntity>(),
      createMockTypeOrmRepo<R26Batch12UsageLedgerEntity>(),
      createMockTypeOrmRepo<R26Batch12CheckpointEntity>(),
    );
    const service = new R26F58UsageTierEstimatorService(repository, envService);
    controller = new R26F58UsageTierEstimatorController(authGuard, service);
  });

  const validPayload = {
    dealId: 'deal-meridian-2027',
    r07MeterId: 'meter-api-calls-01',
    currency: 'USD',
    seatCount: 25,
    seatUnitAnnualCents: 120000,
    committedMonthlyUnits: 1000,
    projectedMonthlyUnits: 1400,
    tiers: [
      { upToUnits: 500, unitPriceCents: 10 },
      { upToUnits: 1000, unitPriceCents: 8 },
      { upToUnits: null, unitPriceCents: 5 },
    ],
    overageMultiplier: 1.25,
  };

  it('computes graduated tier pricing, enforces idempotency replay, optimistic locking, and SSE checkpoints', async () => {
    const reqA = buildReq('tenant-a', 'user-a', ['operator']);
    const created = await controller.create(reqA, 'idem-f58-1', validPayload);
    expect(created.featureCode).toBe('R26-F58');
    expect(created.replayed).toBe(false);
    expect(created.event.type).toBe(F58_EVENT_TYPE);
    expect('estimate' in created && created.estimate?.seatAnnualCents).toBe(
      3000000,
    );
    expect(
      'estimate' in created && created.estimate?.committedMonthlyUsageCents,
    ).toBe(9000);
    expect(
      'estimate' in created && created.estimate?.committedUsageAnnualCents,
    ).toBe(108000);
    expect('estimate' in created && created.estimate?.overageMonthlyUnits).toBe(
      400,
    );
    expect(
      'estimate' in created && created.estimate?.projectedOverageAnnualCents,
    ).toBe(30000);
    expect(
      'estimate' in created && created.estimate?.totalCommittedAcvCents,
    ).toBe(3108000);
    expect(
      'estimate' in created && created.estimate?.totalProjectedAcvCents,
    ).toBe(3138000);
    expect(
      'estimate' in created && created.estimate?.r07MeterSyncRequired,
    ).toBe(true);

    const replayed = await controller.create(reqA, 'idem-f58-1', validPayload);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record?.id).toBe(created.record?.id);

    const updated = await controller.update(reqA, created.record!.id, {
      expectedVersion: 1,
      projectedMonthlyUnits: 800,
      status: 'COMPLETED',
    });
    expect(updated.record.version).toBe(2);
    expect(updated.estimate.overageMonthlyUnits).toBe(0);
    expect(updated.estimate.projectedOverageAnnualCents).toBe(0);
    expect(updated.estimate.r07MeterSyncRequired).toBe(false);

    await expect(
      controller.update(reqA, created.record!.id, {
        expectedVersion: 1,
        status: 'ACTIVE',
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(reqA, created.record!.id);
    expect(sse).toContain('event: r26.f58.checkpoint');
    expect(sse).toContain('ESTIMATE_UPDATED');
  });

  it('rejects unsorted or overlapping tier upper bounds', () => {
    expect(() =>
      computeHybridConsumptionEstimate({
        tenantId: 'tenant-a',
        dealId: 'deal-bad-tiers',
        r07MeterId: 'meter-01',
        currency: 'USD',
        seatCount: 10,
        seatUnitAnnualCents: 10000,
        committedMonthlyUnits: 500,
        projectedMonthlyUnits: 600,
        tiers: [
          { upToUnits: 500, unitPriceCents: 10 },
          { upToUnits: 400, unitPriceCents: 8 },
        ],
        overageMultiplier: 1.25,
        signingSecret: TEST_SIGNING_SECRET,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      computeHybridConsumptionEstimate({
        tenantId: 'tenant-a',
        dealId: 'deal-bad-null',
        r07MeterId: 'meter-01',
        currency: 'USD',
        seatCount: 10,
        seatUnitAnnualCents: 10000,
        committedMonthlyUnits: 500,
        projectedMonthlyUnits: 600,
        tiers: [
          { upToUnits: null, unitPriceCents: 10 },
          { upToUnits: 1000, unitPriceCents: 8 },
        ],
        overageMultiplier: 1.25,
        signingSecret: TEST_SIGNING_SECRET,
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
      controller.create(reqViewerB, 'idem-viewer', validPayload),
    ).rejects.toThrow(ForbiddenException);

    const created = await controller.create(reqA, 'idem-iso', validPayload);
    await expect(controller.getOne(reqB, created.record!.id)).rejects.toThrow(
      NotFoundException,
    );

    const usageBefore = await controller.usage(reqA);
    expect(usageBefore.totalUnits).toBe(3);

    const del = await controller.remove(reqA, created.record!.id);
    expect(del.deleted).toBe(true);

    const usageAfter = await controller.usage(reqA);
    expect(usageAfter.totalUnits).toBe(3);

    await controller.setDegradedMode(reqA, { degraded: true });
    const degradedRes = await controller.create(reqA, 'idem-deg', validPayload);
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
