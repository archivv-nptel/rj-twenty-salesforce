import { EventEmitter2 } from '@nestjs/event-emitter';
import { R26CloudEventBusService } from '../../../security/r26-prod-cloudevent-bus.service';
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
registerFeatureFixture();

const TEST_SIGNING_SECRET = 'r26-batch11-f55-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch11-f55-encryption-key-0123456789abcde';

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

  const requests: unknown[] = [];
  const signatures: unknown[] = [];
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
    requests.length = 0;
    const emitter = new EventEmitter2();
    signatures.length = 0;
    emitter.on('r26.cloudevent.r26-f57', (event) => {
      signatures.push(event.data);
    });
    emitter.on('r26.cloudevent.r26-f56', (event) => {
      requests.push(event.data);
    });
    const repository = new TypeOrmR26Batch11StateRepository(
      featureStoreArgs()[0],
      new R26CloudEventBusService(emitter),
    );
    const service = new R26F55CpqQuotePricerService(
      featureGuard(),
      repository,
      envService,
    );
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

  const admin = () => buildReq('tenant-a', 'admin', ['admin']);
  const book = {
    pricebookVersion: validQuote.pricebookVersion,
    currency: validQuote.currency,
    products: validQuote.lineItems,
  };
  beforeEach(async () => {
    await controller.publish(admin(), book);
  });
  it('locks all prices at publication including on the first quote', async () => {
    await expect(controller.publish(admin(), book)).rejects.toThrow(
      ConflictException,
    );
    await expect(
      controller.publish(buildReq('tenant-a', 'rep', ['operator']), book),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.create(admin(), 'cheap-quote', {
        ...validQuote,
        lineItems: [
          {
            ...validQuote.lineItems[0],
            tiers: [{ upToUnits: null, unitPriceCents: 0 }],
          },
        ],
      }),
    ).rejects.toThrow(ConflictException);
    await expect(
      controller.create(
        buildReq('tenant-b', 'rep', ['operator']),
        'foreign-book',
        validQuote,
      ),
    ).rejects.toThrow(NotFoundException);
  });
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

    const revision = {
      expectedVersion: 1,
      pricebookVersion: 'pb-new-v3',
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
    };
    await controller.publish(admin(), {
      pricebookVersion: revision.pricebookVersion,
      currency: 'USD',
      products: revision.lineItems,
    });
    const updated = await controller.update(reqA, created.record!.id, revision);

    expect(updated.record.version).toBe(2);
    expect(updated.manifest.requiresDealDeskApproval).toBe(true);
    expect(requests).toMatchObject([
      {
        quoteId: created.record!.id,
        version: 2,
        quoteDigestSha256: updated.manifest.quoteDigestSha256,
        requestedDiscountPct: 25,
      },
    ]);

    await expect(
      controller.update(reqA, created.record!.id, {
        expectedVersion: 1,
        status: 'ACTIVE',
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(reqA, created.record!.id);
    expect(sse).toContain('event: r26.f55.checkpoint');
    expect(sse).toContain('CPQ_QUOTE_REPRICED');
    const approval = {
      expectedVersion: 2,
      status: 'COMPLETED',
      approvalDigest: updated.manifest.quoteDigestSha256,
    };
    const id = created.record!.id;
    await expect(controller.update(reqA, id, approval)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      controller.update(admin(), id, {
        ...approval,
        approvalDigest: '0'.repeat(64),
      }),
    ).rejects.toThrow(ConflictException);
    await expect(
      controller.update(admin(), id, {
        ...approval,
        lineItems: revision.lineItems,
      }),
    ).rejects.toThrow(ConflictException);
    expect(signatures).toHaveLength(0);
    const authorized = await controller.update(admin(), id, approval);
    expect(signatures).toEqual([
      authorized.record.payloadJson.signatureRequest,
    ]);
    expect(signatures).toMatchObject([
      {
        tenantId: 'tenant-a',
        quoteId: id,
        version: 3,
        quoteDigestSha256: approval.approvalDigest,
        netTcvCents: authorized.manifest.netTcvCents,
      },
    ]);
    expect(requests).toHaveLength(1);
    expect(authorized.record.payloadJson.approval).toMatchObject({
      approvedBy: 'admin',
      reviewedVersion: 2,
      digest: approval.approvalDigest,
      dealDesk: true,
    });
    await expect(controller.update(admin(), id, approval)).rejects.toThrow(
      ConflictException,
    );
  });

  it('refuses repricing in place and preserves approved revisions', async () => {
    const req = buildReq('tenant-a', 'user-a', ['operator']);
    const created = await controller.create(req, 'approve-55', validQuote);
    const id = created.record!.id;
    await expect(
      controller.update(req, id, {
        expectedVersion: 1,
        lineItems: [
          {
            ...validQuote.lineItems[1],
            tiers: [{ upToUnits: null, unitPriceCents: 1 }],
          },
        ],
      }),
    ).rejects.toThrow(ConflictException);
    expect(created.manifest?.meetsQuoteSpeedSla).toBeNull();
    await featureStoreArgs()[0].runInTenantContext(
      'tenant-a',
      async (manager) => {
        await manager.query(
          "UPDATE core.rj_twenty_salesforce_cpq_quote_pricer_f55 SET created_at=clock_timestamp()-interval '3 minutes' WHERE tenant_id=$1 AND id=$2",
          ['tenant-a', id],
        );
      },
    );
    const approved = await controller.update(req, id, {
      expectedVersion: 1,
      status: 'COMPLETED',
    });
    expect(approved.manifest.meetsQuoteSpeedSla).toBe(false);
    expect(approved.record.payloadJson.quoteDurationSec).toBeGreaterThan(170);
    expect(signatures).toMatchObject([
      {
        lineItems: [
          { sku: 'R26-ENT-SEAT', unitPriceCents: 11988000 },
          { unitPriceCents: 2400000 },
        ],
      },
    ]);
    expect(approved.record.payloadJson.approvedBy).toBe('user-a');
    expect(approved.record.payloadJson.revisions).toHaveLength(1);
    await expect(
      controller.update(req, id, { expectedVersion: 2, status: 'ACTIVE' }),
    ).rejects.toThrow(ConflictException);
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
