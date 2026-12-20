import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import {
  type R26Batch11CheckpointEntity,
  type R26Batch11UsageLedgerEntity,
  type R26F51BuyerCommitteeGraphStateEntity,
  type R26F52MutualActionPlanStateEntity,
  type R26F53CompetitiveWinLossStateEntity,
  type R26F54RelationshipDecayScorerStateEntity,
  type R26F55CpqQuotePricerStateEntity,
} from 'src/engine/core-modules/r26-prod/batch11/entities/r26-batch11.entities';
import { R26F51BuyerCommitteeOrgChartController } from 'src/engine/core-modules/r26-prod/batch11/f51-buyer-committee-org-chart/f51-buyer-committee-org-chart.controller';
import { F51_EVENT_TYPE } from 'src/engine/core-modules/r26-prod/batch11/f51-buyer-committee-org-chart/f51-buyer-committee-org-chart.schema';
import {
  R26F51BuyerCommitteeOrgChartService,
  validateOrgHierarchyDag,
} from 'src/engine/core-modules/r26-prod/batch11/f51-buyer-committee-org-chart/f51-buyer-committee-org-chart.service';
import { TypeOrmR26Batch11StateRepository } from 'src/engine/core-modules/r26-prod/batch11/repositories/r26-batch11-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SIGNING_SECRET = 'r26-batch11-f51-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch11-f51-encryption-key-0123456789abcde';

function createMockTypeOrmRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  const repo = {
    create: jest.fn((data: Partial<T>) => ({
      id: data.id ?? randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entity: T) => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = entity;
      } else {
        rows.push(entity);
      }
      return entity;
    }),
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      return (
        rows.find((row) =>
          Object.entries(opts.where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(
      async (opts?: { where?: Record<string, unknown>; take?: number }) => {
        const matched = rows.filter((row) =>
          Object.entries(opts?.where ?? {}).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        );
        return opts?.take ? matched.slice(0, opts.take) : matched;
      },
    ),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        partial: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (const row of rows) {
          const matches = Object.entries(criteria).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          );
          if (matches) {
            Object.assign(row, partial, { updatedAt: new Date() });
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i] as Record<string, unknown>;
        const matches = Object.entries(criteria).every(
          ([k, v]) => row[k] === v,
        );
        if (matches) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };
  return repo as unknown as Repository<T>;
}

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

describe('R26-F51 Buyer-Committee Org Chart & Champion-Risk Detector', () => {
  const origSigning = process.env.R26_SIGNING_SECRET;
  const origEncryption = process.env.R26_ENCRYPTION_KEY;
  let controller: R26F51BuyerCommitteeOrgChartController;

  beforeAll(() => {
    process.env.R26_SIGNING_SECRET = TEST_SIGNING_SECRET;
    process.env.R26_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
  });

  afterAll(() => {
    process.env.R26_SIGNING_SECRET = origSigning;
    process.env.R26_ENCRYPTION_KEY = origEncryption;
  });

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
    const repository = new TypeOrmR26Batch11StateRepository(
      createMockTypeOrmRepo<R26F51BuyerCommitteeGraphStateEntity>(),
      createMockTypeOrmRepo<R26F52MutualActionPlanStateEntity>(),
      createMockTypeOrmRepo<R26F53CompetitiveWinLossStateEntity>(),
      createMockTypeOrmRepo<R26F54RelationshipDecayScorerStateEntity>(),
      createMockTypeOrmRepo<R26F55CpqQuotePricerStateEntity>(),
      createMockTypeOrmRepo<R26Batch11UsageLedgerEntity>(),
      createMockTypeOrmRepo<R26Batch11CheckpointEntity>(),
    );
    const service = new R26F51BuyerCommitteeOrgChartService(
      repository,
      envService,
    );
    controller = new R26F51BuyerCommitteeOrgChartController(authGuard, service);
  });

  const validPayload = {
    accountId: 'acct-acme-01',
    opportunityId: 'opp-acme-2027',
    stakeholders: [
      {
        stakeholderId: 'st-cfo',
        name: 'Elena Vance',
        title: 'CFO',
        buyingRole: 'ECONOMIC_BUYER',
        engagementScore: 82,
        emailBounced: false,
        titleStaleDays: 10,
      },
      {
        stakeholderId: 'st-champ',
        name: 'Marcus Chen',
        title: 'VP RevOps',
        buyingRole: 'CHAMPION',
        engagementScore: 91,
        emailBounced: false,
        titleStaleDays: 5,
      },
      {
        stakeholderId: 'st-arch',
        name: 'Priya Nair',
        title: 'Principal Architect',
        buyingRole: 'TECHNICAL_EVALUATOR',
        engagementScore: 76,
        emailBounced: false,
        titleStaleDays: 20,
      },
    ],
    reportingEdges: [
      {
        managerStakeholderId: 'st-cfo',
        directReportStakeholderId: 'st-champ',
      },
      {
        managerStakeholderId: 'st-champ',
        directReportStakeholderId: 'st-arch',
      },
    ],
  };

  it('validates multi-threaded org graph DAG, detects champion risk on bounce, and enforces optimistic locking', async () => {
    const reqA = buildReq('tenant-a', 'user-a', ['operator']);
    const created = await controller.create(reqA, 'idem-f51-1', validPayload);
    expect(created.featureCode).toBe('R26-F51');
    expect(created.replayed).toBe(false);
    expect(created.event.type).toBe(F51_EVENT_TYPE);
    expect('manifest' in created && created.manifest?.isMultiThreaded).toBe(
      true,
    );
    expect('manifest' in created && created.manifest?.championRiskLevel).toBe(
      'LOW',
    );
    expect('manifest' in created && created.manifest?.hierarchyOrder).toEqual([
      'st-cfo',
      'st-champ',
      'st-arch',
    ]);

    const replayed = await controller.create(reqA, 'idem-f51-1', validPayload);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record?.id).toBe(created.record?.id);

    const updated = await controller.update(reqA, created.record!.id, {
      expectedVersion: 1,
      stakeholders: [
        ...validPayload.stakeholders.slice(0, 1),
        {
          ...validPayload.stakeholders[1],
          emailBounced: true,
        },
      ],
      reportingEdges: [
        {
          managerStakeholderId: 'st-cfo',
          directReportStakeholderId: 'st-champ',
        },
      ],
    });
    expect(updated.record.version).toBe(2);
    expect(updated.manifest.championRiskLevel).toBe('CRITICAL');
    expect(updated.manifest.staleOrBouncedIds).toEqual(['st-champ']);

    await expect(
      controller.update(reqA, created.record!.id, {
        expectedVersion: 1,
        status: 'ACTIVE',
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(reqA, created.record!.id);
    expect(sse).toContain('event: r26.f51.checkpoint');
    expect(sse).toContain('BUYER_COMMITTEE_UPDATED');
  });

  it('rejects circular reporting edges via Kahn DAG cycle detection', () => {
    expect(() =>
      validateOrgHierarchyDag(
        [
          {
            stakeholderId: 's1',
            name: 'A',
            title: 'VP',
            buyingRole: 'CHAMPION',
            engagementScore: 80,
            emailBounced: false,
            titleStaleDays: 0,
          },
          {
            stakeholderId: 's2',
            name: 'B',
            title: 'Dir',
            buyingRole: 'ECONOMIC_BUYER',
            engagementScore: 80,
            emailBounced: false,
            titleStaleDays: 0,
          },
        ],
        [
          { managerStakeholderId: 's1', directReportStakeholderId: 's2' },
          { managerStakeholderId: 's2', directReportStakeholderId: 's1' },
        ],
      ),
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
      controller.create(reqViewerB, 'idem-viewer', validPayload),
    ).rejects.toThrow(ForbiddenException);

    const created = await controller.create(reqA, 'idem-iso', validPayload);
    await expect(controller.getOne(reqB, created.record!.id)).rejects.toThrow(
      NotFoundException,
    );

    const usageBefore = await controller.usage(reqA);
    expect(usageBefore.totalUnits).toBe(3);

    const del = await controller.remove(reqA, created.record!.id);
    expect(del.deleted).toBe(true);

    const usageAfter = await controller.usage(reqA);
    expect(usageAfter.totalUnits).toBe(3);

    await controller.setDegradedMode(reqA, { degraded: true });
    const degradedRes = await controller.create(reqA, 'idem-deg', validPayload);
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
