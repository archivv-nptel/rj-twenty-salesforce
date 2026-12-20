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
import { R26F08CrmMigratorController } from 'src/engine/core-modules/r26-prod/batch2/f08-crm-migrator/f08-crm-migrator.controller';
import { R26F08CrmMigratorService } from 'src/engine/core-modules/r26-prod/batch2/f08-crm-migrator/f08-crm-migrator.service';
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

describe('R26-F08 Salesforce/HubSpot Zero-Loss Migrator (Production 4-Layer Suite)', () => {
  const secret = 'r26-f08-test-signing-secret-at-least-32-chars-long-008';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let store: TypeOrmR26Batch2StateRepository;
  let service: R26F08CrmMigratorService;
  let controller: R26F08CrmMigratorController;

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
    service = new R26F08CrmMigratorService(store);
    controller = new R26F08CrmMigratorController(authGuard, service);
  });

  it('executes Salesforce sf-v58-to-twenty-v2 ABI lens with 4 isolate hooks, SHA-256 zero-loss reconciliation, CloudEvent 1.0, and idempotency replay', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const payload = {
      migrationName: 'Salesforce Enterprise Q4 Cutover',
      sourceProvider: 'salesforce',
      abiLens: 'sf-v58-to-twenty-v2',
      objects: [
        { id: 'Account', sourceObject: 'Account', targetObject: 'Company' },
        { id: 'Contact', sourceObject: 'Contact', targetObject: 'Person' },
        {
          id: 'Opportunity',
          sourceObject: 'Opportunity',
          targetObject: 'Opportunity',
        },
      ],
      dependencies: [
        { from: 'Account', to: 'Contact' },
        { from: 'Account', to: 'Opportunity' },
      ],
      fieldMappings: [
        {
          sourceField: 'IndustryCode__c',
          targetField: 'industryCode',
          coercion: 'string',
          maxLength: 6,
          required: false,
        },
      ],
      records: [
        {
          externalId: '003SF000001',
          objectType: 'Contact',
          fields: {
            FirstName: 'Ada',
            LastName: 'Lovelace',
            Email: 'ADA@EXAMPLE.COM',
            LegacyBadge__c: 'GOLD-TIER',
          },
        },
        {
          externalId: '001SF000001',
          objectType: 'Account',
          fields: {
            Name: 'Analytical Engines Ltd',
            AnnualRevenue: 250000.5,
            Website: 'https://engines.example',
            NumberOfEmployees: '42',
            IndustryCode__c: 'AEROSPACE_DEFENSE',
          },
        },
      ],
    };

    const created = await controller.create(req, payload, 'idem-f08-sf-001');
    expect(created.feature).toBe('R26-F08');
    expect(created.replayed).toBe(false);
    expect(created.abiLens).toBe('sf-v58-to-twenty-v2');
    expect(created.topologicalOrder).toEqual([
      'Account',
      'Contact',
      'Opportunity',
    ]);
    expect(created.lifecycleHooks.map((h) => h.hook)).toEqual([
      'pre_extract',
      'abi_transform',
      'reconcile_checksum',
      'post_commit',
    ]);

    // Topological ordering places Account before Contact
    expect(created.transformedRecords[0].externalId).toBe('001SF000001');
    expect(created.transformedRecords[0].targetObject).toBe('Company');
    expect(created.transformedRecords[0].twentyFields).toEqual({
      name: 'Analytical Engines Ltd',
      annualRecurringRevenue: 250_000_500_000,
      domainName: 'https://engines.example',
      employees: 42,
      industryCode: 'AEROSP',
    });

    expect(created.transformedRecords[1].externalId).toBe('003SF000001');
    expect(created.transformedRecords[1].twentyFields).toEqual({
      'name.firstName': 'Ada',
      'name.lastName': 'Lovelace',
      'emails.primaryEmail': 'ada@example.com',
    });
    expect(created.transformedRecords[1].preservedUnmappedFields).toEqual({
      LegacyBadge__c: 'GOLD-TIER',
    });

    // Loss-detection warnings captured for truncation and unmapped preserved field
    expect(created.lossWarnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(['STRING_TRUNCATED', 'UNMAPPED_FIELD_PRESERVED']),
    );

    // Zero-loss SHA-256 reconciliation verified
    expect(created.reconciliation.sourceCount).toBe(2);
    expect(created.reconciliation.targetCount).toBe(2);
    expect(created.reconciliation.rowParityVerified).toBe(true);
    expect(created.reconciliation.checksumMatch).toBe(true);
    expect(created.reconciliation.zeroLossVerified).toBe(true);
    expect(created.reconciliation.sourceManifestDigest).toMatch(
      /^[a-f0-9]{64}$/,
    );
    expect(created.reconciliation.targetManifestDigest).toBe(
      created.reconciliation.sourceManifestDigest,
    );

    expect(created.record.status).toBe('COMPLETED');
    expect(created.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.salesforce_hubspot_zero_loss_migrator.v1',
    );
    expect(created.latencyMs).toBeGreaterThan(0);

    // Idempotency replay returns identical record without duplicating state
    const replayed = await controller.create(req, payload, 'idem-f08-sf-001');
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);
  });

  it('executes HubSpot hs-v3-to-twenty-v2 ABI lens with currency, boolean, and ISO date coercions', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(
      req,
      {
        migrationName: 'HubSpot Deals Zero-Loss Import',
        sourceProvider: 'hubspot',
        abiLens: 'hs-v3-to-twenty-v2',
        objects: [
          { id: 'Company', sourceObject: 'companies', targetObject: 'Company' },
          { id: 'Deal', sourceObject: 'deals', targetObject: 'Opportunity' },
        ],
        dependencies: [{ from: 'Company', to: 'Deal' }],
        records: [
          {
            externalId: 'hs-deal-99',
            objectType: 'Deal',
            fields: {
              hs_object_id: 'hs-deal-99',
              amount: '$15,250.25',
              dealstage: 'closedwon',
              closedate: '2026-12-18T10:30:00Z',
              hs_is_closed: 'true',
            },
          },
        ],
      },
      'idem-f08-hs-001',
    );

    expect(created.abiLens).toBe('hs-v3-to-twenty-v2');
    expect(created.reconciliation.zeroLossVerified).toBe(true);
    expect(created.transformedRecords[0].targetObject).toBe('Opportunity');
    expect(created.transformedRecords[0].twentyFields).toEqual({
      externalId: 'hs-deal-99',
      'amount.amountMicros': 15_250_250_000,
      stage: 'closedwon',
      closeDate: '2026-12-18T10:30:00.000Z',
      isClosed: true,
    });
  });

  it('supports CRUD lifecycle, optimistic locking 409, SSE progress stream, and cascading DELETE with immutable ledger', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(
      req,
      {
        migrationName: 'Salesforce Accounts Wave 1',
        sourceProvider: 'salesforce',
        abiLens: 'sf-v58-to-twenty-v2',
        objects: [
          { id: 'Account', sourceObject: 'Account', targetObject: 'Company' },
        ],
        dependencies: [],
        records: [
          {
            externalId: '001SF-A1',
            objectType: 'Account',
            fields: { Name: 'Acme Corp' },
          },
        ],
      },
      'idem-f08-crud-001',
    );

    const listed = await controller.list(req);
    expect(listed.count).toBe(1);
    expect(listed.records[0].id).toBe(created.record.id);

    const fetched = await controller.getOne(req, created.record.id);
    expect(fetched.record.id).toBe(created.record.id);

    const updated = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      migrationName: 'Salesforce Accounts Wave 1 (Verified)',
    });
    expect(updated.record.version).toBe(2);

    // Stale expectedVersion -> 409 ConflictException
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        migrationName: 'Stale Write',
      }),
    ).rejects.toThrow(ConflictException);

    // SSE stream returns checkpoint + state frames
    const sse = await controller.stream(req, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('event: state');

    // Cascading delete removes checkpoints, immutable usage ledger preserves consumed units
    const deleted = await controller.remove(req, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usage = await controller.usage(req);
    expect(usage.totalUnits).toBe(2);
    expect(usage.totalEvents).toBe(3); // CREATE(1) + UPDATE(1) + DELETE(0)
  });

  it('rejects cyclic object dependency graphs (Account -> Contact -> Account) with 400 CYCLIC_MIGRATION_GRAPH', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    try {
      await controller.create(
        req,
        {
          migrationName: 'Cyclic Bad Migration',
          sourceProvider: 'salesforce',
          abiLens: 'sf-v58-to-twenty-v2',
          objects: [
            { id: 'Account', sourceObject: 'Account', targetObject: 'Company' },
            { id: 'Contact', sourceObject: 'Contact', targetObject: 'Person' },
          ],
          dependencies: [
            { from: 'Account', to: 'Contact' },
            { from: 'Contact', to: 'Account' },
          ],
          records: [
            {
              externalId: '001SF-CYC',
              objectType: 'Account',
              fields: { Name: 'Loop Inc' },
            },
          ],
        },
        'idem-f08-cycle',
      );
      throw new Error('Expected cyclic migration graph to be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      const response = (error as BadRequestException).getResponse() as Record<
        string,
        unknown
      >;
      expect(response.code).toBe('CYCLIC_MIGRATION_GRAPH');
      expect(response.cycleNodes).toEqual(['Account', 'Contact']);
    }
  });

  it('enforces fail-closed auth (401), RBAC (403), Zod validation (400), cross-tenant 404, and per-tenant SES-2 degraded fallback', async () => {
    // 401 Unauthenticated spoofed headers
    await expect(
      controller.list({
        headers: { 'x-tenant-id': 'ws-alpha', 'x-actor-id': 'attacker' },
      }),
    ).rejects.toThrow(UnauthorizedException);

    // 403 Viewer cannot create migrations
    const viewerReq = makeAuthReq('ws-alpha', 'user-viewer-1', ['viewer']);
    await expect(
      controller.create(
        viewerReq,
        {
          migrationName: 'Viewer Blocked',
          sourceProvider: 'salesforce',
          abiLens: 'sf-v58-to-twenty-v2',
          objects: [
            { id: 'Account', sourceObject: 'Account', targetObject: 'Company' },
          ],
          records: [
            {
              externalId: '001SF-V1',
              objectType: 'Account',
              fields: { Name: 'Blocked Co' },
            },
          ],
        },
        'idem-viewer',
      ),
    ).rejects.toThrow(ForbiddenException);

    // 400 Zod validation error on malformed payload
    const alphaReq = makeAuthReq('ws-alpha', 'user-op-1');
    await expect(
      controller.create(
        alphaReq,
        {
          migrationName: 'X',
          sourceProvider: 'invalid-crm',
          abiLens: 'unknown-lens',
          objects: [],
          records: [],
        },
        'idem-invalid-zod',
      ),
    ).rejects.toThrow(BadRequestException);

    // Per-tenant SES-2 degraded mode affects ONLY ws-alpha, not ws-beta
    const betaReq = makeAuthReq('ws-beta', 'user-op-2');
    await controller.setDegradedMode(alphaReq, { degraded: true });

    const degradedRes = await controller.create(
      alphaReq,
      {
        migrationName: 'Degraded Offline Staging',
        sourceProvider: 'salesforce',
        abiLens: 'sf-v58-to-twenty-v2',
        objects: [
          { id: 'Account', sourceObject: 'Account', targetObject: 'Company' },
        ],
        records: [
          {
            externalId: '001SF-DEG',
            objectType: 'Account',
            fields: { Name: 'Staged Corp' },
          },
        ],
      },
      'idem-f08-degraded',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');
    expect(degradedRes.fallback?.degraded_fallback_used).toBe(true);
    expect(degradedRes.fallback?.code).toBe('OWN16_PROVIDER_UNAVAILABLE');
    expect(degradedRes.lifecycleHooks[3].status).toBe('DEGRADED_STAGED');

    // Cross-tenant read from ws-beta -> 404 NotFoundException
    await expect(
      controller.getOne(betaReq, degradedRes.record.id),
    ).rejects.toThrow(NotFoundException);

    // ws-beta remains healthy and unaffected
    const betaRes = await controller.create(
      betaReq,
      {
        migrationName: 'Beta Healthy Migration',
        sourceProvider: 'hubspot',
        abiLens: 'hs-v3-to-twenty-v2',
        objects: [
          { id: 'Company', sourceObject: 'companies', targetObject: 'Company' },
        ],
        records: [
          {
            externalId: 'hs-co-1',
            objectType: 'Company',
            fields: { name: 'Beta Healthy LLC' },
          },
        ],
      },
      'idem-f08-beta',
    );
    expect((betaRes.record as R26StateRow).status).toBe('COMPLETED');
    expect(betaRes.fallback).toBeUndefined();
  });
});
