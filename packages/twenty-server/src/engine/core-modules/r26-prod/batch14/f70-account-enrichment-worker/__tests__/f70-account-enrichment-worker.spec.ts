import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { type Repository } from 'typeorm';

import {
  type R26Batch14CheckpointEntity,
  type R26Batch14UsageLedgerEntity,
  type R26F70AccountEnrichmentWorkerStateEntity,
} from 'src/engine/core-modules/r26-prod/batch14/entities/r26-batch14.entities';
import { R26F70AccountEnrichmentWorkerController } from 'src/engine/core-modules/r26-prod/batch14/f70-account-enrichment-worker/f70-account-enrichment-worker.controller';
import {
  F70_ALIAS_ROUTE,
  F70_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch14/f70-account-enrichment-worker/f70-account-enrichment-worker.schema';
import { R26F70AccountEnrichmentWorkerService } from 'src/engine/core-modules/r26-prod/batch14/f70-account-enrichment-worker/f70-account-enrichment-worker.service';
import { TypeOrmR26Batch14StateRepository } from 'src/engine/core-modules/r26-prod/batch14/repositories/r26-batch14-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SIGNING_SECRET = 'r26-batch14-f70-test-secret-0123456789abcdef';

function createMockTypeOrmRepo<T extends { id: string }>() {
  const rows: T[] = [];
  const matchesWhere = (row: T, where: Record<string, unknown>) =>
    Object.entries(where).every(
      ([k, v]) => (row as Record<string, unknown>)[k] === v,
    );

  const repo = {
    create: jest.fn((partial: Partial<T>) => ({
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...partial,
    })) as unknown as Repository<T>['create'],
    save: jest.fn(async (entity: T) => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = { ...entity, updatedAt: new Date() } as T;
        return rows[idx];
      }
      rows.push(entity);
      return entity;
    }) as unknown as Repository<T>['save'],
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return rows.find((r) => matchesWhere(r, where)) ?? null;
    }) as unknown as Repository<T>['findOne'],
    find: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return rows.filter((r) => matchesWhere(r, where));
    }) as unknown as Repository<T>['find'],
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        partial: Partial<T>,
      ): Promise<{ affected: number }> => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          if (matchesWhere(rows[i], where)) {
            rows[i] = { ...rows[i], ...partial, updatedAt: new Date() } as T;
            affected += 1;
          }
        }
        return { affected };
      },
    ) as unknown as Repository<T>['update'],
    delete: jest.fn(async (where: Record<string, unknown>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matchesWhere(rows[i], where)) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }) as unknown as Repository<T>['delete'],
  };

  return { repo: repo as unknown as Repository<T>, rows };
}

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

const VALID_ENRICHMENT_PAYLOAD = {
  accountId: 'acct-initech-01',
  companyDomain: 'https://www.Initech.io/about',
  companyLegalName: 'Initech Systems Inc.',
  publicBusinessDataOnly: true as const,
  ttlDays: 30,
  evaluatedAtIso: '2026-12-19T12:00:00.000Z',
  lastRefreshedAtIso: '2026-11-01T12:00:00.000Z',
  requiredFirmographicFields: [
    'industry',
    'employeeCount',
    'annualRevenueUsd',
    'headquartersCountry',
    'techStack',
    'filingTicker',
  ],
  signals: [
    {
      source: 'SEC_EDGAR_10K',
      observedAtIso: '2026-12-18T00:00:00.000Z',
      fieldKey: 'industry',
      value: 'Enterprise SaaS',
      confidence: 0.96,
      sourceUrl: 'https://www.sec.gov/edgar/initech-10k',
    },
    {
      source: 'SEC_EDGAR_10K',
      observedAtIso: '2026-12-18T00:00:00.000Z',
      fieldKey: 'employeeCount',
      value: 1450,
      confidence: 0.95,
    },
    {
      source: 'SEC_EDGAR_10K',
      observedAtIso: '2026-12-18T00:00:00.000Z',
      fieldKey: 'annualRevenueUsd',
      value: 185000000,
      confidence: 0.98,
    },
    {
      source: 'R15_PUBLIC_CRAWL',
      observedAtIso: '2026-12-19T08:00:00.000Z',
      fieldKey: 'headquartersCountry',
      value: 'US',
      confidence: 0.92,
    },
    {
      source: 'PUBLIC_DNS_TECH_STACK',
      observedAtIso: '2026-12-19T09:00:00.000Z',
      fieldKey: 'techStack',
      value: 'PostgreSQL,Snowflake,Kubernetes',
      confidence: 0.91,
    },
    {
      source: 'R24_FILING_INDEX',
      observedAtIso: '2026-12-18T12:00:00.000Z',
      fieldKey: 'filingTicker',
      value: 'INIT',
      confidence: 0.99,
    },
  ],
};

describe('R26-F70 Autonomous Web/Filing Account Enrichment Worker', () => {
  let controller: R26F70AccountEnrichmentWorkerController;
  let f70Mock: ReturnType<
    typeof createMockTypeOrmRepo<R26F70AccountEnrichmentWorkerStateEntity>
  >;
  let ledgerMock: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch14UsageLedgerEntity>
  >;
  let ckptMock: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch14CheckpointEntity>
  >;

  beforeEach(() => {
    process.env.R26_SIGNING_SECRET = TEST_SIGNING_SECRET;
    process.env.R26_ENCRYPTION_KEY = TEST_SIGNING_SECRET;
    const envService = new R26ProdEnvService();
    const authGuard = new R26ProdAuthGuard(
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

    f70Mock = createMockTypeOrmRepo<R26F70AccountEnrichmentWorkerStateEntity>();
    ledgerMock = createMockTypeOrmRepo<R26Batch14UsageLedgerEntity>();
    ckptMock = createMockTypeOrmRepo<R26Batch14CheckpointEntity>();
    const noopRepo = createMockTypeOrmRepo<{ id: string }>().repo;

    const stateRepo = new TypeOrmR26Batch14StateRepository(
      noopRepo as never,
      noopRepo as never,
      noopRepo as never,
      noopRepo as never,
      f70Mock.repo,
      ledgerMock.repo,
      ckptMock.repo,
    );

    const service = new R26F70AccountEnrichmentWorkerService(
      stateRepo,
      envService,
    );
    controller = new R26F70AccountEnrichmentWorkerController(
      authGuard,
      service,
    );
  });

  it('registers both primary roadmap slug and alias routes', () => {
    const routes = Reflect.getMetadata(
      PATH_METADATA,
      R26F70AccountEnrichmentWorkerController,
    );
    expect(routes).toEqual([F70_PRIMARY_ROUTE, F70_ALIAS_ROUTE]);
  });

  it('computes 100% firmographic fill rate, 30-day TTL staleness detection, and CloudEvent', async () => {
    const req = buildAuthRequest('tenant-alpha', 'actor-1', ['member']);
    const result = await controller.create(
      req,
      VALID_ENRICHMENT_PAYLOAD,
      'idem-f70-create-01',
    );
    expect('enrichment' in result).toBe(true);
    if ('enrichment' in result) {
      expect(result.replayed).toBe(false);
      expect(result.enrichment.normalizedDomain).toBe('initech.io');
      expect(result.enrichment.domainFillRatePct).toBe(100);
      expect(result.enrichment.meets90PctFillRateTarget).toBe(true);
      expect(result.enrichment.isStaleRequiringRefresh).toBe(true);
      expect(result.enrichment.publicBusinessDataOnly).toBe(true);
      expect(result.cloudEvent.type).toBe(
        'com.meridian.r26.autonomous_web_filing_account_enrichment_worker.v1',
      );
      expect(f70Mock.repo.save).toHaveBeenCalledTimes(1);
    }
  });

  it('rejects personal PII fields (public business data only)', async () => {
    const req = buildAuthRequest('tenant-alpha', 'actor-1', ['member']);
    await expect(
      controller.create(
        req,
        {
          ...VALID_ENRICHMENT_PAYLOAD,
          signals: [
            ...VALID_ENRICHMENT_PAYLOAD.signals,
            {
              source: 'R15_PUBLIC_CRAWL',
              observedAtIso: '2026-12-19T10:00:00.000Z',
              fieldKey: 'personal_email',
              value: 'ceo@gmail.com',
              confidence: 0.9,
            },
          ],
        },
        'idem-f70-pii-block',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('supports idempotency conflict, TTL forceRefresh optimistic update, SSE stream, cascading delete, and immutable usage ledger', async () => {
    const memberReq = buildAuthRequest('tenant-alpha', 'actor-1', ['member']);
    const operatorReq = buildAuthRequest('tenant-alpha', 'actor-op', [
      'operator',
    ]);
    const otherTenantReq = buildAuthRequest('tenant-beta', 'actor-2', [
      'viewer',
    ]);

    const created = await controller.create(
      memberReq,
      VALID_ENRICHMENT_PAYLOAD,
      'idem-f70-life',
    );
    if (!('record' in created)) {
      throw new Error('Expected created record');
    }

    // Idempotency payload conflict
    await expect(
      controller.create(
        memberReq,
        { ...VALID_ENRICHMENT_PAYLOAD, companyLegalName: 'Other Corp' },
        'idem-f70-life',
      ),
    ).rejects.toThrow(ConflictException);

    // Tenant isolation
    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    // Force TTL refresh via optimistic update
    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      forceRefresh: true,
      status: 'COMPLETED',
    });
    expect(updated.record.version).toBe(2);
    expect(updated.enrichment.isStaleRequiringRefresh).toBe(false);

    // Stale version conflict -> 409
    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 1,
        status: 'ACTIVE',
      }),
    ).rejects.toThrow(ConflictException);

    // SSE stream
    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: account_enrichment_checkpoint');
    expect(sse).toContain('ENRICHMENT_COMPLETED');
    expect(sse).toContain('TTL_REFRESHED');

    // Cascading delete + immutable usage ledger (6 signals on create + 1 on update = 7 units)
    const deleted = await controller.remove(operatorReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);
    expect(ckptMock.rows).toHaveLength(0);

    const usage = await controller.usage(memberReq);
    expect(usage.totalUnits).toBe(7);
    expect(usage.totalEvents).toBe(3);
  });

  it('enforces fail-closed auth, RBAC, and tenant-scoped degraded mode', async () => {
    const viewerReq = buildAuthRequest('tenant-alpha', 'actor-v', ['viewer']);
    const memberReq = buildAuthRequest('tenant-alpha', 'actor-m', ['member']);
    const operatorReq = buildAuthRequest('tenant-alpha', 'actor-o', [
      'operator',
    ]);

    await expect(
      controller.create(
        { headers: {} },
        VALID_ENRICHMENT_PAYLOAD,
        'idem-f70-unauth',
      ),
    ).rejects.toThrow(UnauthorizedException);

    await expect(
      controller.setDegradedMode(viewerReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);

    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      VALID_ENRICHMENT_PAYLOAD,
      'idem-f70-degraded',
    );
    expect(
      'degraded_fallback_used' in degraded && degraded.degraded_fallback_used,
    ).toBe(true);
  });
});
