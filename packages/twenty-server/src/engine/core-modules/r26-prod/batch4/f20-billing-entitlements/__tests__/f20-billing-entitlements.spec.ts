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
  type R26Batch4CheckpointEntity,
  type R26Batch4UsageLedgerEntity,
  type R26F16ApiKeyGrantStateEntity,
  type R26F17StoragePartitionCatalogStateEntity,
  type R26F18SecurityAuditLedgerStateEntity,
  type R26F19OnboardingProgressStateEntity,
  type R26F20BillingEntitlementStateEntity,
} from 'src/engine/core-modules/r26-prod/batch4/entities/r26-batch4.entities';
import { R26F20BillingEntitlementsController } from 'src/engine/core-modules/r26-prod/batch4/f20-billing-entitlements/f20-billing-entitlements.controller';
import {
  evaluateWindowedEntitlement,
  R26F20BillingEntitlementsService,
} from 'src/engine/core-modules/r26-prod/batch4/f20-billing-entitlements/f20-billing-entitlements.service';
import { TypeOrmR26Batch4StateRepository } from 'src/engine/core-modules/r26-prod/batch4/repositories/r26-batch4-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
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

describe('R26-F20 Stripe/Usage Metering & Self-Serve Billing (4-Layer Production)', () => {
  const SECRET = 'f20-billing-entitlements-test-signing-secret-32c';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let f20Repo: ReturnType<
    typeof createMockTypeOrmRepo<R26F20BillingEntitlementStateEntity>
  >;
  let ledgerRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch4UsageLedgerEntity>
  >;
  let ckptRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch4CheckpointEntity>
  >;
  let service: R26F20BillingEntitlementsService;
  let controller: R26F20BillingEntitlementsController;

  const makeReq = (
    workspaceId: string,
    sub: string,
    roles: ('viewer' | 'member' | 'operator' | 'admin')[],
  ): R26AuthRequestLike => ({
    headers: {
      authorization: `Bearer ${signR26Token(
        {
          sub,
          workspaceId,
          roles,
          iss: 'rj-twenty-salesforce',
          aud: 'meridian-r26-api',
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        SECRET,
      )}`,
    },
  });

  beforeEach(() => {
    process.env.R26_SIGNING_SECRET = SECRET;
    process.env.R26_ENCRYPTION_KEY = 'f20-encryption-secret-must-be-32-chars!!';
    envService = new R26ProdEnvService();
    authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(async (userId, workspaceId) => ({
          userId,
          workspaceId,
          active: true,
          roles: (userId.startsWith('op-')
            ? ['operator', 'member', 'viewer']
            : userId.startsWith('viewer-')
              ? ['viewer']
              : ['member', 'viewer']) as R26Role[],
        })),
      },
    );

    f20Repo = createMockTypeOrmRepo<R26F20BillingEntitlementStateEntity>();
    ledgerRepo = createMockTypeOrmRepo<R26Batch4UsageLedgerEntity>();
    ckptRepo = createMockTypeOrmRepo<R26Batch4CheckpointEntity>();

    const stateRepo = new TypeOrmR26Batch4StateRepository(
      createMockTypeOrmRepo<R26F16ApiKeyGrantStateEntity>(),
      createMockTypeOrmRepo<R26F17StoragePartitionCatalogStateEntity>(),
      createMockTypeOrmRepo<R26F18SecurityAuditLedgerStateEntity>(),
      createMockTypeOrmRepo<R26F19OnboardingProgressStateEntity>(),
      f20Repo,
      ledgerRepo,
      ckptRepo,
    );

    service = new R26F20BillingEntitlementsService(stateRepo, envService);
    controller = new R26F20BillingEntitlementsController(authGuard, service);
  });

  it('computes exact integer-cents overage and entitlement gate decisions', () => {
    expect(
      evaluateWindowedEntitlement({
        includedUnits: 1000,
        consumedUnits: 800,
        hardCapUnits: 1500,
        basePriceCents: 4900,
        overageUnitPriceCents: 5,
      }),
    ).toMatchObject({
      overageUnits: 0,
      totalInvoiceCents: 4900,
      decision: 'ALLOWED',
    });

    expect(
      evaluateWindowedEntitlement({
        includedUnits: 1000,
        consumedUnits: 1200,
        hardCapUnits: 1500,
        basePriceCents: 4900,
        overageUnitPriceCents: 5,
      }),
    ).toMatchObject({
      overageUnits: 200,
      overageTotalCents: 1000,
      totalInvoiceCents: 5900,
      decision: 'WARN_OVERAGE',
    });

    expect(
      evaluateWindowedEntitlement({
        includedUnits: 1000,
        consumedUnits: 1600,
        hardCapUnits: 1500,
        basePriceCents: 4900,
        overageUnitPriceCents: 5,
      }),
    ).toMatchObject({
      decision: 'BLOCKED_HARD_CAP',
    });
  });

  it('verifies Stripe HMAC webhook, replays idempotently, escalates to hard cap, streams SSE, and preserves immutable ledger on delete', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const opReq = makeReq('tenant-a', 'op-1', ['operator']);
    const webhookBody = JSON.stringify({
      type: 'invoice.paid',
      period: '2026-12',
    });
    const validSig = service.signStripeWebhook(webhookBody);

    const created = await controller.create(
      memberReq,
      {
        planTier: 'PRO',
        meterName: 'api_calls',
        billingPeriod: '2026-12',
        includedUnits: 1000,
        consumedUnits: 900,
        hardCapUnits: 1200,
        basePriceCents: 4900,
        overageUnitPriceCents: 10,
        stripeWebhookPayload: webhookBody,
        stripeWebhookSignature: validSig,
      },
      'idem-f20-001',
    );
    expect(created.replayed).toBe(false);
    expect(created.webhookVerified).toBe(true);
    expect(created.billing.decision).toBe('ALLOWED');

    const replay = await controller.create(
      memberReq,
      {
        planTier: 'PRO',
        meterName: 'api_calls',
        billingPeriod: '2026-12',
        includedUnits: 1000,
        consumedUnits: 900,
        hardCapUnits: 1200,
        basePriceCents: 4900,
        overageUnitPriceCents: 10,
        stripeWebhookPayload: webhookBody,
        stripeWebhookSignature: validSig,
      },
      'idem-f20-001',
    );
    expect(replay.replayed).toBe(true);

    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      additionalUnits: 400,
    });
    expect(updated.billing.decision).toBe('BLOCKED_HARD_CAP');
    expect(updated.record.status).toBe('FAILED');
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 1,
        additionalUnits: 10,
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('BLOCKED_HARD_CAP');

    const usageBefore = await controller.usage(memberReq);
    const deleted = await controller.remove(opReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    const usageAfter = await controller.usage(memberReq);
    expect(usageAfter.totalUnits).toBe(usageBefore.totalUnits);
  });

  it('rejects invalid Stripe signature, auth errors, cross-tenant lookups, and handles degraded mode', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const viewerReq = makeReq('tenant-a', 'viewer-1', ['viewer']);
    const opReq = makeReq('tenant-a', 'op-1', ['operator']);
    const otherTenantReq = makeReq('tenant-b', 'member-2', ['member']);

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(viewerReq, {
        meterName: 'api_calls',
        billingPeriod: '2026-12',
        includedUnits: 100,
        consumedUnits: 10,
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.create(memberReq, {
        meterName: 'api_calls',
        billingPeriod: '2026-12',
        includedUnits: 100,
        consumedUnits: 10,
        stripeWebhookPayload: '{"ok":true}',
        stripeWebhookSignature: '0000deadbeef',
      }),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(opReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      {
        meterName: 'api_calls',
        billingPeriod: '2026-12',
        includedUnits: 100,
        consumedUnits: 50,
      },
      'idem-f20-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.degradedFallback?.degraded_fallback_used).toBe(true);

    await expect(
      controller.getOne(otherTenantReq, degraded.record.id),
    ).rejects.toThrow(NotFoundException);
  });
});
