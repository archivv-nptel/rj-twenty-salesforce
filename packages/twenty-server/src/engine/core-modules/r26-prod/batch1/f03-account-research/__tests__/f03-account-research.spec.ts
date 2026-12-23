import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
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
import { R26F03AccountResearchController } from 'src/engine/core-modules/r26-prod/batch1/f03-account-research/f03-account-research.controller';
import {
  R26F03AccountResearchService,
  reconcileResearchDeltas,
} from 'src/engine/core-modules/r26-prod/batch1/f03-account-research/f03-account-research.service';
import { TypeOrmR26Batch1StateRepository } from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockRepo<T extends { id: string }>() {
  const rows: T[] = [];
  const matchesWhere = (row: T, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(
      ([k, v]) => (row as Record<string, unknown>)[k] === v,
    );

  return {
    create: jest.fn((data: Partial<T>) => ({
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      recordedAt: new Date(),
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

describe('R26-F03 Autonomous AI Account-Research Agent (Production 4-Layer Suite)', () => {
  const secret = 'r26-f03-test-signing-secret-at-least-32-chars-003';
  let controller: R26F03AccountResearchController;

  const makeAuthReq = (workspaceId: string, userId: string) => {
    const token = signR26Token(
      {
        sub: userId,
        workspaceId,
        roles: ['operator'],
        iss: 'twenty-r26-prod',
        aud: 'twenty-r26-api',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      secret,
    );
    return { headers: { authorization: `Bearer ${token}` } };
  };

  beforeEach(() => {
    const envService = new R26ProdEnvService({
      get: (k: string) =>
        (
          ({
            APP_SECRET: secret,
            R26_AUTH_ISSUER: 'twenty-r26-prod',
            R26_AUTH_AUDIENCE: 'twenty-r26-api',
          }) as Record<string, string>
        )[k],
    });
    const authGuard = new R26ProdAuthGuard(envService, undefined, {
      findActiveMembership: async (userId, workspaceId) => ({
        userId,
        workspaceId,
        roles: ['operator'],
        active: true,
      }),
    });

    const store = new TypeOrmR26Batch1StateRepository(
      createMockRepo<R26F01TerritoryRebacStateEntity>() as unknown as Repository<R26F01TerritoryRebacStateEntity>,
      createMockRepo<R26F02DealToCashStateEntity>() as unknown as Repository<R26F02DealToCashStateEntity>,
      createMockRepo<R26F03AccountResearchStateEntity>() as unknown as Repository<R26F03AccountResearchStateEntity>,
      createMockRepo<R26F04EmailEdgeSyncStateEntity>() as unknown as Repository<R26F04EmailEdgeSyncStateEntity>,
      createMockRepo<R26F05RevenueForecastStateEntity>() as unknown as Repository<R26F05RevenueForecastStateEntity>,
      createMockRepo<R26Batch1UsageLedgerEntity>() as unknown as Repository<R26Batch1UsageLedgerEntity>,
      createMockRepo<R26Batch1CheckpointEntity>() as unknown as Repository<R26Batch1CheckpointEntity>,
    );
    const service = new R26F03AccountResearchService(store);
    controller = new R26F03AccountResearchController(authGuard, service);
  });

  it('deterministically reconciles concurrent Lamport/vector-clock deltas regardless of arrival order', () => {
    const deltaA = {
      source: 'sec-10k',
      field: 'annualRevenue',
      value: '$420M',
      lamportClock: 5,
      replicaId: 'worker-a',
      confidence: 0.92,
    };
    const deltaB = {
      source: 'earnings-call',
      field: 'annualRevenue',
      value: '$455M',
      lamportClock: 5,
      replicaId: 'worker-b',
      confidence: 0.96,
    };
    const snap1 = reconcileResearchDeltas([deltaA, deltaB]);
    const snap2 = reconcileResearchDeltas([deltaB, deltaA]);
    expect(snap1.fields.annualRevenue.value).toBe('$455M');
    expect(snap1).toEqual(snap2);
    expect(snap1.vectorClock).toEqual({ 'worker-a': 5, 'worker-b': 5 });
  });

  it('creates research snapshot with idempotency, reconciles incoming deltas with optimistic locking, streams SSE, and preserves usage ledger on delete', async () => {
    const req = makeAuthReq('ws-research', 'agent-op-1');
    const created = await controller.create(
      req,
      {
        accountId: 'acc-acme-01',
        accountDomain: 'ACME.COM',
        researchDepth: 'DEEP',
        deltas: [
          {
            source: 'clearbit',
            field: 'employeeCount',
            value: '1200',
            lamportClock: 2,
            replicaId: 'rep-1',
            confidence: 0.88,
          },
        ],
      },
      'idem-f03-001',
    );

    expect(created.replayed).toBe(false);
    expect(created.snapshot.fields.employeeCount.value).toBe('1200');
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.autonomous_ai_account_research_agent.v1',
    );

    const replay = await controller.create(
      req,
      {
        accountId: 'acc-acme-01',
        accountDomain: 'ACME.COM',
        researchDepth: 'DEEP',
        deltas: [
          {
            source: 'clearbit',
            field: 'employeeCount',
            value: '1200',
            lamportClock: 2,
            replicaId: 'rep-1',
            confidence: 0.88,
          },
        ],
      },
      'idem-f03-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    const updated = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      incomingDeltas: [
        {
          source: 'linkedin',
          field: 'employeeCount',
          value: '1350',
          lamportClock: 4,
          replicaId: 'rep-2',
          confidence: 0.94,
        },
      ],
    });
    expect(updated.record.version).toBe(2);
    expect(updated.snapshot.fields.employeeCount.value).toBe('1350');

    // Stale expectedVersion -> 409
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        incomingDeltas: [
          {
            source: 'stale',
            field: 'employeeCount',
            value: '999',
            lamportClock: 1,
            replicaId: 'rep-3',
            confidence: 0.5,
          },
        ],
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(req, created.record.id);
    expect(sse).toContain('event: snapshot');

    const del = await controller.remove(req, created.record.id);
    expect(del.deleted).toBe(true);
    expect(del.checkpointsRemoved).toBe(2);

    // DEEP create (3 units) + PATCH (1 unit) + DELETE (0 refund) = 4 units retained
    const usage = await controller.usage(req);
    expect(usage.totalUnits).toBe(4);
  });

  it('rejects invalid domain (400), unauthenticated calls (401), and cross-tenant reads (404), and handles degraded mode', async () => {
    const req = makeAuthReq('ws-research', 'agent-op-1');
    const otherReq = makeAuthReq('ws-other', 'agent-op-2');

    await expect(
      controller.create(
        req,
        {
          accountId: 'acc-1',
          accountDomain: 'not-a-domain',
          deltas: [
            {
              source: 's',
              field: 'f',
              value: 'v',
              lamportClock: 1,
              replicaId: 'r1',
              confidence: 0.8,
            },
          ],
        },
        'idem-bad-domain',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );

    await controller.setDegradedMode(req, { degraded: true });
    const degraded = await controller.create(
      req,
      {
        accountId: 'acc-deg',
        accountDomain: 'example.org',
        deltas: [
          {
            source: 'cache',
            field: 'hq',
            value: 'London',
            lamportClock: 1,
            replicaId: 'r1',
            confidence: 0.75,
          },
        ],
      },
      'idem-deg-f03',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.fallback?.degraded_fallback_used).toBe(true);

    await expect(
      controller.getOne(otherReq, degraded.record.id),
    ).rejects.toThrow(NotFoundException);
  });
});
