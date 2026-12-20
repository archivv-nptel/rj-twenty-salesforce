import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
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
import { TypeOrmR26Batch1StateRepository } from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import { R26TenantResilienceGuard } from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type R26MembershipLookupPort,
  R26ProdAuthGuard,
  type R26Role,
  signR26Token,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
import {
  type R26AuthenticatedRequest,
  R26F02DealToCashController,
} from 'src/engine/core-modules/r26-prod/batch1/f02-deal-to-cash/f02-deal-to-cash.controller';
import {
  R26_F02_CLOUD_EVENT_TYPE,
  R26F02DealToCashService,
} from 'src/engine/core-modules/r26-prod/batch1/f02-deal-to-cash/f02-deal-to-cash.service';

interface WhereClause {
  readonly [key: string]: unknown;
}

function matchesWhere<T extends Record<string, unknown>>(
  row: T,
  where?: WhereClause,
): boolean {
  if (!where) {
    return true;
  }
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

/**
 * Lightweight TypeORM Repository test double backed by a test-scoped array
 * so tests exercise the real TypeOrmR26Batch1StateRepository SQL-contract logic.
 */
function createMockTypeOrmRepository<
  T extends { id: string },
>(): Repository<T> {
  const rows: T[] = [];

  const mockRepo = {
    create(partial: Partial<T>): T {
      const now = new Date();
      return {
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
        recordedAt: now,
        ...partial,
      } as unknown as T;
    },
    async save(entity: T): Promise<T> {
      const idx = rows.findIndex((r) => r.id === entity.id);
      const stored = { ...entity } as T;
      if (idx >= 0) {
        rows[idx] = stored;
      } else {
        rows.push(stored);
      }
      return { ...stored };
    },
    async findOne(options: { where?: WhereClause }): Promise<T | null> {
      const found = rows.find((r) =>
        matchesWhere(r as unknown as Record<string, unknown>, options.where),
      );
      return found ? { ...found } : null;
    },
    async find(options?: {
      where?: WhereClause;
      order?: Record<string, 'ASC' | 'DESC'>;
      take?: number;
    }): Promise<T[]> {
      let result = rows
        .filter((r) =>
          matchesWhere(r as unknown as Record<string, unknown>, options?.where),
        )
        .map((r) => ({ ...r }));

      if (options?.order) {
        const entries = Object.entries(options.order);
        result.sort((a, b) => {
          for (const [key, dir] of entries) {
            const av = (a as unknown as Record<string, unknown>)[key];
            const bv = (b as unknown as Record<string, unknown>)[key];
            const aNum = av instanceof Date ? av.getTime() : Number(av ?? 0);
            const bNum = bv instanceof Date ? bv.getTime() : Number(bv ?? 0);
            if (aNum !== bNum) {
              return dir === 'ASC' ? aNum - bNum : bNum - aNum;
            }
          }
          return 0;
        });
      }

      if (options?.take !== undefined) {
        result = result.slice(0, options.take);
      }
      return result;
    },
    async update(
      criteria: WhereClause,
      partial: Partial<T>,
    ): Promise<{ affected: number }> {
      let affected = 0;
      for (let i = 0; i < rows.length; i += 1) {
        if (
          matchesWhere(rows[i] as unknown as Record<string, unknown>, criteria)
        ) {
          rows[i] = {
            ...rows[i],
            ...partial,
            updatedAt: new Date(),
          } as T;
          affected += 1;
        }
      }
      return { affected };
    },
    async delete(criteria: WhereClause): Promise<{ affected: number }> {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (
          matchesWhere(rows[i] as unknown as Record<string, unknown>, criteria)
        ) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    },
  };

  return mockRepo as unknown as Repository<T>;
}

const TEST_SIGNING_SECRET =
  'r26-f02-test-signing-secret-must-be-at-least-32-chars-long';
const TEST_ENCRYPTION_SECRET =
  'r26-f02-test-encryption-secret-must-be-at-least-32-chars-long';

interface TestHarness {
  readonly controller: R26F02DealToCashController;
  readonly service: R26F02DealToCashService;
  readonly stateRepository: TypeOrmR26Batch1StateRepository;
  readonly authGuard: R26ProdAuthGuard;
  readonly makeSignedRequest: (params: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly roles: readonly R26Role[];
    readonly extraHeaders?: Record<string, string>;
  }) => R26AuthenticatedRequest;
}

function createHarness(
  resilienceGuard?: R26TenantResilienceGuard,
): TestHarness {
  const f01Repo =
    createMockTypeOrmRepository<R26F01TerritoryRebacStateEntity>();
  const f02Repo = createMockTypeOrmRepository<R26F02DealToCashStateEntity>();
  const f03Repo =
    createMockTypeOrmRepository<R26F03AccountResearchStateEntity>();
  const f04Repo = createMockTypeOrmRepository<R26F04EmailEdgeSyncStateEntity>();
  const f05Repo =
    createMockTypeOrmRepository<R26F05RevenueForecastStateEntity>();
  const ledgerRepo = createMockTypeOrmRepository<R26Batch1UsageLedgerEntity>();
  const checkpointRepo =
    createMockTypeOrmRepository<R26Batch1CheckpointEntity>();

  const stateRepository = new TypeOrmR26Batch1StateRepository(
    f01Repo,
    f02Repo,
    f03Repo,
    f04Repo,
    f05Repo,
    ledgerRepo,
    checkpointRepo,
  );

  const envService = new R26ProdEnvService({
    get: (key: string): string | undefined => {
      const values: Record<string, string> = {
        R26_SIGNING_SECRET: TEST_SIGNING_SECRET,
        R26_ENCRYPTION_KEY: TEST_ENCRYPTION_SECRET,
        R26_AUTH_ISSUER: 'rj-twenty-salesforce',
        R26_AUTH_AUDIENCE: 'meridian-r26-api',
      };
      return values[key];
    },
  });

  const membershipRoles = new Map<string, readonly R26Role[]>();
  const membershipLookup: R26MembershipLookupPort = {
    findActiveMembership: async (userId: string, workspaceId: string) => {
      const roles = membershipRoles.get(`${workspaceId}:${userId}`);
      if (!roles) {
        return null;
      }
      return {
        userId,
        workspaceId,
        roles,
        active: true,
      };
    },
  };

  const authGuard = new R26ProdAuthGuard(
    envService,
    undefined,
    membershipLookup,
  );

  const service = new R26F02DealToCashService(
    stateRepository,
    resilienceGuard ?? new R26TenantResilienceGuard(),
  );
  const controller = new R26F02DealToCashController(service, authGuard);

  const makeSignedRequest = (params: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly roles: readonly R26Role[];
    readonly extraHeaders?: Record<string, string>;
  }): R26AuthenticatedRequest => {
    membershipRoles.set(`${params.tenantId}:${params.actorId}`, params.roles);
    const token = signR26Token(
      {
        sub: params.actorId,
        workspaceId: params.tenantId,
        roles: [...params.roles],
        iss: 'rj-twenty-salesforce',
        aud: 'meridian-r26-api',
        exp: Math.floor(Date.now() / 1000) + 3_600,
      },
      TEST_SIGNING_SECRET,
    );
    return {
      headers: {
        authorization: `Bearer ${token}`,
        ...params.extraHeaders,
      },
    };
  };

  return {
    controller,
    service,
    stateRepository,
    authGuard,
    makeSignedRequest,
  };
}

describe('R26-F02 Deal-to-Cash R20/R33 Billing & Sign Sync', () => {
  describe('Positive workflows', () => {
    it('creates a sync with Idempotency-Key, computes exact financials + SHA-256 checksum + CloudEvent 1.0, and replays deterministically', async () => {
      const harness = createHarness();
      const req = harness.makeSignedRequest({
        tenantId: 'tenant-alpha',
        actorId: 'user-revops-1',
        roles: ['member'],
      });

      const payload = {
        dealId: 'deal-2026-001',
        billingProvider: 'R20_BILLING',
        signProvider: 'R33_ESIGN',
        currency: 'usd',
        taxRateBps: 1000,
        backpressureBatchSize: 2,
        signerEmail: 'cfo@acme.example',
        lineItems: [
          { sku: 'ENT-SEAT', quantity: 10, unitPriceCents: 15_000 },
          { sku: 'IMPL-PKG', quantity: 1, unitPriceCents: 50_000 },
          { sku: 'SLA-24X7', quantity: 2, unitPriceCents: 12_500 },
        ],
      };

      const created = await harness.controller.createSync(
        req,
        payload,
        'idem-f02-001',
      );

      expect(created.replayed).toBe(false);
      expect(created.checkpointId).toBeTruthy();
      expect(created.degradedFallback).toBeNull();
      expect(created.record.version).toBe(1);
      expect(created.record.status).toBe('ACTIVE');
      expect(created.latencyMs).toBeGreaterThan(0);

      // Exact financial math: 150000 + 50000 + 25000 = 225000 subtotal; 10% tax = 22500; total = 247500
      expect(created.financials.subtotalCents).toBe(225_000);
      expect(created.financials.taxCents).toBe(22_500);
      expect(created.financials.totalCents).toBe(247_500);
      expect(created.financials.currency).toBe('USD');
      expect(created.financials.batchChunkCount).toBe(2);
      expect(created.financials.pipelineChecksumSha256).toMatch(
        /^[a-f0-9]{64}$/,
      );
      expect(created.auditChecksum).toMatch(/^[a-f0-9]{64}$/);

      // CloudEvent 1.0 verification
      expect(created.cloudEvent.specversion).toBe('1.0');
      expect(created.cloudEvent.type).toBe(R26_F02_CLOUD_EVENT_TYPE);
      expect(created.cloudEvent.datacontenttype).toBe('application/json');
      expect(created.cloudEvent.subject).toBe(
        `tenant-alpha/${created.record.id}`,
      );

      // Deterministic idempotent replay
      const replayed = await harness.controller.createSync(
        req,
        payload,
        'idem-f02-001',
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.checkpointId).toBeNull();
      expect(replayed.record.id).toBe(created.record.id);
      expect(replayed.auditChecksum).toBe(created.auditChecksum);

      // Usage ledger only charged once (batchChunkCount = 2 units)
      const usage = await harness.controller.getUsageSummary(req);
      expect(usage.totalUnits).toBe(2);
      expect(usage.totalEvents).toBe(1);
    });

    it('supports list, getById, optimistic PATCH incrementing version, SSE progress stream, and cascading DELETE retaining usage ledger', async () => {
      const harness = createHarness();
      const req = harness.makeSignedRequest({
        tenantId: 'tenant-beta',
        actorId: 'user-revops-2',
        roles: ['member'],
      });

      const created = await harness.controller.createSync(
        req,
        {
          dealId: 'deal-2026-002',
          billingProvider: 'STRIPE',
          signProvider: 'DOCUSIGN',
          currency: 'EUR',
          taxRateBps: 800,
          backpressureBatchSize: 10,
          idempotencyKey: 'idem-f02-002',
          lineItems: [{ sku: 'PRO-PLAN', quantity: 5, unitPriceCents: 10_000 }],
        },
        undefined,
      );

      const list = await harness.controller.listSyncs(req, '25');
      expect(list.count).toBe(1);
      expect(list.items[0]?.id).toBe(created.record.id);

      const fetched = await harness.controller.getSyncById(
        req,
        created.record.id,
      );
      expect(fetched.record.id).toBe(created.record.id);
      expect(fetched.record.version).toBe(1);

      const updated = await harness.controller.updateSync(
        req,
        created.record.id,
        {
          expectedVersion: 1,
          status: 'COMPLETED',
          stageNote: 'Invoice settled and DocuSign envelope countersigned',
          lineItems: [{ sku: 'PRO-PLAN', quantity: 6, unitPriceCents: 10_000 }],
        },
      );
      expect(updated.record.version).toBe(2);
      expect(updated.record.status).toBe('COMPLETED');
      expect(updated.auditChecksum).not.toBe(created.auditChecksum);
      expect(updated.record.payloadJson['subtotalCents']).toBe(60_000);
      expect(updated.record.payloadJson['taxCents']).toBe(4_800);
      expect(updated.record.payloadJson['totalCents']).toBe(64_800);

      // SSE progress stream from real DB checkpoints
      const ssePayload = await harness.controller.streamProgress(
        req,
        created.record.id,
      );
      expect(ssePayload).toContain('event: checkpoint\n');
      expect(ssePayload).toContain('event: sync.snapshot\n');
      expect(ssePayload).toContain('BILLING_AND_SIGN_SYNCED');
      expect(ssePayload).toContain('STAGE_UPDATED');
      expect(ssePayload).toContain(updated.auditChecksum);

      // Usage before delete: 1 (create) + 1 (update) = 2 units
      const usageBeforeDelete = await harness.controller.getUsageSummary(req);
      expect(usageBeforeDelete.totalUnits).toBe(2);
      expect(usageBeforeDelete.totalEvents).toBe(2);

      // Cascading DELETE removes checkpoints; immutable ledger retains consumed units (no refund)
      const deleted = await harness.controller.deleteSync(
        req,
        created.record.id,
      );
      expect(deleted.deleted).toBe(true);
      expect(deleted.checkpointsRemoved).toBe(2);

      const usageAfterDelete = await harness.controller.getUsageSummary(req);
      expect(usageAfterDelete.totalUnits).toBe(2);
      expect(usageAfterDelete.totalEvents).toBe(3);

      await expect(
        harness.controller.getSyncById(req, created.record.id),
      ).rejects.toThrow(NotFoundException);
    });

    it('enables per-tenant degraded-mode [SES-2] deterministic fallback without affecting other tenants', async () => {
      const harness = createHarness();
      const adminAlphaReq = harness.makeSignedRequest({
        tenantId: 'tenant-alpha',
        actorId: 'admin-alpha',
        roles: ['admin'],
      });
      const memberGammaReq = harness.makeSignedRequest({
        tenantId: 'tenant-gamma',
        actorId: 'member-gamma',
        roles: ['member'],
      });

      const toggled = await harness.controller.setDegradedMode(adminAlphaReq, {
        degraded: true,
      });
      expect(toggled.tenantId).toBe('tenant-alpha');
      expect(toggled.degraded).toBe(true);

      const degradedResult = await harness.controller.createSync(
        adminAlphaReq,
        {
          dealId: 'deal-offline-001',
          billingProvider: 'R20_BILLING',
          signProvider: 'R33_ESIGN',
          currency: 'USD',
          backpressureBatchSize: 5,
          lineItems: [
            { sku: 'OFFLINE-SKU', quantity: 2, unitPriceCents: 2_500 },
          ],
        },
        'idem-degraded-1',
      );

      expect(degradedResult.record.status).toBe('DEGRADED');
      expect(degradedResult.degradedFallback).not.toBeNull();
      expect(degradedResult.degradedFallback?.code).toBe(
        'OWN16_PROVIDER_UNAVAILABLE',
      );
      expect(degradedResult.degradedFallback?.degraded_fallback_used).toBe(
        true,
      );
      expect(degradedResult.degradedFallback?.retryable).toBe(true);

      // Unrelated tenant remains healthy
      const healthyResult = await harness.controller.createSync(
        memberGammaReq,
        {
          dealId: 'deal-healthy-001',
          billingProvider: 'R20_BILLING',
          signProvider: 'R33_ESIGN',
          currency: 'USD',
          backpressureBatchSize: 5,
          lineItems: [
            { sku: 'ONLINE-SKU', quantity: 2, unitPriceCents: 2_500 },
          ],
        },
        'idem-healthy-1',
      );
      expect(healthyResult.record.status).toBe('ACTIVE');
      expect(healthyResult.degradedFallback).toBeNull();
    });
  });

  describe('Negative & security workflows', () => {
    it('rejects invalid Zod payloads with 400 BadRequestException', async () => {
      const harness = createHarness();
      const req = harness.makeSignedRequest({
        tenantId: 'tenant-neg',
        actorId: 'user-neg',
        roles: ['member'],
      });

      await expect(
        harness.controller.createSync(
          req,
          {
            dealId: '',
            billingProvider: 'INVALID_BILLING',
            signProvider: 'R33_ESIGN',
            currency: 'US',
            backpressureBatchSize: 999,
            lineItems: [],
          },
          'idem-bad-1',
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        harness.controller.updateSync(req, randomUUID(), {
          expectedVersion: 0,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects stale expectedVersion on PATCH with 409 ConflictException', async () => {
      const harness = createHarness();
      const req = harness.makeSignedRequest({
        tenantId: 'tenant-occ',
        actorId: 'user-occ',
        roles: ['member'],
      });

      const created = await harness.controller.createSync(
        req,
        {
          dealId: 'deal-occ-1',
          billingProvider: 'R20_BILLING',
          signProvider: 'R33_ESIGN',
          currency: 'USD',
          lineItems: [{ sku: 'SKU-1', quantity: 1, unitPriceCents: 1_000 }],
        },
        'idem-occ-1',
      );

      await harness.controller.updateSync(req, created.record.id, {
        expectedVersion: 1,
        stageNote: 'v2 update',
      });

      await expect(
        harness.controller.updateSync(req, created.record.id, {
          expectedVersion: 1,
          stageNote: 'stale write',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('isolates tenants: cross-tenant getById, PATCH, and DELETE return 404 NotFoundException', async () => {
      const harness = createHarness();
      const ownerReq = harness.makeSignedRequest({
        tenantId: 'tenant-owner',
        actorId: 'owner-1',
        roles: ['member'],
      });
      const intruderReq = harness.makeSignedRequest({
        tenantId: 'tenant-intruder',
        actorId: 'intruder-1',
        roles: ['admin'],
      });

      const created = await harness.controller.createSync(
        ownerReq,
        {
          dealId: 'deal-secret-1',
          billingProvider: 'STRIPE',
          signProvider: 'DOCUSIGN',
          currency: 'USD',
          lineItems: [
            { sku: 'SECRET-SKU', quantity: 1, unitPriceCents: 9_900 },
          ],
        },
        'idem-secret-1',
      );

      await expect(
        harness.controller.getSyncById(intruderReq, created.record.id),
      ).rejects.toThrow(NotFoundException);

      await expect(
        harness.controller.updateSync(intruderReq, created.record.id, {
          expectedVersion: 1,
          stageNote: 'unauthorized cross-tenant patch',
        }),
      ).rejects.toThrow(NotFoundException);

      await expect(
        harness.controller.deleteSync(intruderReq, created.record.id),
      ).rejects.toThrow(NotFoundException);
    });

    it('enforces per-tenant rate limiting and throws 429 HttpException on burst', async () => {
      const tightGuard = new R26TenantResilienceGuard(5, 30_000, 3, 0);
      const harness = createHarness(tightGuard);
      const req = harness.makeSignedRequest({
        tenantId: 'tenant-burst',
        actorId: 'user-burst',
        roles: ['viewer'],
      });

      await harness.controller.listSyncs(req);
      await harness.controller.listSyncs(req);
      await harness.controller.listSyncs(req);

      let caughtError: unknown;
      try {
        await harness.controller.listSyncs(req);
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(HttpException);
      expect((caughtError as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
    });

    it('rejects non-admin degraded-mode toggle with 403 ForbiddenException, unauthenticated requests with 401, and spoofed x-tenant-id with 403', async () => {
      const harness = createHarness();
      const nonAdminReq = harness.makeSignedRequest({
        tenantId: 'tenant-sec',
        actorId: 'operator-1',
        roles: ['operator'],
      });

      await expect(
        harness.controller.setDegradedMode(nonAdminReq, { degraded: true }),
      ).rejects.toThrow(ForbiddenException);

      const unauthReq: R26AuthenticatedRequest = {
        headers: {
          'x-tenant-id': 'spoofed-tenant',
          'x-actor-id': 'spoofed-admin',
          'x-actor-roles': 'admin',
        },
      };
      await expect(harness.controller.listSyncs(unauthReq)).rejects.toThrow(
        UnauthorizedException,
      );

      const spoofedTenantReq = harness.makeSignedRequest({
        tenantId: 'tenant-real',
        actorId: 'user-real',
        roles: ['admin'],
        extraHeaders: { 'x-tenant-id': 'tenant-spoofed' },
      });
      await expect(
        harness.controller.listSyncs(spoofedTenantReq),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
