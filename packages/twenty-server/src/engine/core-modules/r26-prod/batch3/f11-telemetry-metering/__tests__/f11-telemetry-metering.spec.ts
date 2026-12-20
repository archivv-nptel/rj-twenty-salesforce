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
  type R26Batch3CheckpointEntity,
  type R26Batch3UsageLedgerEntity,
  type R26F11TelemetrySloWindowStateEntity,
  type R26F12McpToolInvocationStateEntity,
  type R26F13CloudEventsOutboxStateEntity,
  type R26F14SearchSyncCheckpointStateEntity,
  type R26F15CiQualitySnapshotStateEntity,
} from 'src/engine/core-modules/r26-prod/batch3/entities/r26-batch3.entities';
import { R26F11TelemetryMeteringController } from 'src/engine/core-modules/r26-prod/batch3/f11-telemetry-metering/f11-telemetry-metering.controller';
import { R26F11TelemetryMeteringService } from 'src/engine/core-modules/r26-prod/batch3/f11-telemetry-metering/f11-telemetry-metering.service';
import { TypeOrmR26Batch3StateRepository } from 'src/engine/core-modules/r26-prod/batch3/repositories/r26-batch3-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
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

describe('R26-F11 R07 Telemetry, Error & Usage Metering Hook (4-Layer Production)', () => {
  const SECRET = 'f11-telemetry-metering-test-signing-secret-32c!!';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let f11Repo: ReturnType<
    typeof createMockTypeOrmRepo<R26F11TelemetrySloWindowStateEntity>
  >;
  let ledgerRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch3UsageLedgerEntity>
  >;
  let checkpointRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch3CheckpointEntity>
  >;
  let stateRepo: TypeOrmR26Batch3StateRepository;
  let service: R26F11TelemetryMeteringService;
  let controller: R26F11TelemetryMeteringController;

  const makeToken = (tenantId: string, actorId: string, roles: string[]) => {
    const now = Math.floor(Date.now() / 1000);
    return signR26Token(
      {
        sub: actorId,
        workspaceId: tenantId,
        roles: roles as ('viewer' | 'member' | 'operator' | 'admin')[],
        iss: 'rj-twenty-salesforce',
        aud: 'meridian-r26-api',
        exp: now + 3600,
      },
      SECRET,
    );
  };

  const makeReq = (token?: string): R26AuthRequestLike => ({
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

  const samplePayload = () => ({
    serviceName: 'twenty-crm-api',
    windowMinutes: 60,
    headSampleRate: 0.0,
    highLatencyThresholdMs: 250,
    costAnomalyThresholdMicroUsd: 50_000,
    sloTargetAvailability: 0.999,
    maxCpuOverheadPct: 1.5,
    spans: [
      {
        traceId: 'trace-err-0001',
        spanName: 'POST /opportunities',
        durationMs: 42,
        statusCode: 500,
        isError: true,
        costMicroUsd: 100,
        cpuOverheadPct: 0.4,
      },
      {
        traceId: 'trace-slow-0002',
        spanName: 'GET /hybrid-search',
        durationMs: 410,
        statusCode: 200,
        isError: false,
        costMicroUsd: 200,
        cpuOverheadPct: 0.5,
      },
      {
        traceId: 'trace-cost-0003',
        spanName: 'POST /ai-router',
        durationMs: 90,
        statusCode: 200,
        isError: false,
        costMicroUsd: 85_000,
        cpuOverheadPct: 0.6,
      },
      {
        traceId: 'trace-norm-0004',
        spanName: 'GET /healthz',
        durationMs: 4,
        statusCode: 200,
        isError: false,
        costMicroUsd: 10,
        cpuOverheadPct: 0.2,
      },
    ],
  });

  beforeEach(() => {
    envService = new R26ProdEnvService({
      get: (key: string) => (key === 'APP_SECRET' ? SECRET : undefined),
    });
    authGuard = new R26ProdAuthGuard(
      envService,
      {
        findActiveByHash: jest.fn(async () => null),
      },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles: (userId.startsWith('op')
              ? ['operator']
              : userId.startsWith('viewer')
                ? ['viewer']
                : ['member']) as ('viewer' | 'member' | 'operator' | 'admin')[],
          }),
        ),
      },
    );

    f11Repo = createMockTypeOrmRepo<R26F11TelemetrySloWindowStateEntity>();
    ledgerRepo = createMockTypeOrmRepo<R26Batch3UsageLedgerEntity>();
    checkpointRepo = createMockTypeOrmRepo<R26Batch3CheckpointEntity>();

    stateRepo = new TypeOrmR26Batch3StateRepository(
      f11Repo,
      createMockTypeOrmRepo<R26F12McpToolInvocationStateEntity>(),
      createMockTypeOrmRepo<R26F13CloudEventsOutboxStateEntity>(),
      createMockTypeOrmRepo<R26F14SearchSyncCheckpointStateEntity>(),
      createMockTypeOrmRepo<R26F15CiQualitySnapshotStateEntity>(),
      ledgerRepo,
      checkpointRepo,
    );

    service = new R26F11TelemetryMeteringService(stateRepo);
    controller = new R26F11TelemetryMeteringController(authGuard, service);
  });

  it('preserves 100% of error, high-latency, and cost-anomaly traces, computes SLO burn rate, and persists via TypeORM', async () => {
    const token = makeToken('tenant-alpha', 'actor-1', ['member']);
    const result = await controller.create(
      makeReq(token),
      samplePayload(),
      'f11-idem-001',
    );

    expect(result.feature).toBe('R26-F11');
    expect(result.replayed).toBe(false);
    expect(result.summary.errorPreservedCount).toBe(1);
    expect(result.summary.highLatencyPreservedCount).toBe(1);
    expect(result.summary.costAnomalyPreservedCount).toBe(1);
    expect(result.summary.sampledCount).toBe(3);
    expect(result.summary.withinCpuOverheadSla).toBe(true);
    expect(result.summary.sloBurnRate).toBeGreaterThan(0);
    expect(result.cloudEvent.type).toBe(
      'com.meridian.r26.r07_telemetry_error_usage_metering_hook.v1',
    );
    expect(f11Repo.save).toHaveBeenCalledTimes(1);
  });

  it('supports idempotency replay, optimistic locking 409, cross-tenant 404, cascading delete, immutable ledger, and SSE stream', async () => {
    const opToken = makeToken('tenant-alpha', 'op-1', ['operator']);
    const betaViewer = makeToken('tenant-beta', 'viewer-2', ['viewer']);

    const first = await controller.create(
      makeReq(opToken),
      samplePayload(),
      'f11-idem-dup',
    );
    const replay = await controller.create(
      makeReq(opToken),
      samplePayload(),
      'f11-idem-dup',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(first.record.id);

    await expect(
      controller.getOne(makeReq(betaViewer), first.record.id),
    ).rejects.toThrow(NotFoundException);

    const updated = await controller.update(makeReq(opToken), first.record.id, {
      expectedVersion: 1,
      headSampleRate: 0.5,
    });
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(makeReq(opToken), first.record.id, {
        expectedVersion: 1,
        headSampleRate: 0.2,
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(makeReq(opToken), first.record.id);
    expect(sse).toContain('event: r26.f11.checkpoint');
    expect(sse).toContain('event: r26.f11.complete');

    const usageBefore = await controller.usage(makeReq(opToken));
    const deleted = await controller.remove(makeReq(opToken), first.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBeGreaterThanOrEqual(1);
    const usageAfter = await controller.usage(makeReq(opToken));
    expect(usageAfter.totalUnits).toBe(usageBefore.totalUnits);
  });

  it('supports degraded-mode SES-2 fallback and rejects 401/403/400 requests', async () => {
    const opToken = makeToken('tenant-alpha', 'op-1', ['operator']);
    const viewerToken = makeToken('tenant-alpha', 'viewer-1', ['viewer']);

    await controller.setDegradedMode(makeReq(opToken), { degraded: true });
    const degradedRes = await controller.create(
      makeReq(opToken),
      samplePayload(),
      'f11-degraded-001',
    );
    expect(degradedRes.degradedFallback?.code).toBe(
      'OWN16_PROVIDER_UNAVAILABLE',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');

    await expect(controller.list(makeReq(undefined))).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.setDegradedMode(makeReq(viewerToken), { degraded: false }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.create(makeReq(opToken), { serviceName: 'x', spans: [] }),
    ).rejects.toThrow(BadRequestException);
  });
});
