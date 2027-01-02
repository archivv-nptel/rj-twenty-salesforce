import {
  featureRepository,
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
import { PATH_METADATA } from '@nestjs/common/constants';
import { R26F66PartnerPrmDealRegController } from 'src/engine/core-modules/r26-prod/batch14/f66-partner-prm-deal-reg/f66-partner-prm-deal-reg.controller';
import {
  F66_ALIAS_ROUTE,
  F66_FEATURE_CODE,
  F66_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch14/f66-partner-prm-deal-reg/f66-partner-prm-deal-reg.schema';
import { R26F66PartnerPrmDealRegService } from 'src/engine/core-modules/r26-prod/batch14/f66-partner-prm-deal-reg/f66-partner-prm-deal-reg.service';
import { TypeOrmR26Batch14StateRepository } from 'src/engine/core-modules/r26-prod/batch14/repositories/r26-batch14-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { type R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
registerFeatureFixture();

const TEST_SIGNING_SECRET = 'r26-batch14-f66-test-secret-0123456789abcdef';

function buildAuthRequest(
  tenantId: string,
  actorId: string,
  roles: Array<'viewer' | 'member' | 'operator' | 'admin'>,
): R26AuthRequestLike {
  const token = signR26Token(
    {
      sub: actorId,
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

const VALID_PAYLOAD = {
  partnerId: 'partner-acme-reseller-01',
  partnerOrgName: 'Acme Cloud Resellers LLC',
  partnerTier: 'GOLD',
  r22PartnerRoleScope: 'partner:deal_reg:isolated',
  prospectCompanyName: 'Globex Corp',
  prospectDomain: 'https://www.Globex.com/enterprise',
  estimatedArrUsd: 120000,
  currency: 'USD',
  protectionWindowDays: 90,
  registeredAtIso: '2026-12-19T10:00:00.000Z',
  existingActiveClaims: [
    {
      claimId: 'claim-expired-1',
      partnerId: 'partner-other',
      prospectDomain: 'globex.com',
      protectionExpiresAtIso: '2026-11-01T00:00:00.000Z',
      status: 'EXPIRED',
    },
  ],
  r20PayoutAccountId: 'r20-acct-9981',
};

describe('R26-F66 Partner & Channel PRM Deal-Registration Portal', () => {
  let controller: R26F66PartnerPrmDealRegController;
  let stateRepo: TypeOrmR26Batch14StateRepository;
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;

  beforeEach(() => {
    process.env.R26_SIGNING_SECRET = TEST_SIGNING_SECRET;
    process.env.R26_ENCRYPTION_KEY = TEST_SIGNING_SECRET;
    envService = new R26ProdEnvService();
    authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles:
              userId === 'actor-v'
                ? (['viewer'] as const)
                : (['viewer', 'member', 'operator'] as const),
          }),
        ),
      },
    );

    stateRepo = new TypeOrmR26Batch14StateRepository(...featureStoreArgs());

    const service = new R26F66PartnerPrmDealRegService(
      featureGuard(),
      stateRepo,
      envService,
    );
    controller = new R26F66PartnerPrmDealRegController(authGuard, service);
  });

  it('registers both primary roadmap slug and alias routes', () => {
    const routes = Reflect.getMetadata(
      PATH_METADATA,
      R26F66PartnerPrmDealRegController,
    );
    expect(routes).toEqual([F66_PRIMARY_ROUTE, F66_ALIAS_ROUTE]);
  });

  it('binds claims to their author and prevents another partner from reading or streaming them', async () => {
    const owner = buildAuthRequest('tenant-alpha', 'actor-1', ['member']);
    const stranger = buildAuthRequest('tenant-alpha', 'actor-2', ['member']);
    const saved = await controller.create(owner, VALID_PAYLOAD, 'owner-claim');
    if (!('record' in saved)) {
      throw new Error('Expected a saved claim');
    }
    expect(saved.registration.partnerId).toBe('actor-1');
    expect(saved.registration.r20PayoutReady).toBe(false);
    expect((await controller.list(stranger)).items).toHaveLength(0);
    await expect(controller.getOne(stranger, saved.record.id)).rejects.toThrow(
      NotFoundException,
    );
    await expect(controller.stream(stranger, saved.record.id)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      controller.update(owner, saved.record.id, {
        expectedVersion: 1,
        partnerTier: 'PLATINUM',
      }),
    ).rejects.toThrow(ForbiddenException);
  });
  it('creates partner deal registration with normalized domain, commission calc, R22 isolation key, and CloudEvent', async () => {
    const req = buildAuthRequest('tenant-alpha', 'actor-1', ['operator']);
    const result = await controller.create(
      req,
      VALID_PAYLOAD,
      'idem-f66-create-01',
    );
    expect('registration' in result).toBe(true);
    if ('registration' in result) {
      expect(result.replayed).toBe(false);
      expect(result.registration.normalizedProspectDomain).toBe('globex.com');
      expect(result.registration.commissionRatePct).toBe(20);
      expect(result.registration.estimatedCommissionUsd).toBe(24000);
      expect(result.registration.duplicateClaimCount).toBe(0);
      expect(result.registration.persistedClaimsChecked).toBe(0);
      expect(result.registration.r20PayoutReady).toBe(true);
      expect(result.registration.partnerRowIsolationKey).toHaveLength(32);
      expect(result.cloudEvent.type).toBe(
        'com.meridian.r26.partner_channel_prm_deal_registration_portal.v1',
      );
      expect(await featureRepository(66, 'state').count()).toBe(1);
    }
  });

  it('checks R22 before R20 and reuses a persisted receipt on retry', async () => {
    const req = buildAuthRequest('tenant-alpha', 'actor-op', ['operator']);
    const result = await controller.create(req, VALID_PAYLOAD, 'payable-claim');
    if (!('record' in result)) {
      throw new Error('Expected a claim');
    }
    const id = result.record.id;
    await controller.update(req, id, {
      expectedVersion: 1,
      status: 'COMPLETED',
    });
    const env = process.env;
    process.env = {
      ...env,
      R26_R22_PARTNER_URL: 'https://roles.example.test',
      R26_R20_PARTNER_URL: 'https://payments.example.test',
      R26_R22_PARTNER_TOKEN: 'roles',
      R26_R20_PARTNER_TOKEN: 'payments',
    };
    let allowed = false,
      charges = 0;
    const transport = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url, options) => {
        const request = JSON.parse(String(options?.body)) as Record<
          string,
          unknown
        >;
        if (String(url).includes('roles.')) {
          return Response.json({
            ...request,
            allowed,
            permission: 'partner:payout',
          });
        }
        charges++;
        return Response.json({ ...request, paid: true, payoutId: 'receipt-1' });
      });
    try {
      await expect(controller.payout(req, id)).rejects.toThrow(
        ForbiddenException,
      );
      expect(charges).toBe(0);
      allowed = true;
      const receipt = await controller.payout(req, id);
      expect(receipt).toMatchObject({
        amountCents: 2400000,
        payoutId: 'receipt-1',
      });
      expect(await controller.payout(req, id)).toEqual(receipt);
      expect(charges).toBe(1);
    } finally {
      transport.mockRestore();
      process.env = env;
    }
  });
  it('blocks duplicate active protected domain claims with 409 PARTNER_DEAL_DOMAIN_CONFLICT', async () => {
    const req = buildAuthRequest('tenant-alpha', 'actor-1', ['member']);
    await expect(
      controller.create(
        req,
        {
          ...VALID_PAYLOAD,
          existingActiveClaims: [
            {
              claimId: 'claim-active-99',
              partnerId: 'partner-beta',
              prospectDomain: 'www.globex.com',
              protectionExpiresAtIso: new Date(
                Date.now() + 86400000,
              ).toISOString(),
              status: 'APPROVED',
            },
          ],
        },
        'idem-f66-conflict-01',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('detects DB-backed domain conflicts via listByTenant and ignores expired or failed records', async () => {
    const req = buildAuthRequest('tenant-alpha', 'actor-1', ['member']);
    await stateRepo.createIdempotent(F66_FEATURE_CODE, {
      tenantId: 'tenant-alpha',
      actorId: 'actor-other',
      idempotencyKey: 'idem-persisted-partner-beta',
      status: 'ACTIVE',
      stage: 'DEAL_REGISTERED',
      unitsConsumed: 1,
      payloadJson: {
        customerDomain: 'https://www.globex.com/pricing',
        partnerId: 'partner-beta-02',
        expiresAtIso: new Date(Date.now() + 86400000).toISOString(),
      },
    });
    await stateRepo.createIdempotent(F66_FEATURE_CODE, {
      tenantId: 'tenant-alpha',
      actorId: 'actor-failed',
      idempotencyKey: 'idem-persisted-failed',
      status: 'FAILED',
      stage: 'DEAL_FAILED',
      unitsConsumed: 1,
      payloadJson: {
        customerDomain: 'globex.com',
        partnerId: 'partner-failed-03',
        expiresAtIso: new Date(Date.now() + 86400000).toISOString(),
      },
    });

    await expect(
      controller.create(
        req,
        {
          ...VALID_PAYLOAD,
          existingActiveClaims: [],
        },
        'idem-f66-db-conflict-01',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('publishes CloudEvent via injected R26CloudEventBusService when provided', async () => {
    const publishSpy = jest.fn(() => ({
      eventId: 'evt-1',
      eventType:
        'com.meridian.r26.partner_channel_prm_deal_registration_portal.v1',
      channel: 'r26.cloudevent.r26-f66',
      emittedLive: true,
      emittedAtIso: new Date().toISOString(),
    }));
    const bus = { publish: publishSpy } as unknown as R26CloudEventBusService;
    const serviceWithBus = new R26F66PartnerPrmDealRegService(
      featureGuard(),
      stateRepo,
      envService,
      bus,
    );
    const controllerWithBus = new R26F66PartnerPrmDealRegController(
      authGuard,
      serviceWithBus,
    );

    const req = buildAuthRequest('tenant-alpha', 'actor-1', ['member']);
    const result = await controllerWithBus.create(
      req,
      VALID_PAYLOAD,
      'idem-f66-bus-01',
    );
    expect('cloudEvent' in result).toBe(true);
    expect(publishSpy).toHaveBeenCalledTimes(1);
    expect(publishSpy).toHaveBeenCalledWith(
      F66_FEATURE_CODE,
      expect.objectContaining({
        specversion: '1.0',
        type: 'com.meridian.r26.partner_channel_prm_deal_registration_portal.v1',
      }),
    );
  });

  it('enforces idempotency replay and 409 payload conflict', async () => {
    const req = buildAuthRequest('tenant-alpha', 'actor-1', ['member']);
    const first = await controller.create(req, VALID_PAYLOAD, 'idem-f66-dup');
    const replay = await controller.create(req, VALID_PAYLOAD, 'idem-f66-dup');
    expect('replayed' in first && first.replayed).toBe(false);
    expect('replayed' in replay && replay.replayed).toBe(true);

    await expect(
      controller.create(
        req,
        { ...VALID_PAYLOAD, estimatedArrUsd: 250000 },
        'idem-f66-dup',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('supports optimistic locking update, SSE checkpoint stream, cascading delete, and immutable usage ledger', async () => {
    const memberReq = buildAuthRequest('tenant-alpha', 'actor-1', ['member']);
    const operatorReq = buildAuthRequest('tenant-alpha', 'actor-op', [
      'operator',
    ]);
    const otherTenantReq = buildAuthRequest('tenant-beta', 'actor-2', [
      'viewer',
    ]);

    const created = await controller.create(
      memberReq,
      VALID_PAYLOAD,
      'idem-f66-lifecycle',
    );
    if (!('record' in created)) {
      throw new Error('Expected created record');
    }

    // Tenant isolation
    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    // Optimistic update
    await expect(
      controller.payout(memberReq, created.record.id),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.payout(operatorReq, created.record.id),
    ).rejects.toThrow(ConflictException);
    const updated = await controller.update(operatorReq, created.record.id, {
      expectedVersion: 1,
      partnerTier: 'PLATINUM',
      status: 'COMPLETED',
    });
    expect(updated.record.version).toBe(2);
    expect(updated.registration.commissionRatePct).toBe(25);
    expect(updated.registration.estimatedCommissionUsd).toBe(30000);

    // Stale version -> 409
    await expect(
      controller.update(operatorReq, created.record.id, {
        expectedVersion: 1,
        status: 'ACTIVE',
      }),
    ).rejects.toThrow(ConflictException);

    // SSE stream
    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: partner_deal_reg_checkpoint');
    expect(sse).toContain('DEAL_REGISTERED');
    expect(sse).toContain('DEAL_REG_UPDATED');

    // Cascading delete & immutable usage ledger
    const deleted = await controller.remove(operatorReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);
    expect(await featureRepository(66, 'checkpoints').find()).toHaveLength(0);

    const usage = await controller.usage(memberReq);
    expect(usage.totalUnits).toBe(2);
    expect(usage.totalEvents).toBe(3);
  });

  it('isolates per-tenant degraded mode and enforces fail-closed RBAC & Zod validation', async () => {
    const viewerReq = buildAuthRequest('tenant-alpha', 'actor-v', ['viewer']);
    const memberReq = buildAuthRequest('tenant-alpha', 'actor-m', ['member']);
    const operatorReq = buildAuthRequest('tenant-alpha', 'actor-o', [
      'operator',
    ]);
    const betaMemberReq = buildAuthRequest('tenant-beta', 'actor-b', [
      'member',
    ]);

    // Missing auth -> 401
    await expect(
      controller.create({ headers: {} }, VALID_PAYLOAD, 'idem-no-auth'),
    ).rejects.toThrow(UnauthorizedException);

    // Insufficient role -> 403
    await expect(
      controller.setDegradedMode(viewerReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);

    // Missing idempotency key -> 400
    await expect(
      controller.create(memberReq, VALID_PAYLOAD, 'a'),
    ).rejects.toThrow(BadRequestException);

    // Enable degraded mode for tenant-alpha only
    await controller.setDegradedMode(operatorReq, { degraded: true });
    const fallback = await controller.create(
      memberReq,
      VALID_PAYLOAD,
      'idem-f66-degraded',
    );
    expect(
      'degraded_fallback_used' in fallback && fallback.degraded_fallback_used,
    ).toBe(true);

    // tenant-beta unaffected
    const betaCreated = await controller.create(
      betaMemberReq,
      VALID_PAYLOAD,
      'idem-f66-beta',
    );
    expect('registration' in betaCreated).toBe(true);
  });
});
