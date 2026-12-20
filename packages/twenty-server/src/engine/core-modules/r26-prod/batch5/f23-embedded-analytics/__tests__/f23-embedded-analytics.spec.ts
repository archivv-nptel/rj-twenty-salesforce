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
  type R26Batch5CheckpointEntity,
  type R26Batch5UsageLedgerEntity,
  type R26F21PerfBenchmarkRunStateEntity,
  type R26F22CollabCrdtSnapshotStateEntity,
  type R26F23ReportScheduleStateEntity,
  type R26F24DocumentExportJobStateEntity,
  type R26F25ExperimentAssignmentStateEntity,
} from 'src/engine/core-modules/r26-prod/batch5/entities/r26-batch5.entities';
import { R26F23EmbeddedAnalyticsController } from 'src/engine/core-modules/r26-prod/batch5/f23-embedded-analytics/f23-embedded-analytics.controller';
import {
  aggregateExecutiveKpis,
  computeP95LatencyMs,
  mintSignedEmbedJwt,
  R26F23EmbeddedAnalyticsService,
  validateCronAndDescribe,
  verifySignedEmbedJwt,
} from 'src/engine/core-modules/r26-prod/batch5/f23-embedded-analytics/f23-embedded-analytics.service';
import { TypeOrmR26Batch5StateRepository } from 'src/engine/core-modules/r26-prod/batch5/repositories/r26-batch5-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockTypeOrmRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  const repo = {
    create: jest.fn((partial: Partial<T>) => ({ ...partial }) as T),
    save: jest.fn(async (entity: T) => {
      const now = new Date();
      const saved = {
        ...entity,
        id: entity.id ?? randomUUID(),
        createdAt: now,
        updatedAt: now,
      } as T;
      const idx = rows.findIndex((r) => r.id === saved.id);
      if (idx >= 0) {
        rows[idx] = saved;
      } else {
        rows.push(saved);
      }
      return saved;
    }),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return (
        rows.find((r) =>
          Object.entries(where).every(
            ([k, v]) => (r as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(
      async ({
        where,
        take,
      }: {
        where?: Record<string, unknown>;
        take?: number;
      }) => {
        const filtered = where
          ? rows.filter((r) =>
              Object.entries(where).every(
                ([k, v]) => (r as Record<string, unknown>)[k] === v,
              ),
            )
          : [...rows];
        return typeof take === 'number' ? filtered.slice(0, take) : filtered;
      },
    ),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        partial: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          const match = Object.entries(criteria).every(
            ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
          );
          if (match) {
            rows[i] = { ...rows[i], ...partial, updatedAt: new Date() } as T;
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const match = Object.entries(criteria).every(
          ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
        );
        if (match) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
  return repo as unknown as Repository<T> & {
    save: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
}

describe('R26-F23 R37 Embedded Analytics & Executive Dashboards (4-Layer Production)', () => {
  const SECRET = 'f23-embedded-analytics-test-signing-secret-32c!!';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let f23Repo: ReturnType<
    typeof createMockTypeOrmRepo<R26F23ReportScheduleStateEntity>
  >;
  let ledgerRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch5UsageLedgerEntity>
  >;
  let ckptRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch5CheckpointEntity>
  >;
  let service: R26F23EmbeddedAnalyticsService;
  let controller: R26F23EmbeddedAnalyticsController;

  const makeReq = (
    workspaceId: string,
    sub: string,
    roles: ('viewer' | 'member' | 'operator' | 'admin')[],
  ): R26AuthRequestLike => ({
    headers: {
      authorization: `Bearer ${signR26Token(
        {
          sub,
          workspaceId,
          roles,
          iss: 'rj-twenty-salesforce',
          aud: 'meridian-r26-api',
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        SECRET,
      )}`,
    },
  });

  beforeEach(() => {
    process.env.R26_SIGNING_SECRET = SECRET;
    process.env.R26_ENCRYPTION_KEY = 'f23-encryption-secret-must-be-32-chars!!';
    envService = new R26ProdEnvService();
    authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(async (userId, workspaceId) => ({
          userId,
          workspaceId,
          active: true,
          roles: (userId.startsWith('op-')
            ? ['operator', 'member', 'viewer']
            : userId.startsWith('viewer-')
              ? ['viewer']
              : ['member', 'viewer']) as R26Role[],
        })),
      },
    );

    f23Repo = createMockTypeOrmRepo<R26F23ReportScheduleStateEntity>();
    ledgerRepo = createMockTypeOrmRepo<R26Batch5UsageLedgerEntity>();
    ckptRepo = createMockTypeOrmRepo<R26Batch5CheckpointEntity>();

    const stateRepo = new TypeOrmR26Batch5StateRepository(
      createMockTypeOrmRepo<R26F21PerfBenchmarkRunStateEntity>(),
      createMockTypeOrmRepo<R26F22CollabCrdtSnapshotStateEntity>(),
      f23Repo,
      createMockTypeOrmRepo<R26F24DocumentExportJobStateEntity>(),
      createMockTypeOrmRepo<R26F25ExperimentAssignmentStateEntity>(),
      ledgerRepo,
      ckptRepo,
    );

    service = new R26F23EmbeddedAnalyticsService(stateRepo, envService);
    controller = new R26F23EmbeddedAnalyticsController(authGuard, service);
  });

  it('mints and verifies short-lived HMAC-SHA256 embed JWTs and enforces TTL <= 900s, expiry, tampering, and tenant isolation', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const viewerReq = makeReq('tenant-a', 'viewer-1', ['viewer']);
    const otherTenantReq = makeReq('tenant-b', 'member-2', ['member']);

    const minted = await controller.mintEmbedToken(memberReq, {
      dashboardId: 'dash-exec-q4',
      allowedWidgetIds: ['w-arr', 'w-conv'],
      rlsFilter: { region: 'NA', segment: 'ENTERPRISE' },
      ttlSeconds: 600,
    });
    expect(minted.token.split('.')).toHaveLength(3);
    expect(minted.claims.tenantId).toBe('tenant-a');
    expect(minted.claims.exp - minted.claims.iat).toBe(600);

    const verified = await controller.verifyEmbedToken(viewerReq, {
      token: minted.token,
      expectedDashboardId: 'dash-exec-q4',
    });
    expect(verified.valid).toBe(true);
    expect(verified.claims.allowedWidgetIds).toEqual(['w-arr', 'w-conv']);

    await expect(
      controller.mintEmbedToken(memberReq, {
        dashboardId: 'dash-exec-q4',
        allowedWidgetIds: ['w-arr'],
        ttlSeconds: 901,
      }),
    ).rejects.toThrow(BadRequestException);

    const tampered = `${minted.token.slice(0, -2)}00`;
    await expect(
      controller.verifyEmbedToken(viewerReq, { token: tampered }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.verifyEmbedToken(otherTenantReq, { token: minted.token }),
    ).rejects.toThrow(ForbiddenException);

    const expired = mintSignedEmbedJwt(SECRET, {
      tenantId: 'tenant-a',
      dashboardId: 'dash-old',
      allowedWidgetIds: ['w-arr'],
      ttlSeconds: 300,
      nowEpochSeconds: Math.floor(Date.now() / 1000) - 600,
    });
    expect(() =>
      verifySignedEmbedJwt(SECRET, expired.token, 'tenant-a'),
    ).toThrow(ForbiddenException);
  });

  it('aggregates weighted executive KPIs, computes P95 render latency, and validates cron schedules', () => {
    const kpi = aggregateExecutiveKpis([
      {
        stageName: 'Proposal',
        dealCount: 10,
        convertedCount: 5,
        arrAmount: 100_000,
        probabilityWeight: 0.5,
      },
      {
        stageName: 'Negotiation',
        dealCount: 5,
        convertedCount: 4,
        arrAmount: 200_000,
        probabilityWeight: 0.8,
      },
    ]);
    expect(kpi.totalDeals).toBe(15);
    expect(kpi.totalConverted).toBe(9);
    expect(kpi.totalArr).toBe(300_000);
    expect(kpi.weightedPipelineArr).toBe(210_000);
    expect(kpi.avgDealArr).toBe(20_000);
    expect(kpi.weightedConversionRate).toBeCloseTo(0.6333, 3);

    expect(computeP95LatencyMs([12, 18, 25, 40, 120])).toBe(120);
    expect(validateCronAndDescribe('0 8 * * 1-5', 'UTC').valid).toBe(true);
    expect(validateCronAndDescribe('bad cron').valid).toBe(false);
  });

  it('creates dashboard schedule, deduplicates replay, enforces optimistic lock 409, streams SSE, and preserves immutable ledger on delete', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const opReq = makeReq('tenant-a', 'op-1', ['operator']);

    const payload = {
      dashboardName: 'Executive Revenue Board',
      cronExpression: '0 8 * * 1-5',
      timezone: 'UTC',
      allowedWidgetIds: ['w-arr', 'w-pipeline'],
      rlsFilter: { division: 'GLOBAL' },
      embedTtlSeconds: 900,
      metrics: [
        {
          stageName: 'Commit',
          dealCount: 8,
          convertedCount: 6,
          arrAmount: 400_000,
          probabilityWeight: 0.9,
        },
      ],
    };

    const created = await controller.create(memberReq, payload, 'idem-f23-001');
    expect(created.replayed).toBe(false);
    expect(created.embedToken).toBeTruthy();
    expect(created.slaMet).toBe(true);
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.r37_embedded_analytics_executive_dashboards.v1',
    );
    expect(f23Repo.save).toHaveBeenCalled();

    const replay = await controller.create(memberReq, payload, 'idem-f23-001');
    expect(replay.replayed).toBe(true);
    expect(replay.embedToken).toBeNull();

    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      dashboardName: 'Executive Revenue Board v2',
      cronExpression: '30 9 * * 1-5',
    });
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 1,
        dashboardName: 'Stale Update',
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('DASHBOARD_UPDATED');

    const usageBefore = await controller.usage(memberReq);
    const deleted = await controller.remove(opReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    const usageAfter = await controller.usage(memberReq);
    expect(usageAfter.totalUnits).toBe(usageBefore.totalUnits);
  });

  it('rejects unauthorized/forbidden/invalid requests, cross-tenant lookups, and handles degraded mode SES-2 fallback', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const viewerReq = makeReq('tenant-a', 'viewer-1', ['viewer']);
    const opReq = makeReq('tenant-a', 'op-1', ['operator']);
    const otherTenantReq = makeReq('tenant-b', 'member-2', ['member']);

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(viewerReq, {
        dashboardName: 'Viewer Try',
        allowedWidgetIds: ['w-1'],
        metrics: [
          {
            stageName: 'Lead',
            dealCount: 1,
            convertedCount: 0,
            arrAmount: 1000,
            probabilityWeight: 0.1,
          },
        ],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.create(memberReq, {
        dashboardName: 'Too Long TTL',
        allowedWidgetIds: ['w-1'],
        embedTtlSeconds: 1200,
        metrics: [
          {
            stageName: 'Lead',
            dealCount: 1,
            convertedCount: 0,
            arrAmount: 1000,
            probabilityWeight: 0.1,
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.create(memberReq, {
        dashboardName: 'Bad Cron',
        cronExpression: 'invalid cron expr',
        allowedWidgetIds: ['w-1'],
        metrics: [
          {
            stageName: 'Lead',
            dealCount: 1,
            convertedCount: 0,
            arrAmount: 1000,
            probabilityWeight: 0.1,
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(opReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      {
        dashboardName: 'Degraded Board',
        allowedWidgetIds: ['w-1'],
        metrics: [
          {
            stageName: 'Lead',
            dealCount: 2,
            convertedCount: 1,
            arrAmount: 5000,
            probabilityWeight: 0.5,
          },
        ],
      },
      'idem-f23-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.degradedFallback?.degraded_fallback_used).toBe(true);

    await expect(
      controller.getOne(otherTenantReq, degraded.record.id),
    ).rejects.toThrow(NotFoundException);
  });
});
