import { verifyOutcome } from '../trusted-outcome';
import { createHmac } from 'node:crypto';
import {
  featureStoreArgs,
  featureGuard,
  registerFeatureFixture,
} from 'src/engine/core-modules/r26-prod/testing/r26-feature-fixture';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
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
registerFeatureFixture();

const TEST_SIGNING_SECRET = 'r26-batch13-f63-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch13-f63-encryption-key-0123456789abcde';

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

  const store = new TypeOrmR26Batch13StateRepository(...featureStoreArgs());

  const service = new R26F63OutboundAbTestingService(
    featureGuard(),
    store,
    envService,
  );
  const controller = new R26F63OutboundAbTestingController(authGuard, service);

  return { envService, service, controller, store };
}

const VALID_EXPERIMENT_BODY = {
  sampleSizePerArm: 500,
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
    await expect(
      controller.update(memReq, created.id!, {
        expectedVersion: 2,
        targetAccountDomain: 'other.example',
      }),
    ).rejects.toThrow(ConflictException);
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

it('binds signed outcomes to the workspace and experiment', () => {
  const old = process.env.R26_R16_OUTCOME_SECRET;
  const key = 'x'.repeat(40);
  process.env.R26_R16_OUTCOME_SECRET = key;
  try {
    const event = {
      source: 'R16',
      eventId: 'delivery',
      domain: 'example.org',
      action: 'sent',
      timestamp: Date.now(),
    };
    const signature = createHmac('sha256', key)
      .update(JSON.stringify(['tenant', 'id', event]))
      .digest('hex');
    expect(verifyOutcome('tenant', 'id', event, signature)).toEqual(event);
    expect(() => verifyOutcome('other', 'id', event, signature)).toThrow(
      ForbiddenException,
    );
  } finally {
    if (old === undefined) {
      delete process.env.R26_R16_OUTCOME_SECRET;
    } else {
      process.env.R26_R16_OUTCOME_SECRET = old;
    }
  }
});

it('ingests R16 deliveries and R25 wins once per account in PostgreSQL', async () => {
  const { controller, envService } = createHarness();
  const req = buildReq(envService, 'tenant-a', 'user-op', ['operator']);
  const saved = await controller.create(req, 'outcomes-test', {
    ...VALID_EXPERIMENT_BODY,
    metric: 'win_rate',
    variants: VALID_EXPERIMENT_BODY.variants.map((v) => ({
      ...v,
      sent: 0,
      conversions: 0,
    })),
  });
  const id = saved.id!;
  const previous = process.env;
  process.env = {
    ...previous,
    R26_R16_OUTCOME_SECRET: 's'.repeat(40),
    R26_R25_OUTCOME_SECRET: 'w'.repeat(40),
  };
  try {
    const ingest = (source: 'R16' | 'R25', action: string) => {
      const data = {
        source,
        eventId: action,
        domain: 'acmecorp.com',
        action,
        timestamp: Date.now(),
      };
      const signature = createHmac(
        'sha256',
        (source === 'R16' ? 's' : 'w').repeat(40),
      )
        .update(JSON.stringify(['tenant-a', id, data]))
        .digest('hex');
      return controller.outcome(req, id, data, signature);
    };
    await expect(ingest('R25', 'won')).rejects.toThrow(ConflictException);
    await ingest('R16', 'sent');
    const win = await ingest('R25', 'won');
    expect(win.version).toBe(3);
    expect(win.payloadJson.variants).toContainEqual(
      expect.objectContaining({ sent: 1, conversions: 1 }),
    );
    expect((await ingest('R25', 'won')).version).toBe(3);
  } finally {
    process.env = previous;
  }
});
