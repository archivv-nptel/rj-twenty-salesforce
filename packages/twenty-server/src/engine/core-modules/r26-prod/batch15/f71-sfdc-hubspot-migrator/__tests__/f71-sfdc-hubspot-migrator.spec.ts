import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type Repository } from 'typeorm';

import {
  type R26Batch15CheckpointEntity,
  type R26Batch15UsageLedgerEntity,
  type R26F71SfdcHubspotMigratorStateEntity,
} from 'src/engine/core-modules/r26-prod/batch15/entities/r26-batch15.entities';
import { R26F71SfdcHubspotMigratorController } from 'src/engine/core-modules/r26-prod/batch15/f71-sfdc-hubspot-migrator/f71-sfdc-hubspot-migrator.controller';
import {
  F71_ALIAS_ROUTE,
  F71_EVENT_TYPE,
  F71_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch15/f71-sfdc-hubspot-migrator/f71-sfdc-hubspot-migrator.schema';
import { R26F71SfdcHubspotMigratorService } from 'src/engine/core-modules/r26-prod/batch15/f71-sfdc-hubspot-migrator/f71-sfdc-hubspot-migrator.service';
import { TypeOrmR26Batch15StateRepository } from 'src/engine/core-modules/r26-prod/batch15/repositories/r26-batch15-state.repository';
import {
  type R26AuthRequestLike,
  R26ProdAuthGuard,
  signR26Token,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SECRET = 'r26-f71-migrator-test-secret-key-at-least-32-chars!!';

function createMockTypeOrmRepo<T extends { id: string }>() {
  const rows: T[] = [];
  const repo = {
    create: jest.fn((data: Partial<T>) => ({
      id: randomUUID(),
      version: 1,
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
    findOne: jest.fn(
      async (opts: { where: Record<string, unknown> }) =>
        rows.find((row) =>
          Object.entries(opts.where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        ) ?? null,
    ),
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) =>
      opts?.where
        ? rows.filter((row) =>
            Object.entries(opts.where!).every(
              ([k, v]) => (row as Record<string, unknown>)[k] === v,
            ),
          )
        : [...rows],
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
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const matches = Object.entries(criteria).every(
          ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
        );
        if (matches) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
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
    TEST_SECRET,
  );
  return { headers: { authorization: `Bearer ${token}` } };
}

const VALID_MIGRATION_PAYLOAD = {
  jobName: 'Enterprise SFDC Exit Q2',
  sourceCrm: 'SALESFORCE' as const,
  sourceOrgId: '00D5g000008XYZ1',
  migrationMode: 'BULK_API_2_0_RESUMABLE' as const,
  transientOAuthToken: 'sfdc-live-oauth-token-must-never-be-stored-plaintext',
  targetRecordsPerHour: 1_200_000,
  bulkBatchSize: 10_000,
  objects: [
    {
      sourceObject: 'Account',
      targetTable: 'sfdc_accounts',
      dependsOn: [],
      estimatedRowCount: 250_000,
      fieldMappings: [
        { sourceField: 'Name', targetColumn: 'company_name', pgType: 'text' },
        {
          sourceField: 'AnnualRevenue',
          targetColumn: 'annual_revenue',
          pgType: 'numeric(18,2)',
          r38FormulaExpr: 'COALESCE(AnnualRevenue, 0) * 1.0',
        },
      ],
    },
    {
      sourceObject: 'Opportunity',
      targetTable: 'sfdc_opportunities',
      dependsOn: ['Account'],
      estimatedRowCount: 750_000,
      fieldMappings: [
        {
          sourceField: 'StageName',
          targetColumn: 'stage_name',
          pgType: 'text',
        },
        {
          sourceField: 'Amount',
          targetColumn: 'amount_usd',
          pgType: 'numeric(18,2)',
        },
      ],
    },
  ],
};

describe('R26-F71 Zero-Downtime Salesforce & HubSpot One-Click Migrator', () => {
  let controller: R26F71SfdcHubspotMigratorController;
  let f71Mock: ReturnType<
    typeof createMockTypeOrmRepo<R26F71SfdcHubspotMigratorStateEntity>
  >;
  let ledgerMock: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch15UsageLedgerEntity>
  >;
  let ckptMock: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch15CheckpointEntity>
  >;

  beforeEach(() => {
    process.env.R26_SIGNING_SECRET = TEST_SECRET;
    process.env.R26_ENCRYPTION_KEY = TEST_SECRET;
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

    f71Mock = createMockTypeOrmRepo<R26F71SfdcHubspotMigratorStateEntity>();
    ledgerMock = createMockTypeOrmRepo<R26Batch15UsageLedgerEntity>();
    ckptMock = createMockTypeOrmRepo<R26Batch15CheckpointEntity>();
    const noopRepo = createMockTypeOrmRepo<{ id: string }>().repo;

    const stateRepo = new TypeOrmR26Batch15StateRepository(
      f71Mock.repo,
      noopRepo as never,
      noopRepo as never,
      noopRepo as never,
      noopRepo as never,
      ledgerMock.repo,
      ckptMock.repo,
    );

    const service = new R26F71SfdcHubspotMigratorService(stateRepo, envService);
    controller = new R26F71SfdcHubspotMigratorController(authGuard, service);
  });

  it('exposes exact roadmap primary route and slug alias', () => {
    expect(F71_PRIMARY_ROUTE).toBe(
      'api/v2/rj_twenty_salesforce/zero-downtime-salesforce-hubspot-one-click-migrator',
    );
    expect(F71_ALIAS_ROUTE).toBe('api/v2/r26/f71/sfdc-hubspot-migrator');
  });

  it('plans 1M+/hr DAG-ordered migration, encrypts transient OAuth token with AES-256-GCM, and generates PG DDL', async () => {
    const req = buildAuthRequest('tenant-alpha', 'actor-m', ['member']);
    const created = await controller.create(
      req,
      VALID_MIGRATION_PAYLOAD,
      'idem-f71-1',
    );

    expect('plan' in created).toBe(true);
    if (!('plan' in created)) {
      throw new Error('Expected plan response');
    }

    expect(created.plan.topologicalObjectOrder).toEqual([
      'Account',
      'Opportunity',
    ]);
    expect(created.plan.totalEstimatedRecords).toBe(1_000_000);
    expect(created.plan.meetsOneMillionPerHourTarget).toBe(true);
    expect(created.plan.r38FormulaMappingCount).toBe(1);
    expect(created.plan.pgSchemaDdlPreview).toHaveLength(2);
    expect(created.plan.pgSchemaDdlPreview[0]).toContain(
      'CREATE TABLE IF NOT EXISTS "core"."migrated_sfdc_accounts"',
    );
    expect(created.plan.encryptedTransientToken.algorithm).toBe('aes-256-gcm');
    expect(JSON.stringify(created.record.payloadJson)).not.toContain(
      VALID_MIGRATION_PAYLOAD.transientOAuthToken,
    );
    expect(created.cloudEvent.type).toBe(F71_EVENT_TYPE);
  });

  it('rejects circular object dependency graphs via Kahn DAG validation', async () => {
    const req = buildAuthRequest('tenant-alpha', 'actor-m', ['member']);
    const cyclicPayload = {
      ...VALID_MIGRATION_PAYLOAD,
      objects: [
        {
          ...VALID_MIGRATION_PAYLOAD.objects[0],
          dependsOn: ['Opportunity'],
        },
        {
          ...VALID_MIGRATION_PAYLOAD.objects[1],
          dependsOn: ['Account'],
        },
      ],
    };

    await expect(
      controller.create(req, cyclicPayload, 'idem-f71-cycle'),
    ).rejects.toThrow(BadRequestException);
  });

  it('supports idempotent replay, 409 payload conflict, Bulk API 2.0 resume update, SSE stream, and cascading delete', async () => {
    const memberReq = buildAuthRequest('tenant-alpha', 'actor-m', ['member']);
    const operatorReq = buildAuthRequest('tenant-alpha', 'actor-o', [
      'operator',
    ]);

    const first = await controller.create(
      memberReq,
      VALID_MIGRATION_PAYLOAD,
      'idem-f71-crud',
    );
    if (!('record' in first)) {
      throw new Error('Expected created record');
    }

    // Replay identical key
    const replay = await controller.create(
      memberReq,
      VALID_MIGRATION_PAYLOAD,
      'idem-f71-crud',
    );
    expect('replayed' in replay && replay.replayed).toBe(true);

    // Mutated payload with same key -> 409
    await expect(
      controller.create(
        memberReq,
        { ...VALID_MIGRATION_PAYLOAD, targetRecordsPerHour: 2_000_000 },
        'idem-f71-crud',
      ),
    ).rejects.toThrow(ConflictException);

    // Optimistic update with Bulk API 2.0 resume cursor
    const updated = await controller.update(memberReq, first.record.id, {
      expectedVersion: 1,
      resumeCursor: 'bulk2:salesforce:Opportunity:offset=500000',
      migratedRecordCount: 500_000,
      apiLimitHitCount: 2,
    });
    expect(updated.record.version).toBe(2);
    expect(updated.plan.resumeCursor).toBe(
      'bulk2:salesforce:Opportunity:offset=500000',
    );

    // Stale version -> 409
    await expect(
      controller.update(memberReq, first.record.id, {
        expectedVersion: 1,
        status: 'DEGRADED',
      }),
    ).rejects.toThrow(ConflictException);

    // SSE stream
    const sse = await controller.stream(memberReq, first.record.id);
    expect(sse).toContain('event: crm_migration_checkpoint');
    expect(sse).toContain('BULK_API_2_0_RESUMED');

    // Cascading delete + immutable ledger
    const deleted = await controller.remove(operatorReq, first.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);
    expect(ckptMock.rows).toHaveLength(0);

    const usage = await controller.usage(memberReq);
    expect(usage.totalUnits).toBe(3);
    expect(usage.totalEvents).toBe(3);
  });

  it('enforces fail-closed 401/403 RBAC and per-tenant degraded mode', async () => {
    const viewerReq = buildAuthRequest('tenant-alpha', 'actor-v', ['viewer']);
    const memberReq = buildAuthRequest('tenant-alpha', 'actor-m', ['member']);
    const operatorReq = buildAuthRequest('tenant-alpha', 'actor-o', [
      'operator',
    ]);

    await expect(
      controller.create(
        { headers: {} },
        VALID_MIGRATION_PAYLOAD,
        'idem-unauth',
      ),
    ).rejects.toThrow(UnauthorizedException);

    await expect(
      controller.setDegradedMode(viewerReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);

    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      VALID_MIGRATION_PAYLOAD,
      'idem-f71-degraded',
    );
    expect(
      'degraded_fallback_used' in degraded && degraded.degraded_fallback_used,
    ).toBe(true);
  });
});
