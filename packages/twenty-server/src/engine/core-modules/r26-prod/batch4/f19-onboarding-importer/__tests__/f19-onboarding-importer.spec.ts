import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  type R26Batch4CheckpointEntity,
  type R26Batch4UsageLedgerEntity,
  type R26F16ApiKeyGrantStateEntity,
  type R26F17StoragePartitionCatalogStateEntity,
  type R26F18SecurityAuditLedgerStateEntity,
  type R26F19OnboardingProgressStateEntity,
  type R26F20BillingEntitlementStateEntity,
} from 'src/engine/core-modules/r26-prod/batch4/entities/r26-batch4.entities';
import { R26F19OnboardingImporterController } from 'src/engine/core-modules/r26-prod/batch4/f19-onboarding-importer/f19-onboarding-importer.controller';
import { R26F19OnboardingImporterService } from 'src/engine/core-modules/r26-prod/batch4/f19-onboarding-importer/f19-onboarding-importer.service';
import { TypeOrmR26Batch4StateRepository } from 'src/engine/core-modules/r26-prod/batch4/repositories/r26-batch4-state.repository';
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

describe('R26-F19 Zero-Friction Importer & Interactive Templates (Production 4-Layer Suite)', () => {
  const secret = 'r26-f19-test-signing-secret-at-least-32-chars-019';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let store: TypeOrmR26Batch4StateRepository;
  let service: R26F19OnboardingImporterService;
  let controller: R26F19OnboardingImporterController;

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

  const makeValidImportPayload = (overrides: Record<string, unknown> = {}) => ({
    templateId: 'b2b-saas-crm',
    importName: 'Q4 Enterprise Contacts Migration',
    sourceColumns: ['Work Email', 'Contact Name', 'Company', 'Title', 'Notes'],
    fieldMappings: {},
    sampleRows: [
      {
        'Work Email': 'alice@acme.io',
        'Contact Name': 'Alice Rivera',
        Company: 'Acme Corp',
        Title: 'VP Sales',
        Notes: 'VIP',
      },
      {
        'Work Email': 'bob@globex.io',
        'Contact Name': 'Bob Chen',
        Company: 'Globex Inc',
        Title: 'CRO',
        Notes: 'Warm lead',
      },
    ],
    dedupeKeyField: 'email',
    correlationId: 'corr-f19-9001',
    ...overrides,
  });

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

    const f16Repo = createMockTypeOrmRepo<R26F16ApiKeyGrantStateEntity>();
    const f17Repo =
      createMockTypeOrmRepo<R26F17StoragePartitionCatalogStateEntity>();
    const f18Repo =
      createMockTypeOrmRepo<R26F18SecurityAuditLedgerStateEntity>();
    const f19Repo =
      createMockTypeOrmRepo<R26F19OnboardingProgressStateEntity>();
    const f20Repo =
      createMockTypeOrmRepo<R26F20BillingEntitlementStateEntity>();
    const ledgerRepo = createMockTypeOrmRepo<R26Batch4UsageLedgerEntity>();
    const ckptRepo = createMockTypeOrmRepo<R26Batch4CheckpointEntity>();

    store = new TypeOrmR26Batch4StateRepository(
      f16Repo as unknown as Repository<R26F16ApiKeyGrantStateEntity>,
      f17Repo as unknown as Repository<R26F17StoragePartitionCatalogStateEntity>,
      f18Repo as unknown as Repository<R26F18SecurityAuditLedgerStateEntity>,
      f19Repo as unknown as Repository<R26F19OnboardingProgressStateEntity>,
      f20Repo as unknown as Repository<R26F20BillingEntitlementStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch4UsageLedgerEntity>,
      ckptRepo as unknown as Repository<R26Batch4CheckpointEntity>,
    );
    service = new R26F19OnboardingImporterService(store);
    controller = new R26F19OnboardingImporterController(authGuard, service);
  });

  it('creates an onboarding import with template auto-scoring, CloudEvent 1.0, <1200ms LCP budget, catalog listing, and idempotency replay', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const catalog = await controller.listTemplates(req);
    expect(catalog.count).toBeGreaterThanOrEqual(4);
    expect(catalog.templates.map((t) => t.id)).toContain('b2b-saas-crm');

    const payload = makeValidImportPayload();
    const created = await controller.create(req, payload, 'idem-f19-001');

    expect(created.feature).toBe('R26-F19');
    expect(created.replayed).toBe(false);
    expect(created.record.status).toBe('ACTIVE');
    expect(created.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(created.onboardingState).toBe('TEMPLATE_SELECTED');
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.zero_friction_importer_interactive_templates.v1',
    );
    expect(created.mappingScore.completionPct).toBe(100);
    expect(created.mappingScore.unmappedRequiredFields).toEqual([]);
    expect(created.mappingScore.unmappedSourceColumns).toEqual(['Notes']);
    expect(created.mappingScore.readyForImport).toBe(true);
    expect(created.dryRunSummary.passed).toBe(true);
    expect(created.dryRunSummary.totalRows).toBe(2);
    expect(created.dryRunSummary.validRows).toBe(2);
    expect(created.latencyMs).toBeGreaterThan(0);
    expect(created.lcpBudgetMs).toBe(1200);
    expect(created.lcpBudgetMet).toBe(true);

    // Idempotency replay returns exact same record without creating duplicate
    const replayed = await controller.create(req, payload, 'idem-f19-001');
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);

    const listed = await controller.list(req);
    expect(listed.count).toBe(1);
    expect(listed.records[0].id).toBe(created.record.id);
  });

  it('enforces progressive disclosure state machine transitions, rejects invalid jumps (400), enforces 409 optimistic locking, streams SSE, and performs cascading DELETE with immutable ledger', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(
      req,
      makeValidImportPayload(),
      'idem-f19-flow',
    );

    // Invalid jump: TEMPLATE_SELECTED -> IMPORTED -> 400 INVALID_ONBOARDING_TRANSITION
    let jumpError: unknown;
    try {
      await controller.update(req, created.record.id, {
        expectedVersion: 1,
        onboardingState: 'IMPORTED',
      });
    } catch (error) {
      jumpError = error;
    }
    expect(jumpError).toBeInstanceOf(BadRequestException);
    expect(
      (jumpError as BadRequestException).getResponse() as { code: string },
    ).toMatchObject({ code: 'INVALID_ONBOARDING_TRANSITION' });

    // TEMPLATE_SELECTED -> FIELD_MAPPING
    const mapped = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      onboardingState: 'FIELD_MAPPING',
    });
    expect(mapped.record.version).toBe(2);
    expect(mapped.record.status).toBe('ACTIVE');
    expect(mapped.onboardingState).toBe('FIELD_MAPPING');

    // Stale expectedVersion -> 409 ConflictException
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        onboardingState: 'DRY_RUN_VALIDATED',
      }),
    ).rejects.toThrow(ConflictException);

    // FIELD_MAPPING -> DRY_RUN_VALIDATED
    const validated = await controller.update(req, created.record.id, {
      expectedVersion: 2,
      onboardingState: 'DRY_RUN_VALIDATED',
    });
    expect(validated.record.version).toBe(3);
    expect(validated.onboardingState).toBe('DRY_RUN_VALIDATED');

    // DRY_RUN_VALIDATED -> IMPORTED
    const imported = await controller.update(req, created.record.id, {
      expectedVersion: 3,
      onboardingState: 'IMPORTED',
    });
    expect(imported.record.version).toBe(4);
    expect(imported.record.status).toBe('COMPLETED');
    expect(imported.onboardingState).toBe('IMPORTED');

    // Terminal IMPORTED cannot transition back to FIELD_MAPPING
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 4,
        onboardingState: 'FIELD_MAPPING',
      }),
    ).rejects.toThrow(BadRequestException);

    // SSE stream returns checkpoints and final state frame
    const sse = await controller.stream(req, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('ONBOARDING_FIELD_MAPPING');
    expect(sse).toContain('ONBOARDING_DRY_RUN_VALIDATED');
    expect(sse).toContain('ONBOARDING_IMPORTED');
    expect(sse).toContain('event: state');

    // Cascading delete removes checkpoints while usage ledger retains consumed units
    const deleted = await controller.remove(req, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(4);

    const usage = await controller.usage(req);
    expect(usage.totalUnits).toBe(4);
    expect(usage.totalEvents).toBe(5);
  });

  it('blocks IMPORTED when required fields remain unmapped and detects duplicate emails & invalid rows deterministically in dry-run', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(
      req,
      makeValidImportPayload({
        sourceColumns: ['Work Email', 'Misc Column'],
        sampleRows: [
          { 'Work Email': 'dup@acme.io', 'Misc Column': 'Row 0' },
          { 'Work Email': 'DUP@acme.io', 'Misc Column': 'Row 1' },
          { 'Work Email': 'not-an-email', 'Misc Column': 'Row 2' },
        ],
      }),
      'idem-f19-unmapped',
    );

    expect(created.mappingScore.completionPct).toBe(33);
    expect(created.mappingScore.unmappedRequiredFields).toEqual([
      'full_name',
      'company_name',
    ]);
    expect(created.mappingScore.readyForImport).toBe(false);

    // Dry-run deterministically detects duplicate email and invalid email format
    expect(created.dryRunSummary.passed).toBe(false);
    expect(created.dryRunSummary.duplicateCount).toBe(1);
    expect(created.dryRunSummary.duplicateKeys).toEqual(['dup@acme.io']);
    expect(created.dryRunSummary.errorCountsByCode.DUPLICATE_KEY).toBe(1);
    expect(created.dryRunSummary.errorCountsByCode.INVALID_EMAIL_FORMAT).toBe(
      1,
    );
    expect(
      created.dryRunSummary.errorCountsByCode.MISSING_REQUIRED_VALUE,
    ).toBeGreaterThan(0);

    // Advance to FIELD_MAPPING -> DRY_RUN_VALIDATED
    await controller.update(req, created.record.id, {
      expectedVersion: 1,
      onboardingState: 'FIELD_MAPPING',
    });
    await controller.update(req, created.record.id, {
      expectedVersion: 2,
      onboardingState: 'DRY_RUN_VALIDATED',
    });

    // Attempting IMPORTED with unmapped required fields -> 400 UNMAPPED_REQUIRED_FIELDS
    let blockError: unknown;
    try {
      await controller.update(req, created.record.id, {
        expectedVersion: 3,
        onboardingState: 'IMPORTED',
      });
    } catch (error) {
      blockError = error;
    }
    expect(blockError).toBeInstanceOf(BadRequestException);
    const response = (blockError as BadRequestException).getResponse() as {
      code: string;
      unmappedRequiredFields: string[];
    };
    expect(response.code).toBe('UNMAPPED_REQUIRED_FIELDS');
    expect(response.unmappedRequiredFields).toEqual([
      'full_name',
      'company_name',
    ]);

    // Explicitly mapping remaining required fields unblocks IMPORTED
    const unblocked = await controller.update(req, created.record.id, {
      expectedVersion: 3,
      onboardingState: 'IMPORTED',
      sourceColumns: ['Work Email', 'Col A', 'Col B'],
      fieldMappings: {
        'Col A': 'full_name',
        'Col B': 'company_name',
      },
    });
    expect(unblocked.record.status).toBe('COMPLETED');
    expect(unblocked.mappingScore.readyForImport).toBe(true);
    expect(unblocked.mappingScore.completionPct).toBe(100);
  });

  it('enforces fail-closed auth (401), RBAC (403), validation (400), cross-tenant isolation (404), per-tenant [SES-2] degraded fallback, and 429 rate limiting', async () => {
    // Unauthenticated spoofed headers -> 401
    await expect(
      controller.list({
        headers: { 'x-tenant-id': 'ws-alpha', 'x-actor-id': 'attacker' },
      }),
    ).rejects.toThrow(UnauthorizedException);

    // Viewer cannot create (403)
    const viewerReq = makeAuthReq('ws-alpha', 'user-viewer-1', ['viewer']);
    await expect(
      controller.create(viewerReq, makeValidImportPayload(), 'idem-viewer'),
    ).rejects.toThrow(ForbiddenException);

    // Invalid payload -> 400 VALIDATION_ERROR
    const alphaReq = makeAuthReq('ws-alpha', 'user-op-1');
    await expect(
      controller.create(alphaReq, { importName: 'x' }, 'idem-f19-bad-body'),
    ).rejects.toThrow(BadRequestException);

    // Per-tenant degraded mode affects ONLY ws-alpha, not ws-beta
    const betaReq = makeAuthReq('ws-beta', 'user-op-2');
    await controller.setDegradedMode(alphaReq, { degraded: true });

    const degradedRes = await controller.create(
      alphaReq,
      makeValidImportPayload(),
      'idem-f19-degraded',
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
      makeValidImportPayload(),
      'idem-f19-beta',
    );
    expect((betaRes.record as R26StateRow).status).toBe('ACTIVE');
    expect(betaRes.fallback).toBeUndefined();

    // Exhaust 120-token per-tenant bucket synchronously (no setTimeout)
    for (let i = 0; i < 120; i += 1) {
      await service.listOnboardingImports('ws-burst', 10);
    }
    await expect(service.listOnboardingImports('ws-burst', 10)).rejects.toThrow(
      HttpException,
    );
  });
});
