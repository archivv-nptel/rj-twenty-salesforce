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
import { R26F48PipelineSlippageWaterfallController } from 'src/engine/core-modules/r26-prod/batch10/f48-pipeline-slippage-waterfall/f48-pipeline-slippage-waterfall.controller';
import {
  analyzePipelineWaterfall,
  R26_F48_EVENT_TYPE,
  R26F48PipelineSlippageWaterfallService,
} from 'src/engine/core-modules/r26-prod/batch10/f48-pipeline-slippage-waterfall/f48-pipeline-slippage-waterfall.service';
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

describe('R26-F48 AI Pipeline Slippage & Waterfall Change Analyzer', () => {
  const secret = 'r26-test-signing-secret-at-least-32-chars-long-f48';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let store: TypeOrmR26Batch10StateRepository;
  let service: R26F48PipelineSlippageWaterfallService;
  let controller: R26F48PipelineSlippageWaterfallController;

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

  const basePayload = {
    fiscalQuarter: 'FY26-Q4',
    startingPipelineUsd: 1_000_000,
    createdUsd: 300_000,
    expandedUsd: 100_000,
    contractedUsd: 50_000,
    slippedUsd: 150_000,
    closedWonUsd: 200_000,
    closedLostUsd: 100_000,
    deals: [
      {
        dealId: 'deal-push-risk',
        stageAgeDays: 10,
        baselineStageDays: 20,
        closeDatePushCount: 2,
        amountUsd: 120_000,
      },
      {
        dealId: 'deal-stall-risk',
        stageAgeDays: 31,
        baselineStageDays: 20,
        closeDatePushCount: 0,
        amountUsd: 80_000,
      },
      {
        dealId: 'deal-healthy',
        stageAgeDays: 30,
        baselineStageDays: 20,
        closeDatePushCount: 1,
        amountUsd: 250_000,
      },
    ],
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
    service = new R26F48PipelineSlippageWaterfallService(store, envService);
    controller = new R26F48PipelineSlippageWaterfallController(
      authGuard,
      service,
    );
  });

  it('computes deterministic waterfall math, flags high-risk deals, verifies HMAC attestation, and replays idempotently', async () => {
    const pureResult = analyzePipelineWaterfall(
      {
        ...basePayload,
        measuredRecallPct: 86,
        minRecallPct: 80,
      },
      secret,
    );
    expect(pureResult.endingPipelineUsd).toBe(900_000);
    expect(pureResult.netChangeUsd).toBe(-100_000);
    expect(pureResult.highRiskDeals.map((d) => d.dealId)).toEqual([
      'deal-push-risk',
      'deal-stall-risk',
    ]);
    expect(pureResult.atRiskUsd).toBe(200_000);
    expect(pureResult.recallSlaMet).toBe(true);
    expect(pureResult.waterfallDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(
      verifyHmacSha256(
        secret,
        pureResult.waterfallDigestSha256,
        pureResult.attestationHmacSha256,
      ),
    ).toBe(true);

    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(req, basePayload, 'idem-f48-001');
    expect(created.replayed).toBe(false);
    expect(created.analysis.endingPipelineUsd).toBe(900_000);
    expect(created.analysis.netChangeUsd).toBe(-100_000);
    expect(created.analysis.atRiskUsd).toBe(200_000);
    expect(created.analysis.recallSlaMet).toBe(true);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(R26_F48_EVENT_TYPE);
    expect(created.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);

    const replayed = await controller.create(req, basePayload, 'idem-f48-001');
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);
  });

  it('rejects missing/short Idempotency-Key and invalid fiscalQuarter payloads with 400 BadRequestException', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    await expect(controller.create(req, basePayload, 'abc')).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      controller.create(
        req,
        { ...basePayload, fiscalQuarter: '2026-Q4' },
        'idem-bad-quarter',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('supports optimistic locking PATCH, SSE streaming, cascading DELETE, and immutable usage ledger', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(req, basePayload, 'idem-f48-002');

    const updated = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      slippedUsd: 250_000,
      measuredRecallPct: 75,
    });
    expect(updated.record.version).toBe(2);
    expect(updated.analysis.endingPipelineUsd).toBe(800_000);
    expect(updated.analysis.recallSlaMet).toBe(false);

    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        slippedUsd: 300_000,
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
      controller.create(viewerReq, basePayload, 'idem-viewer-f48'),
    ).rejects.toThrow(ForbiddenException);

    const alphaReq = makeAuthReq('ws-alpha', 'user-op-1');
    const betaReq = makeAuthReq('ws-beta', 'user-op-2');

    await controller.setDegradedMode(alphaReq, { degraded: true });
    const degradedRes = await controller.create(
      alphaReq,
      basePayload,
      'idem-alpha-degraded',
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
      basePayload,
      'idem-beta-healthy',
    );
    expect(betaRes.record.status).toBe('ACTIVE');
    expect(
      'fallback' in betaRes && betaRes.fallback?.degraded_fallback_used,
    ).toBe(false);
  });
});
