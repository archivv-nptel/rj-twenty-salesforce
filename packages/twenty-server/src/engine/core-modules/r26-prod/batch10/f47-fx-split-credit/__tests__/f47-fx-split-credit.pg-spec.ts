import { fetchDatedRate, validateFeedRate } from '../dated-rate';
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
import { verifyHmacSha256 } from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import { R26F47FxSplitCreditController } from 'src/engine/core-modules/r26-prod/batch10/f47-fx-split-credit/f47-fx-split-credit.controller';
import {
  computeFxSplitAttribution,
  F47_EVENT_TYPE,
  R26F47FxSplitCreditService,
} from 'src/engine/core-modules/r26-prod/batch10/f47-fx-split-credit/f47-fx-split-credit.service';
import { TypeOrmR26Batch10StateRepository } from 'src/engine/core-modules/r26-prod/batch10/repositories/r26-batch10-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
registerFeatureFixture();

describe('R26-F47 Multi-Currency FX Normalization & Split-Credit Attribution', () => {
  const secret = 'r26-f47-test-signing-secret-at-least-32-chars-001';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let store: TypeOrmR26Batch10StateRepository;
  let service: R26F47FxSplitCreditService;
  let controller: R26F47FxSplitCreditController;

  const makeAuthReq = (
    workspaceId: string,
    userId: string,
    roles: ('viewer' | 'member' | 'operator' | 'admin')[] = ['operator'],
  ) => {
    const token = signR26Token(
      {
        sub: userId,
        workspaceId,
        roles,
        iss: 'twenty-r26-prod',
        aud: 'twenty-r26-api',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      secret,
    );
    return {
      headers: {
        authorization: `Bearer ${token}`,
      },
    };
  };

  beforeEach(() => {
    envService = new R26ProdEnvService({
      get: (k: string) =>
        (
          ({
            APP_SECRET: secret,
            R26_AUTH_ISSUER: 'twenty-r26-prod',
            R26_AUTH_AUDIENCE: 'twenty-r26-api',
          }) as Record<string, string>
        )[k],
    });
    authGuard = new R26ProdAuthGuard(envService, undefined, {
      findActiveMembership: async (userId, workspaceId) => ({
        userId,
        workspaceId,
        roles: userId.includes('viewer') ? ['viewer'] : ['operator'],
        active: true,
      }),
    });

    store = new TypeOrmR26Batch10StateRepository(...featureStoreArgs());
    service = new R26F47FxSplitCreditService(featureGuard(), store, envService);
    controller = new R26F47FxSplitCreditController(authGuard, service);
  });

  it('locks one daily set per tenant and rolls back earlier pairs on conflict', async () => {
    const req = makeAuthReq('ws-alpha', 'operator');
    const key = {
      fxRateDate: '2026-12-18',
      fxRateSource: 'ECB' as const,
      sourceCurrency: 'GBP',
      baseCurrency: 'USD',
    };
    const pending = { ...key, sourceCurrency: 'EUR' };
    await store.datedRate('ws-alpha', key, 1.25);
    await expect(
      store.lockDailyRates('ws-alpha', [
        { ...pending, lockedFxRate: 1.15 },
        { ...key, lockedFxRate: 1.33 },
      ]),
    ).rejects.toThrow(ConflictException);
    expect(await store.datedRate('ws-alpha', pending)).toBeUndefined();
    const pairs = [
      { sourceCurrency: 'gbp', baseCurrency: 'usd' },
      { sourceCurrency: 'GBP', baseCurrency: 'USD' },
      { sourceCurrency: 'USD', baseCurrency: 'USD' },
    ];
    const input = {
      fxRateDate: key.fxRateDate,
      fxRateSource: key.fxRateSource,
      pairs,
    };
    const first = await controller.syncRates(req, input);
    expect(first.map((rate) => rate.lockedFxRate)).toEqual([1.25, 1]);
    expect(await controller.syncRates(req, input)).toEqual(first);
    expect(await store.datedRate('ws-beta', key)).toBeUndefined();
    await expect(
      controller.syncRates(req, { ...input, lockedFxRate: 2 }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.syncRates(
        makeAuthReq('ws-alpha', 'viewer-1', ['viewer']),
        input,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('computes exact FX normalization with zero rounding discrepancy, SHA-256 digest, and HMAC-SHA256 attestation', () => {
    const result = computeFxSplitAttribution({
      dealId: 'deal-eur-100',
      sourceCurrency: 'eur',
      baseCurrency: 'usd',
      amountSource: 100,
      lockedFxRate: 1,
      fxRateDate: '2026-12-18',
      fxRateSource: 'ECB',
      splits: [
        { repId: 'rep-1', role: 'AE', creditPct: 33.333 },
        { repId: 'rep-2', role: 'SE', creditPct: 33.333 },
        { repId: 'rep-3', role: 'OVERLAY', creditPct: 33.334 },
      ],
      signingSecret: secret,
    });

    expect(result.sourceCurrency).toBe('EUR');
    expect(result.baseCurrency).toBe('USD');
    expect(result.normalizedBaseCents).toBe(10000);
    expect(result.roundingDiscrepancyCents).toBe(0);
    expect(
      result.allocations.reduce((sum, a) => sum + a.allocatedBaseCents, 0),
    ).toBe(10000);
    expect(result.attributionDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(
      verifyHmacSha256(
        secret,
        result.attributionDigest,
        result.attestationSignature,
      ),
    ).toBe(true);
  });

  it('rejects duplicate repIds and split sums outside 0.001 tolerance', () => {
    expect(() =>
      computeFxSplitAttribution({
        dealId: 'deal-dup',
        sourceCurrency: 'USD',
        baseCurrency: 'USD',
        amountSource: 5000,
        lockedFxRate: 1,
        fxRateDate: '2026-12-18',
        fxRateSource: 'LOCKED_CLOSE_DATE',
        splits: [
          { repId: 'rep-1', role: 'AE', creditPct: 50 },
          { repId: 'rep-1', role: 'SE', creditPct: 50 },
        ],
        signingSecret: secret,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      computeFxSplitAttribution({
        dealId: 'deal-bad-sum',
        sourceCurrency: 'USD',
        baseCurrency: 'USD',
        amountSource: 5000,
        lockedFxRate: 1,
        fxRateDate: '2026-12-18',
        fxRateSource: 'FED',
        splits: [
          { repId: 'rep-1', role: 'AE', creditPct: 60 },
          { repId: 'rep-2', role: 'SE', creditPct: 39.5 },
        ],
        signingSecret: secret,
      }),
    ).toThrow(BadRequestException);
  });

  it('supports idempotent CREATE, optimistic PATCH, SSE stream, and cascading DELETE with non-refunded ledger', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const payload = {
      dealId: 'deal-gbp-42',
      sourceCurrency: 'GBP',
      baseCurrency: 'USD',
      amountSource: 10000,
      lockedFxRate: 1.275,
      fxRateDate: '2026-12-18',
      fxRateSource: 'ECB',
      splits: [
        { repId: 'ae-1', role: 'AE', creditPct: 70 },
        { repId: 'se-1', role: 'SE', creditPct: 20 },
        { repId: 'sdr-1', role: 'SDR', creditPct: 10 },
      ],
    };

    const key = {
      sourceCurrency: 'GBP',
      baseCurrency: 'USD',
      fxRateDate: '2026-12-18',
      fxRateSource: 'ECB' as const,
    };
    expect(await store.datedRate('ws-alpha', key, 1.275)).toBe(1.275);
    expect(await store.datedRate('ws-alpha', key, 1.8)).toBe(1.275);
    expect(await store.datedRate('ws-beta', key)).toBeUndefined();
    expect(await controller.getRate(req, key)).toEqual({
      ...key,
      lockedFxRate: 1.275,
    });
    await expect(
      controller.create(req, { ...payload, lockedFxRate: 1.9 }, 'idem-f47-001'),
    ).rejects.toThrow(ConflictException);
    const created = await controller.create(req, payload, 'idem-f47-001');
    expect(created.replayed).toBe(false);
    expect(created.feature).toBe('R26-F47');
    expect(created.attribution.normalizedBaseAmount).toBe(12750);
    expect(created.attribution.roundingDiscrepancyCents).toBe(0);
    expect(created.cloudEvent.type).toBe(F47_EVENT_TYPE);
    expect(created.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);

    const replayed = await controller.create(req, payload, 'idem-f47-001');
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);

    // Reject missing or short Idempotency-Key
    await expect(controller.create(req, payload, 'ab')).rejects.toThrow(
      BadRequestException,
    );

    const updated = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      lockedFxRate: 1.3,
      fxRateSource: 'LOCKED_CLOSE_DATE',
      status: 'COMPLETED',
    });
    expect(updated.record.version).toBe(2);
    expect(updated.record.status).toBe('COMPLETED');
    expect(updated.attribution.normalizedBaseAmount).toBe(13000);
    expect(updated.record.payloadJson.closeRevisions).toMatchObject([
      { lockedFxRate: 1.3, normalizedBaseCents: 1300000 },
    ]);
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 2,
        lockedFxRate: 2,
      }),
    ).rejects.toThrow(ConflictException);

    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        lockedFxRate: 1.31,
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(req, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('event: state');

    const deleted = await controller.remove(req, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usage = await controller.usage(req);
    expect(usage.totalUnits).toBe(2);
    expect(usage.totalEvents).toBe(3);
  });

  it('requires explicit reopen and preserves the original allocation after repricing', async () => {
    const req = makeAuthReq('ws-reopen', 'operator');
    const created = await controller.create(
      req,
      {
        dealId: 'a',
        sourceCurrency: 'EUR',
        amountSource: 1,
        lockedFxRate: 1.005,
        fxRateDate: '2026-01-01',
        splits: [{ repId: 'first', role: 'AE', creditPct: 100 }],
      },
      'fx-reopen',
    );
    const id = created.record.id;
    await controller.update(req, id, {
      expectedVersion: 1,
      status: 'COMPLETED',
    });
    await controller.update(req, id, {
      expectedVersion: 2,
      reopen: true,
      status: 'ACTIVE',
    });
    await store.datedRate(
      'ws-reopen',
      {
        sourceCurrency: 'EUR',
        baseCurrency: 'USD',
        fxRateDate: '2026-01-02',
        fxRateSource: 'ECB',
      },
      1.2,
    );
    const again = await controller.update(req, id, {
      expectedVersion: 3,
      status: 'COMPLETED',
      lockedFxRate: 1.2,
      fxRateDate: '2026-01-02',
      fxRateSource: 'ECB',
    });
    expect(again.record.payloadJson.closeRevisions).toMatchObject([
      { normalizedBaseCents: 101 },
      { normalizedBaseCents: 120 },
    ]);
  });
  it('enforces fail-closed auth (401), RBAC (403), cross-tenant isolation (404), and per-tenant degraded fallback', async () => {
    await expect(
      controller.list({
        headers: { 'x-tenant-id': 'ws-alpha', 'x-actor-id': 'attacker' },
      }),
    ).rejects.toThrow(UnauthorizedException);

    const viewerReq = makeAuthReq('ws-alpha', 'user-viewer-1', ['viewer']);
    await expect(
      controller.create(
        viewerReq,
        {
          dealId: 'deal-blocked',
          sourceCurrency: 'USD',
          baseCurrency: 'USD',
          amountSource: 1000,
          lockedFxRate: 1,
          fxRateDate: '2026-12-18',
          splits: [{ repId: 'ae-1', role: 'AE', creditPct: 100 }],
        },
        'idem-viewer-f47',
      ),
    ).rejects.toThrow(ForbiddenException);

    const alphaReq = makeAuthReq('ws-alpha', 'user-op-1');
    const betaReq = makeAuthReq('ws-beta', 'user-op-2');
    await controller.setDegradedMode(alphaReq, { degraded: true });

    const degradedRes = await controller.create(
      alphaReq,
      {
        dealId: 'deal-degraded',
        sourceCurrency: 'EUR',
        baseCurrency: 'USD',
        amountSource: 5000,
        lockedFxRate: 1.08,
        fxRateDate: '2026-12-18',
        splits: [{ repId: 'ae-1', role: 'AE', creditPct: 100 }],
      },
      'idem-degraded-f47',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);

    await expect(
      controller.getOne(betaReq, degradedRes.record.id),
    ).rejects.toThrow(NotFoundException);

    const betaRes = await controller.create(
      betaReq,
      {
        dealId: 'deal-beta',
        sourceCurrency: 'USD',
        baseCurrency: 'USD',
        amountSource: 2500,
        lockedFxRate: 1,
        fxRateDate: '2026-12-18',
        splits: [{ repId: 'ae-2', role: 'AE', creditPct: 100 }],
      },
      'idem-beta-f47',
    );
    expect(betaRes.record.status).toBe('ACTIVE');
    expect('fallback' in betaRes).toBe(false);
  });
});

it('requires the correct date, pair, origin and decimal precision from the provider', () => {
  const key = {
    sourceCurrency: 'GBP',
    baseCurrency: 'USD',
    fxRateDate: '2026-12-18',
    fxRateSource: 'ECB' as const,
  };
  const quote = { ...key, lockedFxRate: 1.275 };
  expect(validateFeedRate(key, quote)).toBe(1.275);
  for (const wrong of [
    { fxRateDate: '2026-12-17' },
    { fxRateSource: 'FED' },
    { baseCurrency: 'CAD' },
    { sourceCurrency: 'EUR' },
    { lockedFxRate: 0 },
    { lockedFxRate: 1e-9 },
  ]) {
    expect(() => validateFeedRate(key, { ...quote, ...wrong })).toThrow();
  }
});

it('uses a matching backup quote and fails closed if both feeds are invalid', async () => {
  const key = {
    fxRateSource: 'ECB' as const,
    sourceCurrency: 'GBP',
    baseCurrency: 'USD',
    fxRateDate: '2026-12-18',
  };
  const hosts: string[] = [];
  const rate = await fetchDatedRate(
    key,
    ['https://primary.example', 'https://backup.example'],
    async (url, options) => {
      hosts.push(url.hostname);
      expect(options.redirect).toBe('error');
      expect(Object.fromEntries(url.searchParams)).toEqual(key);
      return Response.json({
        ...key,
        fxRateDate: hosts.length === 1 ? '2025-12-18' : key.fxRateDate,
        lockedFxRate: 1.25,
      });
    },
  );
  expect(hosts).toEqual(['primary.example', 'backup.example']);
  expect(rate).toBe(1.25);
  await expect(
    fetchDatedRate(key, ['http://127.0.0.1', 'invalid']),
  ).rejects.toMatchObject({ status: 503 });
});
