import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type Repository } from 'typeorm';

import {
  type R26Batch10CheckpointEntity,
  type R26Batch10UsageLedgerEntity,
  type R26F46TerritoryQuotaLedgerStateEntity,
  type R26F47FxSplitCreditStateEntity,
  type R26F48PipelineSlippageWaterfallStateEntity,
  type R26F49RenewalCohortEngineStateEntity,
  type R26F50CallMeddpiccPopulatorStateEntity,
} from 'src/engine/core-modules/r26-prod/batch10/entities/r26-batch10.entities';
import {
  R26F49RenewalCohortEngineController,
  type R26F49AuthenticatedRequest,
} from 'src/engine/core-modules/r26-prod/batch10/f49-renewal-cohort-engine/f49-renewal-cohort-engine.controller';
import {
  computeCohortRetention,
  R26_F49_EVENT_TYPE,
  R26_F49_FEATURE_CODE,
  R26F49RenewalCohortEngineService,
} from 'src/engine/core-modules/r26-prod/batch10/f49-renewal-cohort-engine/f49-renewal-cohort-engine.service';
import { TypeOrmR26Batch10StateRepository } from 'src/engine/core-modules/r26-prod/batch10/repositories/r26-batch10-state.repository';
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

const TEST_SIGNING_SECRET = 'r26-f49-test-signing-secret-minimum-32-chars-ok';

const TENANT_A_OPERATOR: R26AuthenticatedPrincipal = {
  tenantId: 'tenant-alpha',
  actorId: 'user-alice',
  roles: ['operator'],
  authMethod: 'bearer_token',
};

const TENANT_B_OPERATOR: R26AuthenticatedPrincipal = {
  tenantId: 'tenant-beta',
  actorId: 'user-bob',
  roles: ['operator'],
  authMethod: 'bearer_token',
};

function makeEnvService(): R26ProdEnvService {
  return new R26ProdEnvService({
    get: (key: string) => {
      if (key === 'R26_SIGNING_SECRET' || key === 'APP_SECRET') {
        return TEST_SIGNING_SECRET;
      }
      return undefined;
    },
  });
}

function makeSignedRequest(
  userId: string,
  workspaceId: string,
  roles: Array<'viewer' | 'member' | 'operator' | 'admin'>,
): R26F49AuthenticatedRequest {
  const token = signR26Token(
    {
      sub: userId,
      workspaceId,
      roles,
      iss: 'rj-twenty-salesforce',
      aud: 'meridian-r26-api',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    TEST_SIGNING_SECRET,
  );
  return {
    headers: {
      authorization: `Bearer ${token}`,
    },
  };
}

describe('R26-F49 Multi-Year Renewal, Expansion & Contraction Cohort Engine', () => {
  let checkpointRepo: MockTypeOrmRepo<R26Batch10CheckpointEntity>;
  let stateRepo: TypeOrmR26Batch10StateRepository;
  let envService: R26ProdEnvService;
  let service: R26F49RenewalCohortEngineService;
  let authGuard: R26ProdAuthGuard;
  let controller: R26F49RenewalCohortEngineController;

  beforeEach(() => {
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
    checkpointRepo = createMockTypeOrmRepo<R26Batch10CheckpointEntity>();

    stateRepo = new TypeOrmR26Batch10StateRepository(
      f46Repo as unknown as Repository<R26F46TerritoryQuotaLedgerStateEntity>,
      f47Repo as unknown as Repository<R26F47FxSplitCreditStateEntity>,
      f48Repo as unknown as Repository<R26F48PipelineSlippageWaterfallStateEntity>,
      f49Repo as unknown as Repository<R26F49RenewalCohortEngineStateEntity>,
      f50Repo as unknown as Repository<R26F50CallMeddpiccPopulatorStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch10UsageLedgerEntity>,
      checkpointRepo as unknown as Repository<R26Batch10CheckpointEntity>,
    );

    envService = makeEnvService();
    service = new R26F49RenewalCohortEngineService(stateRepo, envService);
    authGuard = new R26ProdAuthGuard(envService, undefined, {
      findActiveMembership: async (userId: string, workspaceId: string) => ({
        userId,
        workspaceId,
        roles: userId === 'user-viewer' ? ['viewer'] : ['operator'],
        active: true,
      }),
    });
    controller = new R26F49RenewalCohortEngineController(service, authGuard);
  });

  describe('computeCohortRetention pure function', () => {
    it('computes ending ARR, GRR, NRR, R20 parity, SHA-256 digest, and HMAC attestation', () => {
      const result = computeCohortRetention(
        {
          cohortPeriod: '2026-Q4',
          termYears: 3,
          startingArrUsd: 1_000_000,
          expansionArrUsd: 250_000,
          contractionArrUsd: 50_000,
          churnArrUsd: 50_000,
          r20LedgerArrUsd: 1_150_000,
          reconcileToleranceUsd: 0.01,
        },
        TEST_SIGNING_SECRET,
        'tenant-alpha',
      );

      expect(result.endingArrUsd).toBe(1_150_000);
      expect(result.grrPct).toBe(90);
      expect(result.nrrPct).toBe(115);
      expect(result.r20ParityVerified).toBe(true);
      expect(result.cohortDigestSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(result.hmacAttestation).toMatch(/^[a-f0-9]{64}$/);
    });

    it('throws BadRequestException when contractionArrUsd + churnArrUsd exceeds startingArrUsd', () => {
      expect(() =>
        computeCohortRetention(
          {
            cohortPeriod: '2026-Q4',
            termYears: 3,
            startingArrUsd: 100_000,
            expansionArrUsd: 0,
            contractionArrUsd: 60_000,
            churnArrUsd: 50_000,
            reconcileToleranceUsd: 0.01,
          },
          TEST_SIGNING_SECRET,
          'tenant-alpha',
        ),
      ).toThrow(BadRequestException);
    });
  });

  describe('Service lifecycle and resilience', () => {
    it('creates a cohort idempotently and emits CloudEvent 1.0', async () => {
      const payload = {
        cohortPeriod: '2026-Q4',
        termYears: 3,
        startingArrUsd: 500_000,
        expansionArrUsd: 100_000,
        contractionArrUsd: 20_000,
        churnArrUsd: 30_000,
        r20LedgerArrUsd: 550_000,
      };

      const first = await service.createCohort(
        TENANT_A_OPERATOR,
        'idem-f49-001',
        payload,
      );
      const second = await service.createCohort(
        TENANT_A_OPERATOR,
        'idem-f49-001',
        payload,
      );

      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      expect(second.record.id).toBe(first.record.id);
      expect(first.event.type).toBe(R26_F49_EVENT_TYPE);
      expect(first.retention.endingArrUsd).toBe(550_000);
      expect(first.retention.r20ParityVerified).toBe(true);

      const usage = await service.getUsage(TENANT_A_OPERATOR);
      expect(usage.featureCode).toBe(R26_F49_FEATURE_CODE);
      expect(usage.totalUnits).toBe(1);
      expect(usage.totalEvents).toBe(1);
    });

    it('returns degraded fallback envelope when tenant degraded mode is enabled', async () => {
      const toggle = service.setDegradedMode(TENANT_A_OPERATOR, {
        degraded: true,
      });
      expect(toggle.degraded).toBe(true);

      const res = await service.createCohort(
        TENANT_A_OPERATOR,
        'idem-f49-degraded',
        {
          cohortPeriod: '2026-Q3',
          startingArrUsd: 200_000,
        },
      );

      expect(res.record.status).toBe('DEGRADED');
      expect('fallback' in res && res.fallback?.degraded_fallback_used).toBe(
        true,
      );
    });

    it('supports optimistic PATCH, SSE streaming, tenant isolation, and cascading DELETE', async () => {
      const created = await service.createCohort(
        TENANT_A_OPERATOR,
        'idem-f49-lifecycle',
        {
          cohortPeriod: '2026-Q4',
          startingArrUsd: 400_000,
          expansionArrUsd: 50_000,
        },
      );

      const updated = await service.updateCohort(
        TENANT_A_OPERATOR,
        created.record.id,
        {
          expectedVersion: 1,
          expansionArrUsd: 100_000,
          status: 'COMPLETED',
        },
      );
      expect(updated.record.version).toBe(2);
      expect(updated.retention.endingArrUsd).toBe(500_000);

      await expect(
        service.updateCohort(TENANT_A_OPERATOR, created.record.id, {
          expectedVersion: 1,
          expansionArrUsd: 120_000,
        }),
      ).rejects.toThrow(ConflictException);

      await expect(
        service.getCohortById(TENANT_B_OPERATOR, created.record.id),
      ).rejects.toThrow(NotFoundException);

      const sse = await service.streamCohortEvents(
        TENANT_A_OPERATOR,
        created.record.id,
      );
      expect(sse).toContain('event: cohort.checkpoint\n');
      expect(sse).toContain('event: cohort.summary\n');
      expect(sse).toContain('event: done\n');

      const deleted = await service.deleteCohort(
        TENANT_A_OPERATOR,
        created.record.id,
      );
      expect(deleted.deleted).toBe(true);
      expect(deleted.checkpointsRemoved).toBe(2);
      expect(checkpointRepo.rows.length).toBe(0);
    });
  });

  describe('Controller validation and RBAC', () => {
    it('rejects missing or short Idempotency-Key header on POST /', async () => {
      const req = makeSignedRequest('user-alice', 'tenant-alpha', ['operator']);
      await expect(
        controller.createCohort(req, 'ab', {
          cohortPeriod: '2026-Q4',
          startingArrUsd: 100_000,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects viewer role on member/operator routes with ForbiddenException', async () => {
      const viewerReq = makeSignedRequest('user-viewer', 'tenant-alpha', [
        'viewer',
      ]);

      await expect(
        controller.createCohort(viewerReq, 'idem-viewer-1', {
          cohortPeriod: '2026-Q4',
          startingArrUsd: 100_000,
        }),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        controller.setDegradedMode(viewerReq, { degraded: true }),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        controller.deleteCohort(viewerReq, randomUUID()),
      ).rejects.toThrow(ForbiddenException);
    });

    it('creates, lists, and fetches usage via controller with valid operator token', async () => {
      const req = makeSignedRequest('user-alice', 'tenant-alpha', ['operator']);
      const created = await controller.createCohort(req, 'idem-ctrl-001', {
        cohortPeriod: '2026-Q4',
        startingArrUsd: 300_000,
        expansionArrUsd: 60_000,
      });
      expect(created.record.tenantId).toBe('tenant-alpha');

      const listed = await controller.listCohorts(req, '10');
      expect(listed.count).toBe(1);

      const usage = await controller.getUsage(req);
      expect(usage.totalUnits).toBe(1);
    });
  });
});
