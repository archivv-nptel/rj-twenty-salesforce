import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type Repository } from 'typeorm';

import {
  type R26Batch1CheckpointEntity,
  type R26Batch1UsageLedgerEntity,
  type R26F01TerritoryRebacStateEntity,
  type R26F02DealToCashStateEntity,
  type R26F03AccountResearchStateEntity,
  type R26F04EmailEdgeSyncStateEntity,
  type R26F05RevenueForecastStateEntity,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26F05RevenueForecastController,
  type R26AuthenticatedRequest,
} from 'src/engine/core-modules/r26-prod/batch1/f05-revenue-forecasting/f05-revenue-forecasting.controller';
import {
  R26F05RevenueForecastService,
  R26_F05_CLOUD_EVENT_TYPE,
} from 'src/engine/core-modules/r26-prod/batch1/f05-revenue-forecasting/f05-revenue-forecasting.service';
import { TypeOrmR26Batch1StateRepository } from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import { R26TenantResilienceGuard } from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthenticatedPrincipal,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

type AnyRecord = Record<string, unknown>;

interface MockTypeOrmRepo<T extends { id: string }> {
  rows: T[];
  create: (partial: Partial<T>) => T;
  save: (entity: T) => Promise<T>;
  findOne: (options: { where: Partial<T> }) => Promise<T | null>;
  find: (options?: {
    where?: Partial<T>;
    order?: Record<string, 'ASC' | 'DESC'>;
    take?: number;
  }) => Promise<T[]>;
  update: (
    criteria: Partial<T>,
    partial: Partial<T>,
  ) => Promise<{ affected: number }>;
  delete: (criteria: Partial<T>) => Promise<{ affected: number }>;
}

function matchesWhere<T extends AnyRecord>(
  row: T,
  where?: Partial<T>,
): boolean {
  if (!where) {
    return true;
  }
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

function createMockTypeOrmRepo<T extends { id: string }>(): MockTypeOrmRepo<T> {
  const rows: T[] = [];
  return {
    rows,
    create(partial: Partial<T>): T {
      const now = new Date();
      return {
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
        recordedAt: now,
        ...partial,
      } as unknown as T;
    },
    async save(entity: T): Promise<T> {
      const idx = rows.findIndex((r) => r.id === entity.id);
      const stored = { ...entity };
      if (idx >= 0) {
        rows[idx] = stored;
      } else {
        rows.push(stored);
      }
      return { ...stored };
    },
    async findOne(options: { where: Partial<T> }): Promise<T | null> {
      const found = rows.find((r) =>
        matchesWhere(r as unknown as AnyRecord, options.where as AnyRecord),
      );
      return found ? { ...found } : null;
    },
    async find(options?: {
      where?: Partial<T>;
      order?: Record<string, 'ASC' | 'DESC'>;
      take?: number;
    }): Promise<T[]> {
      let filtered = rows
        .filter((r) =>
          matchesWhere(r as unknown as AnyRecord, options?.where as AnyRecord),
        )
        .map((r) => ({ ...r }));

      if (options?.order) {
        const [field, dir] = Object.entries(options.order)[0];
        filtered.sort((a, b) => {
          const av = (a as unknown as AnyRecord)[field];
          const bv = (b as unknown as AnyRecord)[field];
          const aNum = av instanceof Date ? av.getTime() : Number(av ?? 0);
          const bNum = bv instanceof Date ? bv.getTime() : Number(bv ?? 0);
          return dir === 'ASC' ? aNum - bNum : bNum - aNum;
        });
      }

      if (options?.take !== undefined) {
        filtered = filtered.slice(0, options.take);
      }
      return filtered;
    },
    async update(
      criteria: Partial<T>,
      partial: Partial<T>,
    ): Promise<{ affected: number }> {
      let affected = 0;
      for (let i = 0; i < rows.length; i += 1) {
        if (
          matchesWhere(rows[i] as unknown as AnyRecord, criteria as AnyRecord)
        ) {
          rows[i] = {
            ...rows[i],
            ...partial,
            updatedAt: new Date(),
          };
          affected += 1;
        }
      }
      return { affected };
    },
    async delete(criteria: Partial<T>): Promise<{ affected: number }> {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (
          matchesWhere(rows[i] as unknown as AnyRecord, criteria as AnyRecord)
        ) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    },
  };
}

const TEST_SIGNING_SECRET = 'r26-f05-test-signing-secret-minimum-32-chars-ok';

const TENANT_A_PRINCIPAL: R26AuthenticatedPrincipal = {
  tenantId: 'tenant-alpha',
  actorId: 'user-alice',
  roles: ['operator'],
  authMethod: 'bearer_token',
};

const TENANT_B_PRINCIPAL: R26AuthenticatedPrincipal = {
  tenantId: 'tenant-beta',
  actorId: 'user-bob',
  roles: ['operator'],
  authMethod: 'bearer_token',
};

function buildValidForecastPayload(overrides?: Record<string, unknown>) {
  return {
    fiscalQuarter: 'Q4-2026',
    pipelineDeals: [
      {
        dealId: 'deal-101',
        amountCents: 100_000,
        winProbability: 0.9,
        stage: 'COMMIT',
      },
      {
        dealId: 'deal-102',
        amountCents: 200_000,
        winProbability: 0.6,
        stage: 'NEGOTIATION',
      },
      {
        dealId: 'deal-103',
        amountCents: 50_000,
        winProbability: 0.2,
        stage: 'DISCOVERY',
      },
    ],
    ruleNodes: ['ingest', 'normalize', 'weight', 'govern'],
    ruleEdges: [
      { from: 'ingest', to: 'normalize' },
      { from: 'normalize', to: 'weight' },
      { from: 'weight', to: 'govern' },
    ],
    governanceCeilingCents: 500_000,
    idempotencyKey: 'idem-q4-2026-001',
    ...overrides,
  };
}

describe('R26-F05 AI Revenue Forecasting & Pipeline BI', () => {
  let checkpointRepo: MockTypeOrmRepo<R26Batch1CheckpointEntity>;
  let stateRepo: TypeOrmR26Batch1StateRepository;
  let resilienceGuard: R26TenantResilienceGuard;
  let service: R26F05RevenueForecastService;
  let authGuard: R26ProdAuthGuard;
  let controller: R26F05RevenueForecastController;

  beforeEach(() => {
    const f01Repo = createMockTypeOrmRepo<R26F01TerritoryRebacStateEntity>();
    const f02Repo = createMockTypeOrmRepo<R26F02DealToCashStateEntity>();
    const f03Repo = createMockTypeOrmRepo<R26F03AccountResearchStateEntity>();
    const f04Repo = createMockTypeOrmRepo<R26F04EmailEdgeSyncStateEntity>();
    const f05Repo = createMockTypeOrmRepo<R26F05RevenueForecastStateEntity>();
    const ledgerRepo = createMockTypeOrmRepo<R26Batch1UsageLedgerEntity>();
    checkpointRepo = createMockTypeOrmRepo<R26Batch1CheckpointEntity>();

    stateRepo = new TypeOrmR26Batch1StateRepository(
      f01Repo as unknown as Repository<R26F01TerritoryRebacStateEntity>,
      f02Repo as unknown as Repository<R26F02DealToCashStateEntity>,
      f03Repo as unknown as Repository<R26F03AccountResearchStateEntity>,
      f04Repo as unknown as Repository<R26F04EmailEdgeSyncStateEntity>,
      f05Repo as unknown as Repository<R26F05RevenueForecastStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch1UsageLedgerEntity>,
      checkpointRepo as unknown as Repository<R26Batch1CheckpointEntity>,
    );

    resilienceGuard = new R26TenantResilienceGuard(5, 30_000, 120, 20);
    service = new R26F05RevenueForecastService(stateRepo, resilienceGuard);

    const envService = new R26ProdEnvService({
      get: (key: string) => {
        if (key === 'R26_SIGNING_SECRET' || key === 'APP_SECRET') {
          return TEST_SIGNING_SECRET;
        }
        return undefined;
      },
    });
    authGuard = new R26ProdAuthGuard(envService, undefined, {
      findActiveMembership: async (userId: string, workspaceId: string) => ({
        userId,
        workspaceId,
        roles: ['operator'],
        active: true,
      }),
    });
    controller = new R26F05RevenueForecastController(service, authGuard);
  });

  describe('Positive flows', () => {
    it('creates a forecast with acyclic DAG rules, computes weighted pipeline metrics, and emits CloudEvent 1.0', async () => {
      const result = await service.createForecast(
        TENANT_A_PRINCIPAL,
        buildValidForecastPayload(),
      );

      expect(result.replayed).toBe(false);
      expect(result.checkpointId).toBeTruthy();
      expect(result.record.version).toBe(1);
      expect(result.record.status).toBe('ACTIVE');
      expect(result.degradedFallbackUsed).toBe(false);
      expect(result.latencyMs).toBeGreaterThan(0);

      expect(result.forecast.topologicalRuleOrder).toEqual([
        'ingest',
        'normalize',
        'weight',
        'govern',
      ]);
      // deal-101: 100000*0.9=90000, deal-102: 200000*0.6=120000, deal-103: 50000*0.2=10000 -> 220000
      expect(result.forecast.metrics.weightedPipelineCents).toBe(220_000);
      expect(result.forecast.metrics.commitCents).toBe(100_000);
      expect(result.forecast.metrics.bestCaseCents).toBe(300_000);
      expect(result.forecast.metrics.varianceRatio).toBe(0.6667);
      expect(result.forecast.metrics.governanceBoundaryBreached).toBe(false);

      expect(result.cloudEvent.specversion).toBe('1.0');
      expect(result.cloudEvent.type).toBe(R26_F05_CLOUD_EVENT_TYPE);
      expect(result.cloudEvent.subject).toContain(TENANT_A_PRINCIPAL.tenantId);

      const verification = await service.verifyAuditChain(
        TENANT_A_PRINCIPAL.tenantId,
        result.record.id,
      );
      expect(verification.valid).toBe(true);
      expect(verification.checkpointsVerified).toBe(1);
      expect(verification.brokenAtSequence).toBeNull();
    });

    it('flags governanceBoundaryBreached fail-closed when weightedPipelineCents exceeds governanceCeilingCents', async () => {
      const result = await service.createForecast(
        TENANT_A_PRINCIPAL,
        buildValidForecastPayload({
          governanceCeilingCents: 150_000,
          idempotencyKey: 'idem-ceiling-breach',
        }),
      );

      expect(result.forecast.metrics.weightedPipelineCents).toBe(220_000);
      expect(result.forecast.metrics.governanceBoundaryBreached).toBe(true);
    });

    it('replays idempotently on duplicate (tenantId, idempotencyKey) without double-charging usage', async () => {
      const first = await service.createForecast(
        TENANT_A_PRINCIPAL,
        buildValidForecastPayload({ idempotencyKey: 'idem-replay-key' }),
      );
      const second = await service.createForecast(
        TENANT_A_PRINCIPAL,
        buildValidForecastPayload({ idempotencyKey: 'idem-replay-key' }),
      );

      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      expect(second.record.id).toBe(first.record.id);

      const usage = await service.getUsageSummary(TENANT_A_PRINCIPAL.tenantId);
      expect(usage.totalUnits).toBe(3);
      expect(usage.totalEvents).toBe(1);
    });

    it('performs optimistic PATCH incrementing version and extending the SHA-256 audit chain', async () => {
      const created = await service.createForecast(
        TENANT_A_PRINCIPAL,
        buildValidForecastPayload({ idempotencyKey: 'idem-patch-1' }),
      );

      const updated = await service.updateForecast(
        TENANT_A_PRINCIPAL,
        created.record.id,
        {
          expectedVersion: 1,
          status: 'COMPLETED',
          pipelineDeals: [
            {
              dealId: 'deal-201',
              amountCents: 400_000,
              winProbability: 0.85,
              stage: 'COMMIT',
            },
          ],
        },
      );

      expect(updated.record.version).toBe(2);
      expect(updated.record.status).toBe('COMPLETED');
      expect(updated.forecast.metrics.weightedPipelineCents).toBe(340_000);
      expect(updated.forecast.metrics.commitCents).toBe(400_000);

      const verification = await service.verifyAuditChain(
        TENANT_A_PRINCIPAL.tenantId,
        created.record.id,
      );
      expect(verification.valid).toBe(true);
      expect(verification.checkpointsVerified).toBe(2);
      expect(verification.latestDigestSha256).toBe(
        updated.record.auditChecksum,
      );
    });

    it('streams SSE progress frames in text/event-stream format', async () => {
      const created = await service.createForecast(
        TENANT_A_PRINCIPAL,
        buildValidForecastPayload({ idempotencyKey: 'idem-sse-1' }),
      );

      const ssePayload = await service.streamProgressSse(
        TENANT_A_PRINCIPAL,
        created.record.id,
      );

      expect(ssePayload).toContain('event: forecast.checkpoint\n');
      expect(ssePayload).toContain('event: forecast.summary\n');
      expect(ssePayload).toContain('event: done\n');
      expect(ssePayload).toContain(created.record.id);
    });

    it('performs cascading DELETE removing checkpoints while preserving immutable usage ledger', async () => {
      const created = await service.createForecast(
        TENANT_A_PRINCIPAL,
        buildValidForecastPayload({ idempotencyKey: 'idem-delete-1' }),
      );
      const usageBefore = await service.getUsageSummary(
        TENANT_A_PRINCIPAL.tenantId,
      );
      expect(usageBefore.totalUnits).toBe(3);

      const deleted = await service.deleteForecast(
        TENANT_A_PRINCIPAL,
        created.record.id,
      );
      expect(deleted.deleted).toBe(true);
      expect(deleted.checkpointsRemoved).toBe(1);
      expect(checkpointRepo.rows.length).toBe(0);

      const usageAfter = await service.getUsageSummary(
        TENANT_A_PRINCIPAL.tenantId,
      );
      // Immutable ledger: DELETE never refunds units and records a 0-unit DELETE event
      expect(usageAfter.totalUnits).toBe(3);
      expect(usageAfter.totalEvents).toBe(2);
    });

    it('uses [SES-2] deterministic weighted-average fallback when tenant degraded mode is enabled', async () => {
      const toggle = service.setTenantDegraded(TENANT_A_PRINCIPAL.tenantId, {
        degraded: true,
      });
      expect(toggle.degraded).toBe(true);

      const created = await service.createForecast(
        TENANT_A_PRINCIPAL,
        buildValidForecastPayload({ idempotencyKey: 'idem-degraded-1' }),
      );

      expect(created.record.status).toBe('DEGRADED');
      expect(created.degradedFallbackUsed).toBe(true);
      expect(created.fallbackEnvelope?.code).toBe('OWN16_PROVIDER_UNAVAILABLE');
      expect(created.fallbackEnvelope?.degraded_fallback_used).toBe(true);
      expect(created.forecast.metrics.computationMode).toBe(
        'DEGRADED_WEIGHTED_AVERAGE',
      );
      // total=350000, avgProb=(0.9+0.6+0.2)/3=1.7/3 -> round(350000*1.7/3)=198333
      expect(created.forecast.metrics.weightedPipelineCents).toBe(198_333);
    });

    it('derives tenantId and actorId solely from authenticated principal in controller', async () => {
      const token = signR26Token(
        {
          sub: 'user-alice',
          workspaceId: 'tenant-alpha',
          roles: ['operator'],
          iss: 'rj-twenty-salesforce',
          aud: 'meridian-r26-api',
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        TEST_SIGNING_SECRET,
      );

      const req: R26AuthenticatedRequest = {
        headers: {
          authorization: `Bearer ${token}`,
        },
      };

      const created = await controller.createForecast(
        req,
        buildValidForecastPayload({ idempotencyKey: 'idem-ctrl-1' }),
        'idem-ctrl-1',
      );
      expect(created.record.tenantId).toBe('tenant-alpha');
      expect(created.record.createdBy).toBe('user-alice');

      const listed = await controller.listForecasts(req, '10');
      expect(listed.count).toBe(1);
    });
  });

  describe('Negative flows & security invariants', () => {
    it('rejects missing or short Idempotency-Key header on POST with 400 BadRequestException', async () => {
      const token = signR26Token(
        {
          sub: 'user-alice',
          workspaceId: 'tenant-alpha',
          roles: ['operator'],
          iss: 'rj-twenty-salesforce',
          aud: 'meridian-r26-api',
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        TEST_SIGNING_SECRET,
      );

      const req: R26AuthenticatedRequest = {
        headers: {
          authorization: `Bearer ${token}`,
        },
      };

      await expect(
        controller.createForecast(req, buildValidForecastPayload()),
      ).rejects.toThrow(BadRequestException);
      await expect(
        controller.createForecast(req, buildValidForecastPayload(), 'ab'),
      ).rejects.toThrow(BadRequestException);
      await expect(
        controller.createForecast(req, buildValidForecastPayload(), '   '),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects cyclic DAG ruleEdges with 400 BadRequestException (DAG_CYCLE_DETECTED)', async () => {
      let caughtError: unknown;
      try {
        await service.createForecast(
          TENANT_A_PRINCIPAL,
          buildValidForecastPayload({
            ruleNodes: ['rule-a', 'rule-b', 'rule-c'],
            ruleEdges: [
              { from: 'rule-a', to: 'rule-b' },
              { from: 'rule-b', to: 'rule-c' },
              { from: 'rule-c', to: 'rule-a' },
            ],
            idempotencyKey: 'idem-cycle-1',
          }),
        );
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(BadRequestException);
      const response = (
        caughtError as BadRequestException
      ).getResponse() as Record<string, unknown>;
      expect(response['code']).toBe('DAG_CYCLE_DETECTED');
    });

    it('rejects invalid fiscalQuarter format with 400 BadRequestException', async () => {
      await expect(
        service.createForecast(
          TENANT_A_PRINCIPAL,
          buildValidForecastPayload({
            fiscalQuarter: 'Q5-2026',
            idempotencyKey: 'idem-bad-quarter',
          }),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects stale expectedVersion on PATCH with 409 ConflictException', async () => {
      const created = await service.createForecast(
        TENANT_A_PRINCIPAL,
        buildValidForecastPayload({ idempotencyKey: 'idem-stale-ver' }),
      );

      await service.updateForecast(TENANT_A_PRINCIPAL, created.record.id, {
        expectedVersion: 1,
        status: 'COMPLETED',
      });

      await expect(
        service.updateForecast(TENANT_A_PRINCIPAL, created.record.id, {
          expectedVersion: 1,
          status: 'ACTIVE',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('enforces tenant isolation by returning 404 on cross-tenant read, update, verify-chain, and delete', async () => {
      const created = await service.createForecast(
        TENANT_A_PRINCIPAL,
        buildValidForecastPayload({ idempotencyKey: 'idem-cross-tenant' }),
      );

      await expect(
        service.getForecastById(TENANT_B_PRINCIPAL, created.record.id),
      ).rejects.toThrow(NotFoundException);

      await expect(
        service.updateForecast(TENANT_B_PRINCIPAL, created.record.id, {
          expectedVersion: 1,
          status: 'FAILED',
        }),
      ).rejects.toThrow(NotFoundException);

      await expect(
        service.verifyAuditChain(
          TENANT_B_PRINCIPAL.tenantId,
          created.record.id,
        ),
      ).rejects.toThrow(NotFoundException);

      await expect(
        service.deleteForecast(TENANT_B_PRINCIPAL, created.record.id),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects per-tenant rate-limit burst with 429 Too Many Requests', async () => {
      const tightGuard = new R26TenantResilienceGuard(5, 30_000, 2, 0.001);
      const tightService = new R26F05RevenueForecastService(
        stateRepo,
        tightGuard,
      );

      await tightService.getUsageSummary(TENANT_A_PRINCIPAL.tenantId);
      await tightService.getUsageSummary(TENANT_A_PRINCIPAL.tenantId);

      let caughtError: unknown;
      try {
        await tightService.getUsageSummary(TENANT_A_PRINCIPAL.tenantId);
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(HttpException);
      expect((caughtError as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
    });

    it('detects tampered checkpoint digest in verifyAuditChain (valid: false)', async () => {
      const created = await service.createForecast(
        TENANT_A_PRINCIPAL,
        buildValidForecastPayload({ idempotencyKey: 'idem-tamper-1' }),
      );
      await service.updateForecast(TENANT_A_PRINCIPAL, created.record.id, {
        expectedVersion: 1,
        status: 'COMPLETED',
      });

      // Simulate out-of-band DB tampering on checkpoint sequence 1
      checkpointRepo.rows[0].digestSha256 = 'f'.repeat(64);

      const verification = await service.verifyAuditChain(
        TENANT_A_PRINCIPAL.tenantId,
        created.record.id,
      );
      expect(verification.valid).toBe(false);
      expect(verification.brokenAtSequence).toBe(2);
      expect(verification.reason).toContain('Broken SHA-256 chain link');
    });

    it('rejects spoofed x-tenant-id header mismatch with 403 ForbiddenException', async () => {
      const token = signR26Token(
        {
          sub: 'user-alice',
          workspaceId: 'tenant-alpha',
          roles: ['operator'],
          iss: 'rj-twenty-salesforce',
          aud: 'meridian-r26-api',
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        TEST_SIGNING_SECRET,
      );

      const spoofedReq: R26AuthenticatedRequest = {
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': 'tenant-evil',
        },
      };

      await expect(controller.getUsageSummary(spoofedReq)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });
});
