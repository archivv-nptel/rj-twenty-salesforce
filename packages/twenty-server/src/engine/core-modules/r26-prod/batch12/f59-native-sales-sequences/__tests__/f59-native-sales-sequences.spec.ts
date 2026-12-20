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
  type R26Batch12CheckpointEntity,
  type R26Batch12UsageLedgerEntity,
  type R26F56DealDeskApprovalStateEntity,
  type R26F59NativeSalesSequencesStateEntity,
  type R26F57QuoteEsignInvoiceStateEntity,
  type R26F58UsageTierEstimatorStateEntity,
  type R26F60SpeedToLeadRouterStateEntity,
} from 'src/engine/core-modules/r26-prod/batch12/entities/r26-batch12.entities';
import { R26F59NativeSalesSequencesController } from 'src/engine/core-modules/r26-prod/batch12/f59-native-sales-sequences/f59-native-sales-sequences.controller';
import { F59_EVENT_TYPE } from 'src/engine/core-modules/r26-prod/batch12/f59-native-sales-sequences/f59-native-sales-sequences.schema';
import {
  R26F59NativeSalesSequencesService,
  evaluateSalesSequencePlan,
} from 'src/engine/core-modules/r26-prod/batch12/f59-native-sales-sequences/f59-native-sales-sequences.service';
import { TypeOrmR26Batch12StateRepository } from 'src/engine/core-modules/r26-prod/batch12/repositories/r26-batch12-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SIGNING_SECRET = 'r26-batch12-f59-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch12-f59-encryption-key-0123456789abcde';

function createMockTypeOrmRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  const repo = {
    create: jest.fn((data: Partial<T>) => ({
      id: data.id ?? randomUUID(),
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
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      return (
        rows.find((row) =>
          Object.entries(opts.where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(
      async (opts?: { where?: Record<string, unknown>; take?: number }) => {
        const matched = rows.filter((row) =>
          Object.entries(opts?.where ?? {}).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        );
        return opts?.take ? matched.slice(0, opts.take) : matched;
      },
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
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i] as Record<string, unknown>;
        const matches = Object.entries(criteria).every(
          ([k, v]) => row[k] === v,
        );
        if (matches) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };
  return repo as unknown as Repository<T>;
}

function buildReq(
  tenantId: string,
  userId: string,
  roles: R26Role[],
): R26AuthRequestLike {
  const token = signR26Token(
    {
      sub: userId,
      workspaceId: tenantId,
      roles,
      iss: 'rj-twenty-salesforce',
      aud: 'meridian-r26-api',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    TEST_SIGNING_SECRET,
  );
  return { headers: { authorization: `Bearer ${token}` } };
}

describe('R26-F59 Native Multi-Step Sales Sequences via R25 Email Edge', () => {
  const origSigning = process.env.R26_SIGNING_SECRET;
  const origEncryption = process.env.R26_ENCRYPTION_KEY;
  let controller: R26F59NativeSalesSequencesController;

  beforeAll(() => {
    process.env.R26_SIGNING_SECRET = TEST_SIGNING_SECRET;
    process.env.R26_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
  });

  afterAll(() => {
    process.env.R26_SIGNING_SECRET = origSigning;
    process.env.R26_ENCRYPTION_KEY = origEncryption;
  });

  beforeEach(() => {
    const envService = new R26ProdEnvService();
    const authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: async () => null },
      {
        findActiveMembership: async (userId: string, workspaceId: string) => ({
          userId,
          workspaceId,
          active: true,
          roles:
            userId === 'viewer-b'
              ? (['viewer'] as R26Role[])
              : (['viewer', 'member', 'operator', 'admin'] as R26Role[]),
        }),
      },
    );
    const store = new TypeOrmR26Batch12StateRepository(
      createMockTypeOrmRepo<R26F56DealDeskApprovalStateEntity>(),
      createMockTypeOrmRepo<R26F57QuoteEsignInvoiceStateEntity>(),
      createMockTypeOrmRepo<R26F58UsageTierEstimatorStateEntity>(),
      createMockTypeOrmRepo<R26F59NativeSalesSequencesStateEntity>(),
      createMockTypeOrmRepo<R26F60SpeedToLeadRouterStateEntity>(),
      createMockTypeOrmRepo<R26Batch12UsageLedgerEntity>(),
      createMockTypeOrmRepo<R26Batch12CheckpointEntity>(),
    );
    const service = new R26F59NativeSalesSequencesService(store, envService);
    controller = new R26F59NativeSalesSequencesController(authGuard, service);
  });

  const validPayload = {
    sequenceName: 'Q1 Outbound Enterprise Sequence',
    senderDomain: 'mail.meridian.io',
    dkimVerified: true,
    dailyDomainCap: 5,
    sentTodayCount: 3,
    recentBounceRatePct: 0.4,
    steps: [
      {
        stepNumber: 1,
        delayDays: 0,
        channel: 'EMAIL' as const,
        subjectTemplate: 'Quick intro on R25 edge',
      },
      {
        stepNumber: 2,
        delayDays: 3,
        channel: 'TASK' as const,
        subjectTemplate: 'Review prospect reply intent',
      },
      {
        stepNumber: 3,
        delayDays: 7,
        channel: 'CALL' as const,
        subjectTemplate: 'Executive discovery call',
      },
    ],
    recipients: [
      {
        contactId: 'c-001',
        email: 'alice@acme.io',
        unsubscribed: false,
        replied: false,
        bounced: false,
      },
      {
        contactId: 'c-002',
        email: 'bob@acme.io',
        unsubscribed: false,
        replied: false,
        bounced: false,
      },
      {
        contactId: 'c-003',
        email: 'carol@acme.io',
        unsubscribed: false,
        replied: false,
        bounced: false,
      },
      {
        contactId: 'c-004',
        email: 'dave@acme.io',
        unsubscribed: true,
        replied: false,
        bounced: false,
      },
      {
        contactId: 'c-005',
        email: 'eve@acme.io',
        unsubscribed: false,
        replied: true,
        bounced: false,
      },
    ],
  };

  it('evaluates warmup cap, auto-stops, idempotent replay, bounce guard on PATCH, optimistic locking, and SSE stream', async () => {
    const reqA = buildReq('tenant-a', 'user-a', ['operator']);
    const created = await controller.create(reqA, 'idem-f59-1', validPayload);
    expect(created.featureCode).toBe('R26-F59');
    expect(created.replayed).toBe(false);
    expect(created.event.type).toBe(F59_EVENT_TYPE);
    expect('plan' in created && created.plan?.eligibleCount).toBe(2);
    expect('plan' in created && created.plan?.autoStoppedCount).toBe(2);
    expect('plan' in created && created.plan?.throttledByWarmupCount).toBe(1);
    expect('plan' in created && created.plan?.bounceGuardTripped).toBe(false);
    expect(
      'plan' in created && created.plan?.sequencePlanDigestSha256,
    ).toHaveLength(64);

    const replayed = await controller.create(reqA, 'idem-f59-1', validPayload);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record?.id).toBe(created.record?.id);

    const updated = await controller.update(reqA, created.record!.id, {
      expectedVersion: 1,
      recentBounceRatePct: 1.2,
    });
    expect(updated.record.version).toBe(2);
    expect(updated.record.status).toBe('DEGRADED');
    expect(updated.plan.bounceGuardTripped).toBe(true);
    expect(updated.plan.eligibleCount).toBe(0);

    await expect(
      controller.update(reqA, created.record!.id, {
        expectedVersion: 1,
        status: 'ACTIVE',
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(reqA, created.record!.id);
    expect(sse).toContain('event: r26.f59.checkpoint');
    expect(sse).toContain('SALES_SEQUENCE_UPDATED');
  });

  it('rejects non-ascending step numbers, duplicate recipients, and unverified DKIM', () => {
    expect(() =>
      evaluateSalesSequencePlan({
        tenantId: 'tenant-a',
        ...validPayload,
        steps: [
          {
            stepNumber: 2,
            delayDays: 0,
            channel: 'EMAIL',
            subjectTemplate: 'First step out of order',
          },
          {
            stepNumber: 2,
            delayDays: 2,
            channel: 'EMAIL',
            subjectTemplate: 'Duplicate step number',
          },
        ],
        signingSecret: TEST_SIGNING_SECRET,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      evaluateSalesSequencePlan({
        tenantId: 'tenant-a',
        ...validPayload,
        recipients: [
          validPayload.recipients[0],
          { ...validPayload.recipients[0], email: 'dup@acme.io' },
        ],
        signingSecret: TEST_SIGNING_SECRET,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      evaluateSalesSequencePlan({
        tenantId: 'tenant-a',
        ...validPayload,
        dkimVerified: false,
        signingSecret: TEST_SIGNING_SECRET,
      }),
    ).toThrow(BadRequestException);
  });

  it('enforces auth, RBAC, tenant isolation, immutable usage ledger on DELETE, and degraded mode', async () => {
    const reqA = buildReq('tenant-a', 'user-a', ['operator']);
    const reqB = buildReq('tenant-b', 'user-b', ['operator']);
    const reqViewerB = buildReq('tenant-b', 'viewer-b', ['viewer']);

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(reqViewerB, 'idem-viewer', validPayload),
    ).rejects.toThrow(ForbiddenException);

    const created = await controller.create(reqA, 'idem-iso', validPayload);
    await expect(controller.getOne(reqB, created.record!.id)).rejects.toThrow(
      NotFoundException,
    );

    const usageBefore = await controller.usage(reqA);
    expect(usageBefore.totalUnits).toBe(5);

    const del = await controller.remove(reqA, created.record!.id);
    expect(del.deleted).toBe(true);

    const usageAfter = await controller.usage(reqA);
    expect(usageAfter.totalUnits).toBe(5);

    await controller.setDegradedMode(reqA, { degraded: true });
    const degradedRes = await controller.create(reqA, 'idem-deg', validPayload);
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
