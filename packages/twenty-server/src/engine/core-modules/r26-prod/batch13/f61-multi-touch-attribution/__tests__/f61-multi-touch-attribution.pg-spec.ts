import { createHmac, randomBytes } from 'node:crypto';
import { attributionReceiptMessage } from '../attribution-receipt';
import { CreateMultiTouchAttributionSchema } from '../f61-multi-touch-attribution.schema';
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
  ServiceUnavailableException,
} from '@nestjs/common';
import { R26F61MultiTouchAttributionController } from 'src/engine/core-modules/r26-prod/batch13/f61-multi-touch-attribution/f61-multi-touch-attribution.controller';
import { R26F61MultiTouchAttributionService } from 'src/engine/core-modules/r26-prod/batch13/f61-multi-touch-attribution/f61-multi-touch-attribution.service';
import { TypeOrmR26Batch13StateRepository } from 'src/engine/core-modules/r26-prod/batch13/repositories/r26-batch13-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
registerFeatureFixture();

describe('R26-F61 Multi-Touch Attribution Ledger (R12 Social + R05 Web + R07)', () => {
  const signingSecret = 'r26-test-signing-secret-f61-32bytes!!';

  function buildHarness() {
    process.env.R26_SIGNING_SECRET = signingSecret;
    process.env.R26_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const stateRepo = new TypeOrmR26Batch13StateRepository(
      ...featureStoreArgs(),
    );

    const envService = new R26ProdEnvService();
    const resolveRoles = (userId: string): R26Role[] =>
      userId.includes('viewer')
        ? ['viewer']
        : userId.includes('operator')
          ? ['operator']
          : ['member'];

    const authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles: resolveRoles(userId),
          }),
        ),
      },
    );

    const service = new R26F61MultiTouchAttributionService(
      featureGuard(),
      stateRepo,
      envService,
    );
    const controller = new R26F61MultiTouchAttributionController(
      authGuard,
      service,
    );

    const cfg = envService.getValidatedConfig();
    const makeReq = (
      userId: string,
      workspaceId: string,
    ): R26AuthRequestLike => ({
      headers: {
        authorization: `Bearer ${signR26Token(
          {
            sub: userId,
            workspaceId,
            roles: resolveRoles(userId),
            iss: cfg.issuer,
            aud: cfg.audience,
            exp: Math.floor(Date.now() / 1000) + 3600,
          },
          signingSecret,
        )}`,
      },
    });

    return { controller, makeReq };
  }

  const validPayload = {
    consentReceiptId: 'receipt-6100',
    dealId: 'DEAL-6100',
    accountId: 'ACC-9001',
    revenueCents: 100_000,
    currency: 'USD',
    model: 'W_SHAPED' as const,
    touchpoints: [
      {
        touchId: 't-1',
        source: 'R12_SOCIAL' as const,
        channel: 'linkedin',
        utmSource: 'linkedin',
        occurredAtIso: '2026-11-01T10:00:00.000Z',
        milestone: 'FIRST_TOUCH' as const,
      },
      {
        touchId: 't-2',
        source: 'SELF_REPORTED_DARK_SOCIAL' as const,
        channel: 'podcast',
        occurredAtIso: '2026-11-10T10:00:00.000Z',
        milestone: 'LEAD_CREATION' as const,
        selfReportedText: 'Heard founder on podcast',
      },
      {
        touchId: 't-3',
        source: 'R05_WEB' as const,
        channel: 'pricing_page',
        firstPartyCookieHash: 'cookie-sha256-hash-1',
        occurredAtIso: '2026-11-20T10:00:00.000Z',
        milestone: 'OPP_CREATION' as const,
      },
      {
        touchId: 't-4',
        source: 'R07_PRODUCT_USAGE' as const,
        channel: 'pql_trial',
        occurredAtIso: '2026-12-01T10:00:00.000Z',
        milestone: 'CLOSED' as const,
      },
    ],
  };

  const issuer = randomBytes(32).toString('hex');
  const priorKey = process.env.R26_ATTRIBUTION_RECEIPT_SECRET;
  afterAll(() => {
    if (priorKey === undefined) {
      delete process.env.R26_ATTRIBUTION_RECEIPT_SECRET;
    } else {
      process.env.R26_ATTRIBUTION_RECEIPT_SECRET = priorKey;
    }
  });
  function grant(expires: number) {
    const input = CreateMultiTouchAttributionSchema.parse(validPayload);
    const signature = createHmac('sha256', issuer)
      .update(attributionReceiptMessage('ws-alpha', input, expires))
      .digest('hex');
    return 'v1.' + expires + '.' + signature;
  }
  beforeEach(() => {
    process.env.R26_ATTRIBUTION_RECEIPT_SECRET = issuer;
    validPayload.consentReceiptId = grant(Math.floor(Date.now() / 1000) + 3600);
  });
  it('checks the tenant, expiry, issuer and exact source events before recording usage', async () => {
    const { controller, makeReq } = buildHarness();
    const request = makeReq('member-1', 'ws-alpha');
    await expect(
      controller.create(
        makeReq('member-2', 'ws-beta'),
        validPayload,
        'bad-workspace',
      ),
    ).rejects.toThrow(ForbiddenException);
    for (const change of [
      { consentReceiptId: 'unsigned-identifier' },
      { consentReceiptId: grant(Math.floor(Date.now() / 1000) - 60) },
      { accountId: 'another-account' },
      {
        touchpoints: validPayload.touchpoints.map((t) => ({
          ...t,
          channel: 'altered',
        })),
      },
    ]) {
      await expect(
        controller.create(request, { ...validPayload, ...change }, 'bad-grant'),
      ).rejects.toThrow(ForbiddenException);
    }
    delete process.env.R26_ATTRIBUTION_RECEIPT_SECRET;
    await expect(
      controller.create(request, validPayload, 'missing-key'),
    ).rejects.toThrow(ServiceUnavailableException);
    expect((await controller.usage(request)).totalUnits).toBe(0);
  });
  it('handles delivery retries, rejects duplicate receipts and erases source data on revocation', async () => {
    const { controller, makeReq } = buildHarness();
    const operator = makeReq('operator-1', 'ws-alpha');
    const member = makeReq('member-1', 'ws-alpha');
    await expect(
      controller.receive(member, 'R12_SOCIAL', validPayload),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.receive(operator, 'UNKNOWN', validPayload),
    ).rejects.toThrow(BadRequestException);
    const first = await controller.receive(
      operator,
      'R12_SOCIAL',
      validPayload,
    );
    expect(
      (await controller.receive(operator, 'R05_WEB', validPayload)).replayed,
    ).toBe(true);
    await expect(
      controller.create(member, validPayload, 'other-key'),
    ).rejects.toThrow(ConflictException);
    const id = first.record.id;
    await expect(
      controller.revoke(operator, id, { expectedVersion: 2 }),
    ).rejects.toThrow(ConflictException);
    const revoked = await controller.revoke(operator, id, {
      expectedVersion: 1,
    });
    expect(revoked.payloadJson.revoked).toBe(true);
    expect(revoked.payloadJson.touchpoints).toBeUndefined();
    await expect(
      controller.receive(operator, 'R12_SOCIAL', validPayload),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.update(member, id, { expectedVersion: 2 }),
    ).rejects.toThrow(ForbiddenException);
    await controller.remove(operator, id);
    await expect(
      controller.create(member, validPayload, 'after-delete'),
    ).rejects.toThrow(ConflictException);
  });
  it('prevents a second grant from allocating the same deal and replays the saved revision', async () => {
    const { controller, makeReq } = buildHarness();
    const req = makeReq('member-1', 'ws-alpha');
    const first = await controller.create(req, validPayload, 'ledger-first');
    const another = {
      ...validPayload,
      consentReceiptId: grant(Math.floor(Date.now() / 1000) + 7200),
    };
    await expect(
      controller.create(req, another, 'ledger-other'),
    ).rejects.toThrow(ConflictException);
    const updated = await controller.update(req, first.record.id, {
      expectedVersion: 1,
      model: 'LINEAR',
    });
    const replay = await controller.create(req, validPayload, 'ledger-first');
    expect(replay.attribution).toEqual(updated.attribution);
    expect(replay.record.version).toBe(2);
  });
  it('computes W-shaped attribution conserving exact revenue cents, merges dark social, supports idempotency replay, 409 conflict, optimistic locking, SSE, and immutable ledger on delete', async () => {
    const { controller, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    const created = await controller.create(
      memberReq,
      validPayload,
      'idem-f61-001',
    );
    expect(created.replayed).toBe(false);
    expect(created.attribution.dealToTouchLinkedPct).toBe(100);
    expect(created.attribution.darkSocialCount).toBe(1);
    const totalAllocated = created.attribution.allocations.reduce(
      (sum, a) => sum + a.attributedRevenueCents,
      0,
    );
    expect(totalAllocated).toBe(100_000);
    expect(await featureRepository(61, 'state').count()).toBeGreaterThan(0);

    const replay = await controller.create(
      memberReq,
      validPayload,
      'idem-f61-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    await expect(
      controller.create(
        memberReq,
        { ...validPayload, revenueCents: 200_000 },
        'idem-f61-001',
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 1,
        touchpoints: validPayload.touchpoints.slice(1),
      }),
    ).rejects.toThrow(ForbiddenException);
    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      model: 'LINEAR',
    });
    expect(updated.attribution.model).toBe('LINEAR');
    expect(updated.record.payloadJson.adjustments).toMatchObject([
      { previousModel: 'W_SHAPED', model: 'LINEAR', actorId: 'member-1' },
    ]);
    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 2,
        dealId: 'different',
      }),
    ).rejects.toThrow(ConflictException);
    expect(
      updated.attribution.allocations.reduce(
        (sum, a) => sum + a.attributedRevenueCents,
        0,
      ),
    ).toBe(100_000);

    await expect(
      controller.update(memberReq, created.record.id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: ATTRIBUTED_W_SHAPED');

    await controller.remove(operatorReq, created.record.id);
    const usage = await controller.usage(memberReq);
    expect(usage.totalUnits).toBe(5);
    expect(await featureRepository(61, 'usage_ledger').find()).toHaveLength(3);
  });

  it('rejects unauthenticated requests, viewer mutations, duplicate touchIds, and isolates degraded mode', async () => {
    const { controller, makeReq } = buildHarness();
    const viewerReq = makeReq('viewer-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const memberReq = makeReq('member-1', 'ws-alpha');

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(viewerReq, validPayload, 'idem-f61-v1'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.create(
        memberReq,
        {
          ...validPayload,
          touchpoints: [
            validPayload.touchpoints[0],
            validPayload.touchpoints[0],
          ],
        },
        'idem-f61-dup',
      ),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      validPayload,
      'idem-f61-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.fallback?.degraded_fallback_used).toBe(true);
  });
});
