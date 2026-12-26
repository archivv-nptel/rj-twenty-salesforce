import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { type Repository } from 'typeorm';

import {
  type R26Batch16CheckpointEntity,
  type R26Batch16UsageLedgerEntity,
  type R26F76MobileFieldSalesCompanionStateEntity,
  type R26F77HighScalePartitionedPostgresStateEntity,
  type R26F78AiRevopsPipelineHygieneBotStateEntity,
  type R26F79OpenWeightAiModelResearchStateEntity,
  type R26F80AutonomousNlAiExecutionStateEntity,
} from 'src/engine/core-modules/r26-prod/batch16/entities/r26-batch16.entities';
import { R26F77HighScalePartitionedPostgresController } from 'src/engine/core-modules/r26-prod/batch16/f77-high-scale-partitioned-postgres/f77-high-scale-partitioned-postgres.controller';
import {
  type CreatePartitionPlanInput,
  F77_EVENT_TYPE,
} from 'src/engine/core-modules/r26-prod/batch16/f77-high-scale-partitioned-postgres/f77-high-scale-partitioned-postgres.schema';
import {
  R26F77HighScalePartitionedPostgresService,
  computePartitionIndexPlan,
} from 'src/engine/core-modules/r26-prod/batch16/f77-high-scale-partitioned-postgres/f77-high-scale-partitioned-postgres.service';
import { TypeOrmR26Batch16StateRepository } from 'src/engine/core-modules/r26-prod/batch16/repositories/r26-batch16-state.repository';
import {
  type R26MembershipRecord,
  R26ProdAuthGuard,
  type R26Role,
  signR26Token,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SIGNING_SECRET = 'r26-f77-test-signing-secret-0123456789abcdef';
const TEST_ENCRYPTION_SECRET = 'r26-f77-test-encrypt-secret-0123456789abcdef';
const TEST_ISSUER = 'rj-twenty-salesforce';
const TEST_AUDIENCE = 'meridian-r26-api';

function createInMemoryTypeOrmRepo<T extends { id: string }>() {
  const rows: T[] = [];
  let seq = 1;

  const matches = (row: Record<string, unknown>, where: unknown): boolean => {
    if (!where || typeof where !== 'object') {
      return true;
    }
    for (const [k, v] of Object.entries(where as Record<string, unknown>)) {
      if (row[k] !== v) {
        return false;
      }
    }
    return true;
  };

  const repo = {
    create: (partial: Partial<T>) => ({ ...partial }) as T,
    save: async (entity: Partial<T>) => {
      const id = entity.id ?? `rec-${seq++}`;
      const existingIdx = rows.findIndex((r) => r.id === id);
      const now = new Date();
      const saved = {
        ...entity,
        id,
        version: (entity as { version?: number }).version ?? 1,
        createdAt: (entity as { createdAt?: Date }).createdAt ?? now,
        updatedAt: now,
      } as unknown as T;
      if (existingIdx >= 0) {
        rows[existingIdx] = saved;
      } else {
        rows.push(saved);
      }
      return saved;
    },
    findOne: async (opts: { where: Record<string, unknown> }) => {
      return (
        rows.find((r) =>
          matches(r as unknown as Record<string, unknown>, opts.where),
        ) ?? null
      );
    },
    find: async (opts?: {
      where?: Record<string, unknown>;
      order?: Record<string, 'ASC' | 'DESC'>;
    }) => {
      const filtered = opts?.where
        ? rows.filter((r) =>
            matches(r as unknown as Record<string, unknown>, opts.where),
          )
        : [...rows];
      if (opts?.order) {
        const keys = Object.keys(opts.order);
        if (keys.length > 0) {
          const orderKey = keys[0];
          const dir = opts.order[orderKey];
          filtered.sort((a, b) => {
            const av = (a as unknown as Record<string, unknown>)[orderKey];
            const bv = (b as unknown as Record<string, unknown>)[orderKey];
            const diff =
              av instanceof Date && bv instanceof Date
                ? av.getTime() - bv.getTime()
                : Number(av ?? 0) - Number(bv ?? 0);
            return dir === 'DESC' ? -diff : diff;
          });
        }
      }
      return filtered;
    },
    update: async (
      where: Record<string, unknown>,
      partial: Record<string, unknown>,
    ) => {
      let affected = 0;
      for (let i = 0; i < rows.length; i += 1) {
        if (matches(rows[i] as unknown as Record<string, unknown>, where)) {
          rows[i] = { ...rows[i], ...partial, updatedAt: new Date() };
          affected += 1;
        }
      }
      return { affected };
    },
    delete: async (where: Record<string, unknown>) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matches(rows[i] as unknown as Record<string, unknown>, where)) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    },
  };

  return repo as unknown as Repository<T>;
}

function makeEnvService() {
  return new R26ProdEnvService({
    get: (key: string) => {
      if (key === 'R26_SIGNING_SECRET') return TEST_SIGNING_SECRET;
      if (key === 'R26_ENCRYPTION_KEY') return TEST_ENCRYPTION_SECRET;
      if (key === 'R26_AUTH_ISSUER') return TEST_ISSUER;
      if (key === 'R26_AUTH_AUDIENCE') return TEST_AUDIENCE;
      return undefined;
    },
  });
}

function makeBearerHeaders(
  tenantId: string,
  actorId: string,
  roles: R26Role[],
) {
  const token = signR26Token(
    {
      sub: actorId,
      workspaceId: tenantId,
      roles,
      iss: TEST_ISSUER,
      aud: TEST_AUDIENCE,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    TEST_SIGNING_SECRET,
  );
  return {
    authorization: `Bearer ${token}`,
  };
}

function buildTestHarness() {
  const envService = makeEnvService();
  const memberships = new Map<string, R26MembershipRecord>([
    [
      'user-op:tenant-a',
      {
        userId: 'user-op',
        workspaceId: 'tenant-a',
        roles: ['operator'],
        active: true,
      },
    ],
    [
      'user-mem:tenant-a',
      {
        userId: 'user-mem',
        workspaceId: 'tenant-a',
        roles: ['member'],
        active: true,
      },
    ],
    [
      'user-view:tenant-a',
      {
        userId: 'user-view',
        workspaceId: 'tenant-a',
        roles: ['viewer'],
        active: true,
      },
    ],
    [
      'user-op:tenant-b',
      {
        userId: 'user-op',
        workspaceId: 'tenant-b',
        roles: ['operator'],
        active: true,
      },
    ],
  ]);

  const authGuard = new R26ProdAuthGuard(envService, undefined, {
    findActiveMembership: async (userId, workspaceId) =>
      memberships.get(`${userId}:${workspaceId}`) ?? null,
  });

  const repository = new TypeOrmR26Batch16StateRepository(
    createInMemoryTypeOrmRepo<R26F76MobileFieldSalesCompanionStateEntity>(),
    createInMemoryTypeOrmRepo<R26F77HighScalePartitionedPostgresStateEntity>(),
    createInMemoryTypeOrmRepo<R26F78AiRevopsPipelineHygieneBotStateEntity>(),
    createInMemoryTypeOrmRepo<R26F79OpenWeightAiModelResearchStateEntity>(),
    createInMemoryTypeOrmRepo<R26F80AutonomousNlAiExecutionStateEntity>(),
    createInMemoryTypeOrmRepo<R26Batch16UsageLedgerEntity>(),
    createInMemoryTypeOrmRepo<R26Batch16CheckpointEntity>(),
  );

  const eventEmitter = new EventEmitter2();
  const cloudEventBus = new R26CloudEventBusService(eventEmitter);
  const service = new R26F77HighScalePartitionedPostgresService(
    repository,
    envService,
    cloudEventBus,
  );
  const controller = new R26F77HighScalePartitionedPostgresController(
    authGuard,
    service,
  );

  return { controller, service, repository, eventEmitter, authGuard };
}

const VALID_INPUT: CreatePartitionPlanInput = {
  tableName: 'crm_activity_events',
  partitionStrategy: 'COMPOSITE_TENANT_TIME',
  partitionKeyColumn: 'occurred_at',
  estimatedRowCount: 12_000_000,
  partitionCount: 16,
  targetP95Ms: 100,
  measuredP95Ms: 42.5,
  indexStrategy: 'COMPOSITE_PLUS_GIN',
  indexBloatPct: 12,
  reindexConcurrently: true,
  r24SearchSyncEnabled: true,
};

describe('R26-F77 High-Scale Partitioned Postgres & 10M+ Record Indexing', () => {
  it('generates deterministic 10M+ partition DDL and passes <100ms p95 SLA', () => {
    const plan = computePartitionIndexPlan(
      'tenant-a',
      VALID_INPUT,
      TEST_SIGNING_SECRET,
    );

    expect(plan.parentTableDdl).toContain(
      'PARTITION BY RANGE ("tenant_id", "occurred_at")',
    );
    expect(plan.childPartitionDdl).toHaveLength(16);
    expect(plan.indexDdl.some((d) => d.includes('USING GIN'))).toBe(true);
    expect(
      plan.indexDdl.some((d) => d.includes('CREATE INDEX CONCURRENTLY')),
    ).toBe(true);
    expect(plan.meetsTenMillionSla).toBe(true);
    expect(plan.effectiveP95Ms).toBe(42.5);
    expect(plan.maintenanceDdl).toHaveLength(0);
    expect(plan.planDigestSha256).toHaveLength(64);
    expect(plan.attestationHmacSha256).toHaveLength(64);
  });

  it('rejects blocking reindex when bloat >= 20% and emits REINDEX INDEX CONCURRENTLY when bloat >= 15%', () => {
    expect(() =>
      computePartitionIndexPlan(
        'tenant-a',
        {
          ...VALID_INPUT,
          indexBloatPct: 24,
          reindexConcurrently: false,
        },
        TEST_SIGNING_SECRET,
      ),
    ).toThrow(BadRequestException);

    const bloatedConcurrentPlan = computePartitionIndexPlan(
      'tenant-a',
      {
        ...VALID_INPUT,
        indexBloatPct: 22,
        reindexConcurrently: true,
      },
      TEST_SIGNING_SECRET,
    );
    expect(bloatedConcurrentPlan.maintenanceDdl.length).toBeGreaterThan(0);
    expect(
      bloatedConcurrentPlan.maintenanceDdl.every((stmt) =>
        stmt.startsWith('REINDEX INDEX CONCURRENTLY'),
      ),
    ).toBe(true);
  });

  it('supports idempotent replay, rejects payload conflict with 409, and publishes live CloudEvents', async () => {
    const { controller, eventEmitter } = buildTestHarness();
    const emitted: unknown[] = [];
    eventEmitter.on(F77_EVENT_TYPE, (payload) => emitted.push(payload));

    const req = {
      headers: makeBearerHeaders('tenant-a', 'user-mem', ['member']),
    };
    const first = (await controller.create(
      req,
      VALID_INPUT,
      'idem-f77-001',
    )) as {
      record: { id: string };
      replayed: boolean;
      eventReceipt: { emittedLive: boolean } | null;
    };
    expect(first.replayed).toBe(false);
    expect(first.eventReceipt?.emittedLive).toBe(true);
    expect(emitted).toHaveLength(1);

    const replay = (await controller.create(
      req,
      VALID_INPUT,
      'idem-f77-001',
    )) as {
      record: { id: string };
      replayed: boolean;
    };
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(first.record.id);

    await expect(
      controller.create(
        req,
        { ...VALID_INPUT, partitionCount: 32 },
        'idem-f77-001',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces optimistic locking 409, SSE checkpoint stream, cascading delete, and immutable usage ledger', async () => {
    const { controller, eventEmitter } = buildTestHarness();
    const emittedOps: string[] = [];
    eventEmitter.on(F77_EVENT_TYPE, (ev: { data: { operation: string } }) => {
      emittedOps.push(ev.data.operation);
    });

    const opReq = {
      headers: makeBearerHeaders('tenant-a', 'user-op', ['operator']),
    };
    const created = (await controller.create(
      opReq,
      VALID_INPUT,
      'idem-f77-life',
    )) as { record: { id: string; version: number } };

    const usageBeforeUpdate = await controller.usage(opReq);
    expect(usageBeforeUpdate.totalUnits).toBe(4);

    const updated = await controller.update(opReq, created.record.id, {
      expectedVersion: created.record.version,
      indexBloatPct: 18,
      reindexConcurrently: true,
    });
    expect(updated.record.version).toBe(2);
    expect(updated.plan.maintenanceDdl.length).toBeGreaterThan(0);

    await expect(
      controller.update(opReq, created.record.id, {
        expectedVersion: 1,
        indexBloatPct: 10,
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(opReq, created.record.id);
    expect(sse).toContain('event: partition_plan_checkpoint');
    expect(sse).toContain('PARTITION_PLAN_REINDEX_REQUIRED');

    const usageBeforeDelete = await controller.usage(opReq);
    expect(usageBeforeDelete.totalUnits).toBe(5);

    const deleted = await controller.remove(opReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usageAfterDelete = await controller.usage(opReq);
    expect(usageAfterDelete.totalUnits).toBe(5);
    expect(usageAfterDelete.totalEvents).toBe(3);
    expect(emittedOps).toEqual(['CREATE', 'UPDATE', 'DELETE']);
  });

  it('enforces tenant isolation, degraded mode fallback, and fail-closed R26ProdAuthGuard', async () => {
    const { controller } = buildTestHarness();

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );

    const viewerReq = {
      headers: makeBearerHeaders('tenant-a', 'user-view', ['viewer']),
    };
    await expect(
      controller.create(viewerReq, VALID_INPUT, 'idem-f77-deny'),
    ).rejects.toThrow(ForbiddenException);

    const tenantAReq = {
      headers: makeBearerHeaders('tenant-a', 'user-op', ['operator']),
    };
    const tenantBReq = {
      headers: makeBearerHeaders('tenant-b', 'user-op', ['operator']),
    };

    const created = (await controller.create(
      tenantAReq,
      VALID_INPUT,
      'idem-f77-iso',
    )) as { record: { id: string } };

    await expect(
      controller.getOne(tenantBReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    const degradedToggle = await controller.setDegradedMode(tenantAReq, {
      degraded: true,
    });
    expect(degradedToggle.degradedMode).toBe(true);

    const fallback = (await controller.create(
      tenantAReq,
      VALID_INPUT,
      'idem-f77-deg',
    )) as { code: string; degraded_fallback_used: boolean };
    expect(fallback.code).toBe('OWN16_PROVIDER_UNAVAILABLE');
    expect(fallback.degraded_fallback_used).toBe(true);
  });
});
