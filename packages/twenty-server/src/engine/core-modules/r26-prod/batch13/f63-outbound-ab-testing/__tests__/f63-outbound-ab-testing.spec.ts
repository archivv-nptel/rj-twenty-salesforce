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
  type R26Batch13CheckpointEntity,
  type R26Batch13UsageLedgerEntity,
  type R26F61MultiTouchAttributionStateEntity,
  type R26F62BuyingIntentFeedStateEntity,
  type R26F63OutboundAbTestingStateEntity,
  type R26F64AccountHierarchyWhitespaceStateEntity,
  type R26F65SupportHealthSidebarStateEntity,
} from 'src/engine/core-modules/r26-prod/batch13/entities/r26-batch13.entities';
import { R26F63OutboundAbTestingController } from 'src/engine/core-modules/r26-prod/batch13/f63-outbound-ab-testing/f63-outbound-ab-testing.controller';
import { F63_EVENT_TYPE } from 'src/engine/core-modules/r26-prod/batch13/f63-outbound-ab-testing/f63-outbound-ab-testing.schema';
import {
  R26F63OutboundAbTestingService,
  computeTwoProportionZTest,
  evaluateOutboundAbTest,
} from 'src/engine/core-modules/r26-prod/batch13/f63-outbound-ab-testing/f63-outbound-ab-testing.service';
import { TypeOrmR26Batch13StateRepository } from 'src/engine/core-modules/r26-prod/batch13/repositories/r26-batch13-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SIGNING_SECRET = 'r26-batch13-f63-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch13-f63-encryption-key-0123456789abcde';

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
  envService: R26ProdEnvService,
  tenantId: string,
  userId: string,
  roles: R26Role[],
): R26AuthRequestLike {
  const cfg = envService.getValidatedConfig();
  const token = signR26Token(
    {
      sub: userId,
      workspaceId: tenantId,
      roles,
      iss: cfg.issuer,
      aud: cfg.audience,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    cfg.signingSecret,
  );
  return {
    headers: { authorization: `Bearer ${token}` },
  };
}

function createHarness() {
  process.env.R26_SIGNING_SECRET = TEST_SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
  const envService = new R26ProdEnvService();

  const memberships = new Map<
    string,
    { userId: string; workspaceId: string; roles: R26Role[]; active: boolean }
  >([
    [
      'user-op:tenant-a',
      {
        userId: 'user-op',
        workspaceId: 'tenant-a',
        roles: ['operator'],
        active: true,
      },
    ],
    [
      'user-mem:tenant-a',
      {
        userId: 'user-mem',
        workspaceId: 'tenant-a',
        roles: ['member'],
        active: true,
      },
    ],
    [
      'user-view:tenant-a',
      {
        userId: 'user-view',
        workspaceId: 'tenant-a',
        roles: ['viewer'],
        active: true,
      },
    ],
    [
      'user-op:tenant-b',
      {
        userId: 'user-op',
        workspaceId: 'tenant-b',
        roles: ['operator'],
        active: true,
      },
    ],
  ]);

  const authGuard = new R26ProdAuthGuard(envService, undefined, {
    findActiveMembership: async (userId, workspaceId) =>
      memberships.get(`${userId}:${workspaceId}`) ?? null,
  });

  const store = new TypeOrmR26Batch13StateRepository(
    createMockTypeOrmRepo<R26F61MultiTouchAttributionStateEntity>(),
    createMockTypeOrmRepo<R26F62BuyingIntentFeedStateEntity>(),
    createMockTypeOrmRepo<R26F63OutboundAbTestingStateEntity>(),
    createMockTypeOrmRepo<R26F64AccountHierarchyWhitespaceStateEntity>(),
    createMockTypeOrmRepo<R26F65SupportHealthSidebarStateEntity>(),
    createMockTypeOrmRepo<R26Batch13UsageLedgerEntity>(),
    createMockTypeOrmRepo<R26Batch13CheckpointEntity>(),
  );

  const service = new R26F63OutboundAbTestingService(store, envService);
  const controller = new R26F63OutboundAbTestingController(authGuard, service);

  return { envService, service, controller, store };
}

const VALID_EXPERIMENT_BODY = {
  experimentName: 'q4-enterprise-pricing-offer',
  metric: 'reply_rate' as const,
  significanceLevel: 0.05,
  targetAccountDomain: 'https://www.AcmeCorp.com/pricing',
  targetSeatEmails: ['vp.sales@acmecorp.com', 'revops@acmecorp.com'],
  variants: [
    {
      variantId: 'control-annual',
      label: 'Standard Annual List Price',
      channel: 'pricing_offer' as const,
      weight: 50,
      isControl: true,
      offerPriceCents: 120000,
      discountPct: 0,
      sent: 500,
      conversions: 25,
    },
    {
      variantId: 'challenger-ramp',
      label: '6-Month Ramp + 15% Discount',
      channel: 'pricing_offer' as const,
      weight: 50,
      isControl: false,
      offerPriceCents: 102000,
      discountPct: 15,
      sent: 500,
      conversions: 55,
    },
  ],
};

describe('R26-F63 Outbound Sequence & Pricing-Offer A/B Testing', () => {
  it('assigns target account domain and all seats deterministically with zero account bleed', () => {
    const first = evaluateOutboundAbTest({
      tenantId: 'tenant-a',
      ...VALID_EXPERIMENT_BODY,
      signingSecret: TEST_SIGNING_SECRET,
    });
    const second = evaluateOutboundAbTest({
      tenantId: 'tenant-a',
      ...VALID_EXPERIMENT_BODY,
      signingSecret: TEST_SIGNING_SECRET,
    });

    expect(first.normalizedDomain).toBe('acmecorp.com');
    expect(first.accountBleedDetected).toBe(false);
    expect(first.clusterHashSha256).toBe(second.clusterHashSha256);
    expect(first.assignedVariantId).toBe(second.assignedVariantId);
    expect(first.seatAssignments).toHaveLength(2);
    for (const seat of first.seatAssignments) {
      expect(seat.normalizedDomain).toBe('acmecorp.com');
      expect(seat.assignedVariantId).toBe(first.assignedVariantId);
    }
    expect(first.experimentDigestSha256).toBe(second.experimentDigestSha256);
    expect(first.attestationHmac).toBe(second.attestationHmac);
  });

  it('computes accurate two-proportion z-score, p-value, lift %, and statistical significance', () => {
    const sig = computeTwoProportionZTest({
      controlVariantId: 'ctrl',
      controlSent: 500,
      controlConversions: 25,
      challengerVariantId: 'var-b',
      challengerSent: 500,
      challengerConversions: 55,
      significanceLevel: 0.05,
    });
    expect(sig.controlRate).toBeCloseTo(0.05, 4);
    expect(sig.challengerRate).toBeCloseTo(0.11, 4);
    expect(sig.relativeLiftPct).toBeCloseTo(120, 1);
    expect(sig.zScore).toBeGreaterThan(3);
    expect(sig.pValue).toBeLessThan(0.005);
    expect(sig.statisticallySignificant).toBe(true);
    expect(sig.winnerVariantId).toBe('var-b');

    const insig = computeTwoProportionZTest({
      controlVariantId: 'ctrl',
      controlSent: 100,
      controlConversions: 10,
      challengerVariantId: 'var-b',
      challengerSent: 100,
      challengerConversions: 11,
      significanceLevel: 0.05,
    });
    expect(insig.statisticallySignificant).toBe(false);
    expect(insig.winnerVariantId).toBeNull();
  });

  it('rejects duplicate variantIds, zero total weight, and conversions exceeding sent', () => {
    expect(() =>
      evaluateOutboundAbTest({
        tenantId: 'tenant-a',
        ...VALID_EXPERIMENT_BODY,
        variants: [
          { ...VALID_EXPERIMENT_BODY.variants[0], variantId: 'dup' },
          { ...VALID_EXPERIMENT_BODY.variants[1], variantId: 'dup' },
        ],
        signingSecret: TEST_SIGNING_SECRET,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      evaluateOutboundAbTest({
        tenantId: 'tenant-a',
        ...VALID_EXPERIMENT_BODY,
        variants: [
          { ...VALID_EXPERIMENT_BODY.variants[0], weight: 0 },
          { ...VALID_EXPERIMENT_BODY.variants[1], weight: 0 },
        ],
        signingSecret: TEST_SIGNING_SECRET,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      evaluateOutboundAbTest({
        tenantId: 'tenant-a',
        ...VALID_EXPERIMENT_BODY,
        variants: [
          { ...VALID_EXPERIMENT_BODY.variants[0], sent: 10, conversions: 12 },
          VALID_EXPERIMENT_BODY.variants[1],
        ],
        signingSecret: TEST_SIGNING_SECRET,
      }),
    ).toThrow(BadRequestException);
  });

  it('supports idempotent creation, SSE checkpoint stream, optimistic locking, and non-refunded delete', async () => {
    const { envService, controller } = createHarness();
    const memReq = buildReq(envService, 'tenant-a', 'user-mem', ['member']);
    const viewReq = buildReq(envService, 'tenant-a', 'user-view', ['viewer']);
    const opReq = buildReq(envService, 'tenant-a', 'user-op', ['operator']);

    const created = await controller.create(
      memReq,
      'idem-f63-001',
      VALID_EXPERIMENT_BODY,
    );
    expect(created.replayed).toBe(false);
    expect(created.cloudEvent?.type).toBe(F63_EVENT_TYPE);
    expect(created.evaluation?.primaryComparison.statisticallySignificant).toBe(
      true,
    );

    const replayed = await controller.create(
      memReq,
      'idem-f63-001',
      VALID_EXPERIMENT_BODY,
    );
    expect(replayed.replayed).toBe(true);
    expect(replayed.id).toBe(created.id);

    const sse = await controller.stream(viewReq, created.id!);
    expect(sse).toContain('event: EXPERIMENT_EVALUATED');
    expect(sse).toContain('digestSha256');

    const updated = await controller.update(memReq, created.id!, {
      expectedVersion: 1,
      status: 'COMPLETED',
    });
    expect(updated.version).toBe(2);
    expect(updated.status).toBe('COMPLETED');

    await expect(
      controller.update(memReq, created.id!, {
        expectedVersion: 1,
        status: 'ACTIVE',
      }),
    ).rejects.toThrow(ConflictException);

    const usageBefore = await controller.usage(viewReq);
    expect(usageBefore.totalUnits).toBe(3);

    const removed = await controller.remove(opReq, created.id!);
    expect(removed.deleted).toBe(true);
    expect(removed.checkpointsRemoved).toBe(2);

    const usageAfter = await controller.usage(viewReq);
    expect(usageAfter.totalUnits).toBe(3);
    expect(usageAfter.totalEvents).toBe(3);

    await expect(controller.getOne(viewReq, created.id!)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('enforces auth, RBAC, tenant isolation, and degraded mode fallback', async () => {
    const { envService, controller } = createHarness();
    const unauthReq: R26AuthRequestLike = { headers: {} };
    const viewReq = buildReq(envService, 'tenant-a', 'user-view', ['viewer']);
    const opReqA = buildReq(envService, 'tenant-a', 'user-op', ['operator']);
    const opReqB = buildReq(envService, 'tenant-b', 'user-op', ['operator']);

    await expect(controller.list(unauthReq)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(viewReq, 'idem-f63-rbac', VALID_EXPERIMENT_BODY),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.setDegradedMode(viewReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);

    const createdA = await controller.create(
      opReqA,
      'idem-f63-tenant-a',
      VALID_EXPERIMENT_BODY,
    );
    await expect(controller.getOne(opReqB, createdA.id!)).rejects.toThrow(
      NotFoundException,
    );

    const degradedFlag = await controller.setDegradedMode(opReqA, {
      degraded: true,
    });
    expect(degradedFlag.degraded).toBe(true);

    const fallback = await controller.create(
      opReqA,
      'idem-f63-degraded',
      VALID_EXPERIMENT_BODY,
    );
    expect(fallback.status).toBe('DEGRADED');
    expect(fallback.fallback?.code).toBe('OWN16_PROVIDER_UNAVAILABLE');
  });

  it('opens circuit breaker after non-HTTP repository failures', async () => {
    const { envService, service, store } = createHarness();
    const createSpy = jest
      .spyOn(store, 'createIdempotent')
      .mockRejectedValue(new Error('DB connection lost'));

    for (let i = 0; i < 5; i += 1) {
      await expect(
        service.createExperiment(
          'tenant-cb',
          'user-op',
          `idem-cb-${i}`,
          VALID_EXPERIMENT_BODY,
        ),
      ).rejects.toThrow('DB connection lost');
    }

    const afterOpen = await service.createExperiment(
      'tenant-cb',
      'user-op',
      'idem-cb-after',
      VALID_EXPERIMENT_BODY,
    );
    expect(afterOpen.status).toBe('DEGRADED');
    expect(createSpy).toHaveBeenCalledTimes(5);
    expect(envService.getValidatedConfig().signingSecret).toBe(
      TEST_SIGNING_SECRET,
    );
  });
});
