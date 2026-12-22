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
  type R26Batch1CheckpointEntity,
  type R26Batch1UsageLedgerEntity,
  type R26F01TerritoryRebacStateEntity,
  type R26F02DealToCashStateEntity,
  type R26F03AccountResearchStateEntity,
  type R26F04EmailEdgeSyncStateEntity,
  type R26F05RevenueForecastStateEntity,
  type R26StateRow,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import { R26F01TerritoryRebacController } from 'src/engine/core-modules/r26-prod/batch1/f01-territory-rebac/f01-territory-rebac.controller';
import { R26F01TerritoryRebacService } from 'src/engine/core-modules/r26-prod/batch1/f01-territory-rebac/f01-territory-rebac.service';
import { TypeOrmR26Batch1StateRepository } from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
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

describe('R26-F01 Territory & Field-Level ReBAC (Production 4-Layer Suite)', () => {
  const secret = 'r26-test-signing-secret-at-least-32-chars-long-001';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let store: TypeOrmR26Batch1StateRepository;
  let service: R26F01TerritoryRebacService;
  let controller: R26F01TerritoryRebacController;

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

    const f01Repo = createMockTypeOrmRepo<R26F01TerritoryRebacStateEntity>();
    const f02Repo = createMockTypeOrmRepo<R26F02DealToCashStateEntity>();
    const f03Repo = createMockTypeOrmRepo<R26F03AccountResearchStateEntity>();
    const f04Repo = createMockTypeOrmRepo<R26F04EmailEdgeSyncStateEntity>();
    const f05Repo = createMockTypeOrmRepo<R26F05RevenueForecastStateEntity>();
    const ledgerRepo = createMockTypeOrmRepo<R26Batch1UsageLedgerEntity>();
    const ckptRepo = createMockTypeOrmRepo<R26Batch1CheckpointEntity>();

    store = new TypeOrmR26Batch1StateRepository(
      f01Repo as unknown as Repository<R26F01TerritoryRebacStateEntity>,
      f02Repo as unknown as Repository<R26F02DealToCashStateEntity>,
      f03Repo as unknown as Repository<R26F03AccountResearchStateEntity>,
      f04Repo as unknown as Repository<R26F04EmailEdgeSyncStateEntity>,
      f05Repo as unknown as Repository<R26F05RevenueForecastStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch1UsageLedgerEntity>,
      ckptRepo as unknown as Repository<R26Batch1CheckpointEntity>,
    );
    service = new R26F01TerritoryRebacService(store);
    controller = new R26F01TerritoryRebacController(authGuard, service);
  });

  it('creates an acyclic ReBAC territory policy with idempotency replay, field evaluation, SHA-256 checksum, and CloudEvent 1.0', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const payload = {
      policyName: 'EMEA Enterprise Field Guard',
      objectName: 'Opportunity',
      nodes: [
        {
          id: 'global',
          region: 'GLOBAL',
          allowedFields: ['amount', 'stage', 'margin'],
          deniedFields: [],
        },
        {
          id: 'emea',
          region: 'EMEA',
          parentId: 'global',
          allowedFields: ['amount', 'stage', 'margin'],
          deniedFields: ['margin'],
        },
      ],
      edges: [{ from: 'global', to: 'emea' }],
      evaluateSubject: {
        subjectId: 'rep-1',
        territoryId: 'emea',
        requestedFields: ['amount', 'margin', 'secretNotes'],
      },
    };

    const created = await controller.create(req, payload, 'idem-f01-001');
    expect(created.replayed).toBe(false);
    expect(created.topologicalOrder).toEqual(['global', 'emea']);
    expect(created.evaluation).toEqual({
      subjectId: 'rep-1',
      territoryId: 'emea',
      grantedFields: ['amount'],
      deniedFields: ['margin', 'secretNotes'],
      decision: 'PARTIAL',
    });
    expect(created.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.r22_territory_field_level_rebac.v1',
    );
    expect(created.latencyMs).toBeGreaterThan(0);

    // Idempotent replay returns exact same record without creating duplicate
    const replayed = await controller.create(req, payload, 'idem-f01-001');
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);
  });

  it('supports optimistic locking PATCH, SSE progress stream, and cascading DELETE with non-refunded usage ledger', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(
      req,
      {
        policyName: 'NA Core',
        objectName: 'Company',
        nodes: [
          {
            id: 'na',
            region: 'NA',
            allowedFields: ['name', 'arr'],
            deniedFields: [],
          },
        ],
        edges: [],
      },
      'idem-f01-002',
    );

    const updated = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      policyName: 'NA Core v2',
    });
    expect(updated.record.version).toBe(2);

    // Stale expectedVersion -> 409 ConflictException
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        policyName: 'Stale Write',
      }),
    ).rejects.toThrow(ConflictException);

    // SSE stream returns valid text/event-stream frames
    const sse = await controller.stream(req, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('event: state');

    // Cascading delete removes checkpoints, but usage ledger keeps all consumed units
    const deleted = await controller.remove(req, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usage = await controller.usage(req);
    expect(usage.totalUnits).toBe(2);
    expect(usage.totalEvents).toBe(3); // CREATE + UPDATE + DELETE(0)
  });

  it('rejects cyclic territory DAGs with 400 BadRequestException', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    await expect(
      controller.create(
        req,
        {
          policyName: 'Cyclic Bad Policy',
          objectName: 'Opportunity',
          nodes: [
            {
              id: 'a',
              region: 'NA',
              allowedFields: ['amount'],
              deniedFields: [],
            },
            {
              id: 'b',
              region: 'EU',
              allowedFields: ['amount'],
              deniedFields: [],
            },
          ],
          edges: [
            { from: 'a', to: 'b' },
            { from: 'b', to: 'a' },
          ],
        },
        'idem-f01-cycle',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('enforces fail-closed auth (401), RBAC (403), cross-tenant isolation (404), and per-tenant [SES-2] degraded fallback', async () => {
    // Unauthenticated spoofed headers -> 401
    await expect(
      controller.list({
        headers: { 'x-tenant-id': 'ws-alpha', 'x-actor-id': 'attacker' },
      }),
    ).rejects.toThrow(UnauthorizedException);

    // Viewer cannot create (403)
    const viewerReq = makeAuthReq('ws-alpha', 'user-viewer-1', ['viewer']);
    await expect(
      controller.create(
        viewerReq,
        {
          policyName: 'Blocked',
          objectName: 'Company',
          nodes: [
            { id: 'n1', region: 'US', allowedFields: ['id'], deniedFields: [] },
          ],
          edges: [],
        },
        'idem-viewer',
      ),
    ).rejects.toThrow(ForbiddenException);

    // Per-tenant degraded mode affects ONLY ws-alpha, not ws-beta
    const alphaReq = makeAuthReq('ws-alpha', 'user-op-1');
    const betaReq = makeAuthReq('ws-beta', 'user-op-2');
    await controller.setDegradedMode(alphaReq, { degraded: true });

    const degradedRes = await controller.create(
      alphaReq,
      {
        policyName: 'Degraded Local RBAC',
        objectName: 'Opportunity',
        nodes: [
          {
            id: 'us',
            region: 'US',
            allowedFields: ['amount'],
            deniedFields: [],
          },
        ],
        edges: [],
      },
      'idem-degraded',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');
    expect(degradedRes.fallback?.degraded_fallback_used).toBe(true);
    expect(degradedRes.fallback?.code).toBe('OWN16_PROVIDER_UNAVAILABLE');

    // Cross-tenant read from ws-beta -> 404 NotFoundException
    await expect(
      controller.getOne(betaReq, degradedRes.record.id),
    ).rejects.toThrow(NotFoundException);

    // ws-beta is NOT degraded
    const betaRes = await controller.create(
      betaReq,
      {
        policyName: 'Beta Normal',
        objectName: 'Opportunity',
        nodes: [
          {
            id: 'apac',
            region: 'APAC',
            allowedFields: ['amount'],
            deniedFields: [],
          },
        ],
        edges: [],
      },
      'idem-beta',
    );
    expect((betaRes.record as R26StateRow).status).toBe('ACTIVE');
    expect(betaRes.fallback).toBeUndefined();
  });
});
