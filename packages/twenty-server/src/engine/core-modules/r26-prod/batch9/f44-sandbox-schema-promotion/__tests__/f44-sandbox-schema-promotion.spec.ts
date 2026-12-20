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
  type R26Batch9CheckpointEntity,
  type R26Batch9UsageLedgerEntity,
  type R26F41PolymorphicObjectRollupStateEntity,
  type R26F42FormulaDagFieldStateEntity,
  type R26F43BitemporalRecordHistoryStateEntity,
  type R26F44SandboxSchemaPromotionStateEntity,
  type R26F45HierarchicalForecastStateEntity,
} from 'src/engine/core-modules/r26-prod/batch9/entities/r26-batch9.entities';
import { R26F44SandboxSchemaPromotionController } from 'src/engine/core-modules/r26-prod/batch9/f44-sandbox-schema-promotion/f44-sandbox-schema-promotion.controller';
import {
  computeDeclarativeSchemaDiff,
  F44_EVENT_TYPE,
  R26F44SandboxSchemaPromotionService,
} from 'src/engine/core-modules/r26-prod/batch9/f44-sandbox-schema-promotion/f44-sandbox-schema-promotion.service';
import { TypeOrmR26Batch9StateRepository } from 'src/engine/core-modules/r26-prod/batch9/repositories/r26-batch9-state.repository';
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
    create: jest.fn((data: Partial<T>) =>
      Object.assign(
        {
          id: randomUUID(),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        data,
      ),
    ),
    save: jest.fn(async (entity: T) => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = Object.assign({}, entity);
      } else {
        rows.push(Object.assign({}, entity));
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
            rows[i] = Object.assign({}, rows[i], patch, {
              updatedAt: new Date(),
            });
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

describe('R26-F44 Zero-Downtime Sandbox Environments & Schema Promotion', () => {
  const secret = 'r26-f44-test-signing-secret-at-least-32-chars-001';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let store: TypeOrmR26Batch9StateRepository;
  let service: R26F44SandboxSchemaPromotionService;
  let controller: R26F44SandboxSchemaPromotionController;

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

    const f41Repo =
      createMockTypeOrmRepo<R26F41PolymorphicObjectRollupStateEntity>();
    const f42Repo = createMockTypeOrmRepo<R26F42FormulaDagFieldStateEntity>();
    const f43Repo =
      createMockTypeOrmRepo<R26F43BitemporalRecordHistoryStateEntity>();
    const f44Repo =
      createMockTypeOrmRepo<R26F44SandboxSchemaPromotionStateEntity>();
    const f45Repo =
      createMockTypeOrmRepo<R26F45HierarchicalForecastStateEntity>();
    const ledgerRepo = createMockTypeOrmRepo<R26Batch9UsageLedgerEntity>();
    const ckptRepo = createMockTypeOrmRepo<R26Batch9CheckpointEntity>();

    store = new TypeOrmR26Batch9StateRepository(
      f41Repo as unknown as Repository<R26F41PolymorphicObjectRollupStateEntity>,
      f42Repo as unknown as Repository<R26F42FormulaDagFieldStateEntity>,
      f43Repo as unknown as Repository<R26F43BitemporalRecordHistoryStateEntity>,
      f44Repo as unknown as Repository<R26F44SandboxSchemaPromotionStateEntity>,
      f45Repo as unknown as Repository<R26F45HierarchicalForecastStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch9UsageLedgerEntity>,
      ckptRepo as unknown as Repository<R26Batch9CheckpointEntity>,
    );
    service = new R26F44SandboxSchemaPromotionService(store, envService);
    controller = new R26F44SandboxSchemaPromotionController(authGuard, service);
  });

  it('creates a sandbox schema promotion with deterministic diff, PII seed hash, HMAC attestation, idempotency replay, and CloudEvent', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const payload = {
      sandboxName: 'staging-crm-01',
      sourceSchemaVersion: '2026.1.0',
      targetSchemaVersion: '2026.2.0',
      anonymizePii: true,
      schemaChanges: [
        {
          objectName: 'Opportunity',
          fieldName: 'forecastCategory',
          operation: 'ADD' as const,
          breaking: false,
        },
        {
          objectName: 'Account',
          fieldName: 'segmentTier',
          operation: 'MODIFY' as const,
          breaking: false,
        },
      ],
      allowBreakingChanges: false,
      measuredCloneSeconds: 12,
      slaCloneSeconds: 30,
    };

    const created = await controller.create(req, payload, 'idem-f44-001');
    expect(created.replayed).toBe(false);
    expect(created.feature).toBe('R26-F44');
    expect(created.promotionState).toBe('DRY_RUN_PASSED');
    expect(created.diff.addedCount).toBe(1);
    expect(created.diff.modifiedCount).toBe(1);
    expect(created.diff.droppedCount).toBe(0);
    expect(created.diff.breakingCount).toBe(0);
    expect(created.diff.slaCompliant).toBe(true);
    expect(created.diff.piiAnonymizationSeedSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(created.diff.diffDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(created.diff.hmacAttestation).toMatch(/^[a-f0-9]{64}$/);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(F44_EVENT_TYPE);

    const replayed = await controller.create(req, payload, 'idem-f44-001');
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);
  });

  it('rejects breaking schema changes when allowBreakingChanges is false and computes deterministic digest', () => {
    expect(() =>
      computeDeclarativeSchemaDiff({
        tenantId: 'ws-alpha',
        sandboxName: 'sbx-break',
        sourceSchemaVersion: '1.0.0',
        targetSchemaVersion: '2.0.0',
        anonymizePii: true,
        schemaChanges: [
          {
            objectName: 'Company',
            fieldName: 'legacyCode',
            operation: 'DROP',
            breaking: true,
          },
        ],
        allowBreakingChanges: false,
        measuredCloneSeconds: 10,
        slaCloneSeconds: 30,
        signingSecret: secret,
      }),
    ).toThrow(BadRequestException);

    const allowed = computeDeclarativeSchemaDiff({
      tenantId: 'ws-alpha',
      sandboxName: 'sbx-break',
      sourceSchemaVersion: '1.0.0',
      targetSchemaVersion: '2.0.0',
      anonymizePii: false,
      schemaChanges: [
        {
          objectName: 'Company',
          fieldName: 'legacyCode',
          operation: 'DROP',
          breaking: true,
        },
      ],
      allowBreakingChanges: true,
      measuredCloneSeconds: 35,
      slaCloneSeconds: 30,
      signingSecret: secret,
    });
    expect(allowed.droppedCount).toBe(1);
    expect(allowed.breakingCount).toBe(1);
    expect(allowed.piiAnonymizationSeedSha256).toBeNull();
    expect(allowed.slaCompliant).toBe(false);
  });

  it('supports optimistic locking PATCH, SSE stream, and cascading DELETE preserving immutable usage ledger', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(
      req,
      {
        sandboxName: 'qa-sandbox-2',
        sourceSchemaVersion: '2026.1.0',
        targetSchemaVersion: '2026.1.1',
        schemaChanges: [
          {
            objectName: 'Lead',
            fieldName: 'utmCampaign',
            operation: 'ADD',
            breaking: false,
          },
        ],
      },
      'idem-f44-002',
    );

    const updated = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      promotionState: 'PROMOTED',
      measuredCloneSeconds: 18,
      status: 'COMPLETED',
    });
    expect(updated.record.version).toBe(2);
    expect(updated.promotionState).toBe('PROMOTED');
    expect(updated.record.status).toBe('COMPLETED');
    expect(updated.diff.measuredCloneSeconds).toBe(18);
    expect(updated.diff.slaCompliant).toBe(true);

    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        promotionState: 'ROLLED_BACK',
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(req, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('event: state');

    const deleted = await controller.remove(req, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usage = await controller.usage(req);
    expect(usage.totalUnits).toBe(2);
    expect(usage.totalEvents).toBe(3);
  });

  it('enforces Idempotency-Key validation, fail-closed auth (401), RBAC (403), cross-tenant isolation (404), and degraded fallback', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');

    // Too-short idempotency key -> 400
    await expect(
      controller.create(
        req,
        {
          sandboxName: 'sbx-idem-fail',
          sourceSchemaVersion: '1.0',
          targetSchemaVersion: '1.1',
          schemaChanges: [
            {
              objectName: 'Task',
              fieldName: 'priority',
              operation: 'ADD',
              breaking: false,
            },
          ],
        },
        'abc',
      ),
    ).rejects.toThrow(BadRequestException);

    // Unauthenticated -> 401
    await expect(
      controller.list({
        headers: { 'x-tenant-id': 'ws-alpha' },
      }),
    ).rejects.toThrow(UnauthorizedException);

    // Viewer cannot create -> 403
    const viewerReq = makeAuthReq('ws-alpha', 'user-viewer-1', ['viewer']);
    await expect(
      controller.create(
        viewerReq,
        {
          sandboxName: 'sbx-blocked',
          sourceSchemaVersion: '1.0',
          targetSchemaVersion: '1.1',
          schemaChanges: [
            {
              objectName: 'Company',
              fieldName: 'tier',
              operation: 'ADD',
              breaking: false,
            },
          ],
        },
        'idem-viewer-f44',
      ),
    ).rejects.toThrow(ForbiddenException);

    // Degraded mode isolated per tenant
    const betaReq = makeAuthReq('ws-beta', 'user-op-2');
    await controller.setDegradedMode(req, { degraded: true });

    const degradedRes = await controller.create(
      req,
      {
        sandboxName: 'sbx-degraded',
        sourceSchemaVersion: '2.0',
        targetSchemaVersion: '2.1',
        schemaChanges: [
          {
            objectName: 'Opportunity',
            fieldName: 'healthScore',
            operation: 'ADD',
            breaking: false,
          },
        ],
      },
      'idem-degraded-f44',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');
    expect(degradedRes.promotionState).toBe('DRAFT');
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);

    // Cross-tenant read -> 404
    await expect(
      controller.getOne(betaReq, degradedRes.record.id),
    ).rejects.toThrow(NotFoundException);

    // ws-beta remains ACTIVE without degraded fallback
    const betaRes = await controller.create(
      betaReq,
      {
        sandboxName: 'sbx-beta-ok',
        sourceSchemaVersion: '2.0',
        targetSchemaVersion: '2.1',
        schemaChanges: [
          {
            objectName: 'Opportunity',
            fieldName: 'regionCode',
            operation: 'ADD',
            breaking: false,
          },
        ],
      },
      'idem-beta-f44',
    );
    expect(betaRes.record.status).toBe('ACTIVE');
    expect(
      'fallback' in betaRes && betaRes.fallback?.degraded_fallback_used,
    ).toBe(false);
  });
});
