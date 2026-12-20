import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  type R26Batch2CheckpointEntity,
  type R26Batch2UsageLedgerEntity,
  type R26F06HybridSearchStateEntity,
  type R26F07WebRtcDialerStateEntity,
  type R26F08CrmMigratorStateEntity,
  type R26F09RebacIsolationStateEntity,
  type R26F10AiRouterDlpStateEntity,
} from 'src/engine/core-modules/r26-prod/batch2/entities/r26-batch2.entities';
import { R26F09RebacIsolationController } from 'src/engine/core-modules/r26-prod/batch2/f09-rebac-isolation/f09-rebac-isolation.controller';
import { R26F09RebacIsolationService } from 'src/engine/core-modules/r26-prod/batch2/f09-rebac-isolation/f09-rebac-isolation.service';
import { TypeOrmR26Batch2StateRepository } from 'src/engine/core-modules/r26-prod/batch2/repositories/r26-batch2-state.repository';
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

describe('R26-F09 R22 Authzed ReBAC & Tenant Isolation (Production 4-Layer Suite)', () => {
  const secret = 'r26-f09-test-signing-secret-at-least-32-chars-long';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let store: TypeOrmR26Batch2StateRepository;
  let service: R26F09RebacIsolationService;
  let controller: R26F09RebacIsolationController;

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

    const f06Repo = createMockTypeOrmRepo<R26F06HybridSearchStateEntity>();
    const f07Repo = createMockTypeOrmRepo<R26F07WebRtcDialerStateEntity>();
    const f08Repo = createMockTypeOrmRepo<R26F08CrmMigratorStateEntity>();
    const f09Repo = createMockTypeOrmRepo<R26F09RebacIsolationStateEntity>();
    const f10Repo = createMockTypeOrmRepo<R26F10AiRouterDlpStateEntity>();
    const ledgerRepo = createMockTypeOrmRepo<R26Batch2UsageLedgerEntity>();
    const ckptRepo = createMockTypeOrmRepo<R26Batch2CheckpointEntity>();

    store = new TypeOrmR26Batch2StateRepository(
      f06Repo as unknown as Repository<R26F06HybridSearchStateEntity>,
      f07Repo as unknown as Repository<R26F07WebRtcDialerStateEntity>,
      f08Repo as unknown as Repository<R26F08CrmMigratorStateEntity>,
      f09Repo as unknown as Repository<R26F09RebacIsolationStateEntity>,
      f10Repo as unknown as Repository<R26F10AiRouterDlpStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch2UsageLedgerEntity>,
      ckptRepo as unknown as Repository<R26Batch2CheckpointEntity>,
    );
    service = new R26F09RebacIsolationService(store);
    controller = new R26F09RebacIsolationController(authGuard, service);
  });

  it('evaluates transitive Zanzibar ReBAC tuples with idempotency replay, ZedToken SHA-256 digest, and CloudEvent 1.0', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const payload = {
      policyName: 'EMEA Enterprise Deal Isolation',
      namespace: 'crm/opportunity',
      tuples: [
        {
          objectType: 'team',
          objectId: 'emea-sales',
          relation: 'member',
          subjectType: 'user',
          subjectId: 'rep-42',
          tenantId: 'ws-alpha',
        },
        {
          objectType: 'folder',
          objectId: 'q4-deals',
          relation: 'editor',
          subjectType: 'team',
          subjectId: 'emea-sales',
          subjectRelation: 'member',
          tenantId: 'ws-alpha',
        },
      ],
      namespaceRules: [
        {
          from: 'folder:q4-deals#editor',
          to: 'deal:opp-900#viewer',
          tenantId: 'ws-alpha',
          description: 'Folder editors inherit viewer access on child deals',
        },
      ],
      checkPermission: {
        objectType: 'deal',
        objectId: 'opp-900',
        relation: 'viewer',
        subjectType: 'user',
        subjectId: 'rep-42',
      },
    };

    const created = await controller.create(req, payload, 'idem-f09-001');
    expect(created.feature).toBe('R26-F09');
    expect(created.domain).toBe('OWN-19');
    expect(created.replayed).toBe(false);
    expect(created.record.status).toBe('ACTIVE');
    expect(created.isolationAudit.isolated).toBe(true);
    expect(created.isolationAudit.code).toBe('ISOLATION_VERIFIED');
    expect(created.isolationAudit.severity).toBe('NONE');
    expect(created.canonicalTuples).toEqual([
      'team:emea-sales#member@user:rep-42',
      'folder:q4-deals#editor@team:emea-sales#member',
    ]);
    expect(created.evaluation).toEqual({
      allowed: true,
      decision: 'ALLOW',
      reason: 'TRANSITIVE_INHERITANCE_MATCH',
      objectKey: 'deal:opp-900#viewer',
      subjectKey: 'user:rep-42',
      transitiveHops: 2,
      derivationPath: [
        'team:emea-sales#member',
        'folder:q4-deals#editor',
        'deal:opp-900#viewer',
      ],
    });
    expect(created.zedTokenDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(created.zedToken).toBe(`zed_v1_${created.zedTokenDigestSha256}`);
    expect(created.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.r22_authzed_rebac_tenant_isolation.v1',
    );
    expect(created.latencyMs).toBeGreaterThan(0);

    // Idempotent replay returns exact same record without creating duplicate
    const replayed = await controller.create(req, payload, 'idem-f09-001');
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);

    // List and getOne verify persistence
    const listed = await controller.list(req);
    expect(listed.count).toBe(1);
    const fetched = await controller.getOne(req, created.record.id);
    expect(fetched.record.id).toBe(created.record.id);
  });

  it('supports optimistic locking PATCH (409 on stale version), SSE progress stream, and cascading DELETE with immutable usage ledger', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(
      req,
      {
        policyName: 'Core Namespace Guard',
        namespace: 'crm/account',
        tuples: [
          {
            objectType: 'account',
            objectId: 'acc-1',
            relation: 'owner',
            subjectType: 'user',
            subjectId: 'ae-1',
            tenantId: 'ws-alpha',
          },
        ],
        namespaceRules: [],
      },
      'idem-f09-002',
    );

    const updated = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      policyName: 'Core Namespace Guard v2',
      checkPermission: {
        objectType: 'account',
        objectId: 'acc-1',
        relation: 'owner',
        subjectType: 'user',
        subjectId: 'ae-unauthorized',
      },
    });
    expect(updated.record.version).toBe(2);
    expect(updated.evaluation?.allowed).toBe(false);
    expect(updated.evaluation?.decision).toBe('DENY');
    expect(updated.evaluation?.reason).toBe('NO_VALID_RELATION_PATH');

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

    // Cascading delete removes checkpoints, while usage ledger retains consumed units
    const deleted = await controller.remove(req, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usage = await controller.usage(req);
    expect(usage.totalUnits).toBe(2);
    expect(usage.totalEvents).toBe(3); // CREATE + UPDATE + DELETE(0)

    // Deleted record returns 404 on stream and getOne
    await expect(controller.getOne(req, created.record.id)).rejects.toThrow(
      NotFoundException,
    );
    await expect(controller.stream(req, created.record.id)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('rejects cyclic ReBAC permission inheritance graphs with 400 CYCLIC_REBAC_INHERITANCE', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    let caughtError: unknown;
    try {
      await controller.create(
        req,
        {
          policyName: 'Cyclic Inheritance Policy',
          namespace: 'crm/deal',
          tuples: [
            {
              objectType: 'group',
              objectId: 'g-a',
              relation: 'member',
              subjectType: 'user',
              subjectId: 'u-1',
              tenantId: 'ws-alpha',
            },
          ],
          namespaceRules: [
            {
              from: 'group:g-a#member',
              to: 'group:g-b#member',
              tenantId: 'ws-alpha',
            },
            {
              from: 'group:g-b#member',
              to: 'group:g-a#member',
              tenantId: 'ws-alpha',
            },
          ],
        },
        'idem-f09-cycle',
      );
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(BadRequestException);
    const response = (caughtError as BadRequestException).getResponse() as {
      code: string;
      cycleNodes: string[];
    };
    expect(response.code).toBe('CYCLIC_REBAC_INHERITANCE');
    expect(response.cycleNodes).toEqual([
      'group:g-a#member',
      'group:g-b#member',
    ]);
  });

  it('detects cross-tenant tuple leakage and fails closed with ISOLATION_BREACH_BLOCKED severity CRITICAL', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const breached = await controller.create(
      req,
      {
        policyName: 'Cross-Tenant Leak Probe',
        namespace: 'crm/opportunity',
        tuples: [
          {
            objectType: 'deal',
            objectId: 'opp-secret',
            relation: 'viewer',
            subjectType: 'user',
            subjectId: 'intruder-99',
            tenantId: 'ws-beta',
            subjectTenantId: 'ws-gamma',
          },
        ],
        namespaceRules: [
          {
            from: 'deal:opp-secret#viewer',
            to: 'deal:opp-secret#editor',
            tenantId: 'ws-beta',
          },
        ],
        checkPermission: {
          objectType: 'deal',
          objectId: 'opp-secret',
          relation: 'viewer',
          subjectType: 'user',
          subjectId: 'intruder-99',
        },
      },
      'idem-f09-breach',
    );

    expect(breached.record.status).toBe('FAILED');
    expect(breached.isolationAudit.isolated).toBe(false);
    expect(breached.isolationAudit.code).toBe('ISOLATION_BREACH_BLOCKED');
    expect(breached.isolationAudit.severity).toBe('CRITICAL');
    expect(breached.isolationAudit.failClosed).toBe(true);
    expect(breached.isolationAudit.breachCount).toBe(3);
    expect(breached.evaluation).toEqual({
      allowed: false,
      decision: 'DENY',
      reason: 'ISOLATION_BREACH_BLOCKED',
      objectKey: 'deal:opp-secret#viewer',
      subjectKey: 'user:intruder-99',
      transitiveHops: 0,
      derivationPath: [],
    });
  });

  it('enforces fail-closed auth (401), RBAC (403), Zod validation (400), cross-tenant 404 isolation, and per-tenant SES-2 degraded fallback', async () => {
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
          policyName: 'Viewer Blocked',
          namespace: 'crm/account',
          tuples: [
            {
              objectType: 'account',
              objectId: 'acc-1',
              relation: 'viewer',
              subjectType: 'user',
              subjectId: 'u-1',
              tenantId: 'ws-alpha',
            },
          ],
        },
        'idem-f09-viewer',
      ),
    ).rejects.toThrow(ForbiddenException);

    // Invalid Zod payload -> 400
    const alphaReq = makeAuthReq('ws-alpha', 'user-op-1');
    const betaReq = makeAuthReq('ws-beta', 'user-op-2');
    await expect(
      controller.create(alphaReq, { policyName: 'x', tuples: [] }, 'idem-bad'),
    ).rejects.toThrow(BadRequestException);

    // Per-tenant degraded mode affects ONLY ws-alpha, not ws-beta
    await controller.setDegradedMode(alphaReq, { degraded: true });

    const degradedRes = await controller.create(
      alphaReq,
      {
        policyName: 'Degraded Local ReBAC Snapshot',
        namespace: 'crm/opportunity',
        tuples: [
          {
            objectType: 'deal',
            objectId: 'opp-1',
            relation: 'viewer',
            subjectType: 'user',
            subjectId: 'rep-1',
            tenantId: 'ws-alpha',
          },
        ],
        namespaceRules: [],
      },
      'idem-f09-degraded',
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
        policyName: 'Beta Isolated Normal',
        namespace: 'crm/opportunity',
        tuples: [
          {
            objectType: 'deal',
            objectId: 'opp-beta',
            relation: 'viewer',
            subjectType: 'user',
            subjectId: 'rep-beta',
            tenantId: 'ws-beta',
          },
        ],
        namespaceRules: [],
      },
      'idem-f09-beta',
    );
    expect((betaRes.record as R26StateRow).status).toBe('ACTIVE');
    expect(betaRes.fallback).toBeUndefined();
  });
});
