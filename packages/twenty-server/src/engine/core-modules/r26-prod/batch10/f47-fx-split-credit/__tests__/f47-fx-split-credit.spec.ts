import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import { verifyHmacSha256 } from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type R26Batch10CheckpointEntity,
  type R26Batch10UsageLedgerEntity,
  type R26F46TerritoryQuotaLedgerStateEntity,
  type R26F47FxSplitCreditStateEntity,
  type R26F48PipelineSlippageWaterfallStateEntity,
  type R26F49RenewalCohortEngineStateEntity,
  type R26F50CallMeddpiccPopulatorStateEntity,
} from 'src/engine/core-modules/r26-prod/batch10/entities/r26-batch10.entities';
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

function createMockTypeOrmRepo<T extends { id: string }>() {
  const rows: T[] = [];
  const matchesWhere = (row: T, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(
      ([k, v]) => (row as Record<string, unknown>)[k] === v,
    );

  return {
    rows,
    create: jest.fn((data: Partial<T>) => ({
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entity: T) => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = { ...entity };
      } else {
        rows.push({ ...entity });
      }
      return entity;
    }),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return rows.find((r) => matchesWhere(r, where)) ?? null;
    }),
    find: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return rows.filter((r) => matchesWhere(r, where));
    }),
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        patch: Partial<T>,
      ): Promise<{ affected: number }> => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          if (matchesWhere(rows[i], where)) {
            rows[i] = { ...rows[i], ...patch, updatedAt: new Date() };
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(
      async (where: Record<string, unknown>): Promise<{ affected: number }> => {
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (matchesWhere(rows[i], where)) {
            rows.splice(i, 1);
          }
        }
        return { affected: before - rows.length };
      },
    ),
  };
}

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

    const f46Repo =
      createMockTypeOrmRepo<R26F46TerritoryQuotaLedgerStateEntity>();
    const f47Repo = createMockTypeOrmRepo<R26F47FxSplitCreditStateEntity>();
    const f48Repo =
      createMockTypeOrmRepo<R26F48PipelineSlippageWaterfallStateEntity>();
    const f49Repo =
      createMockTypeOrmRepo<R26F49RenewalCohortEngineStateEntity>();
    const f50Repo =
      createMockTypeOrmRepo<R26F50CallMeddpiccPopulatorStateEntity>();
    const ledgerRepo = createMockTypeOrmRepo<R26Batch10UsageLedgerEntity>();
    const ckptRepo = createMockTypeOrmRepo<R26Batch10CheckpointEntity>();

    store = new TypeOrmR26Batch10StateRepository(
      f46Repo as unknown as Repository<R26F46TerritoryQuotaLedgerStateEntity>,
      f47Repo as unknown as Repository<R26F47FxSplitCreditStateEntity>,
      f48Repo as unknown as Repository<R26F48PipelineSlippageWaterfallStateEntity>,
      f49Repo as unknown as Repository<R26F49RenewalCohortEngineStateEntity>,
      f50Repo as unknown as Repository<R26F50CallMeddpiccPopulatorStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch10UsageLedgerEntity>,
      ckptRepo as unknown as Repository<R26Batch10CheckpointEntity>,
    );
    service = new R26F47FxSplitCreditService(store, envService);
    controller = new R26F47FxSplitCreditController(authGuard, service);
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
      status: 'COMPLETED',
    });
    expect(updated.record.version).toBe(2);
    expect(updated.record.status).toBe('COMPLETED');
    expect(updated.attribution.normalizedBaseAmount).toBe(13000);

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
