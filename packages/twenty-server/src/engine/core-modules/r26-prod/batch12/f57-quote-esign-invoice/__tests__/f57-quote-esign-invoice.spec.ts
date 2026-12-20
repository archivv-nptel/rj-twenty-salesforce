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
import { R26F57QuoteEsignInvoiceController } from 'src/engine/core-modules/r26-prod/batch12/f57-quote-esign-invoice/f57-quote-esign-invoice.controller';
import { F57_EVENT_TYPE } from 'src/engine/core-modules/r26-prod/batch12/f57-quote-esign-invoice/f57-quote-esign-invoice.schema';
import {
  R26F57QuoteEsignInvoiceService,
  buildQuoteToInvoicePipeline,
} from 'src/engine/core-modules/r26-prod/batch12/f57-quote-esign-invoice/f57-quote-esign-invoice.service';
import { TypeOrmR26Batch12StateRepository } from 'src/engine/core-modules/r26-prod/batch12/repositories/r26-batch12-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SIGNING_SECRET = 'r26-batch12-f57-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch12-f57-encryption-key-0123456789abcde';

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

describe('R26-F57 One-Click Quote -> R33 E-Sign -> R20 Invoice Pipeline', () => {
  const origSigning = process.env.R26_SIGNING_SECRET;
  const origEncryption = process.env.R26_ENCRYPTION_KEY;
  let controller: R26F57QuoteEsignInvoiceController;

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
    const repository = new TypeOrmR26Batch12StateRepository(
      createMockTypeOrmRepo<R26F56DealDeskApprovalStateEntity>(),
      createMockTypeOrmRepo<R26F57QuoteEsignInvoiceStateEntity>(),
      createMockTypeOrmRepo<R26F58UsageTierEstimatorStateEntity>(),
      createMockTypeOrmRepo<R26F59NativeSalesSequencesStateEntity>(),
      createMockTypeOrmRepo<R26F60SpeedToLeadRouterStateEntity>(),
      createMockTypeOrmRepo<R26Batch12UsageLedgerEntity>(),
      createMockTypeOrmRepo<R26Batch12CheckpointEntity>(),
    );
    const service = new R26F57QuoteEsignInvoiceService(repository, envService);
    controller = new R26F57QuoteEsignInvoiceController(authGuard, service);
  });

  const validPayload = {
    quoteId: 'qt-acme-2027-01',
    accountId: 'acct-acme-01',
    currency: 'USD',
    lineItems: [
      {
        sku: 'SKU-PLATFORM-ENT',
        description: 'Meridian Enterprise Platform Annual License',
        quantity: 2,
        unitPriceCents: 250_000,
      },
      {
        sku: 'SKU-ONBOARD-PRO',
        description: 'Guided Implementation & SSO Setup',
        quantity: 1,
        unitPriceCents: 100_000,
      },
    ],
    r33EnvelopeId: 'env-r33-9901',
    signerEmail: 'cfo@acme.example',
    signedAtIso: '2026-12-19T06:30:00Z',
    r20CustomerId: 'cust-r20-acme',
    simulateOutboxFailure: false,
    slaBudgetMs: 10_000,
  };

  it('creates deterministic quote-to-invoice pipeline, replays idempotently, retries DLQ, and enforces optimistic locking', async () => {
    const reqA = buildReq('tenant-a', 'user-a', ['operator']);
    const created = await controller.create(reqA, 'idem-f57-1', validPayload);
    expect(created.featureCode).toBe('R26-F57');
    expect(created.replayed).toBe(false);
    expect(created.event.type).toBe(F57_EVENT_TYPE);
    expect('manifest' in created && created.manifest?.subtotalCents).toBe(
      600_000,
    );
    expect('manifest' in created && created.manifest?.pipelineStage).toBe(
      'INVOICED',
    );
    expect('manifest' in created && created.manifest?.dlqRetryCount).toBe(0);
    expect('manifest' in created && created.manifest?.slaWithin10s).toBe(true);
    expect('manifest' in created && created.manifest?.r20InvoiceId).toMatch(
      /^inv_r20_[a-f0-9]{24}$/,
    );

    const replayed = await controller.create(reqA, 'idem-f57-1', validPayload);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record?.id).toBe(created.record?.id);

    const dlqCreated = await controller.create(reqA, 'idem-f57-dlq', {
      ...validPayload,
      quoteId: 'qt-acme-2027-02',
      simulateOutboxFailure: true,
    });
    expect(dlqCreated.record?.status).toBe('DEGRADED');
    expect('manifest' in dlqCreated && dlqCreated.manifest?.pipelineStage).toBe(
      'OUTBOX_DLQ_QUEUED',
    );
    expect('manifest' in dlqCreated && dlqCreated.manifest?.dlqRetryCount).toBe(
      1,
    );
    expect('manifest' in dlqCreated && dlqCreated.manifest?.slaWithin10s).toBe(
      false,
    );

    const retried = await controller.update(reqA, dlqCreated.record!.id, {
      expectedVersion: 1,
      retryDlq: true,
      r20InvoiceRef: 'inv_r20_manual_override_01',
    });
    expect(retried.record.version).toBe(2);
    expect(retried.record.status).toBe('COMPLETED');
    expect(retried.manifest.pipelineStage).toBe('INVOICED');
    expect(retried.manifest.dlqRetryCount).toBe(2);
    expect(retried.manifest.r20InvoiceId).toBe('inv_r20_manual_override_01');

    await expect(
      controller.update(reqA, dlqCreated.record!.id, {
        expectedVersion: 1,
        status: 'ACTIVE',
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(reqA, dlqCreated.record!.id);
    expect(sse).toContain('event: r26.f57.checkpoint');
    expect(sse).toContain('OUTBOX_DLQ_RETRIED');
  });

  it('rejects duplicate line-item SKUs in buildQuoteToInvoicePipeline', () => {
    expect(() =>
      buildQuoteToInvoicePipeline({
        tenantId: 'tenant-a',
        quoteId: 'qt-dup',
        accountId: 'acct-1',
        currency: 'USD',
        lineItems: [
          {
            sku: 'SKU-DUP',
            description: 'First',
            quantity: 1,
            unitPriceCents: 1000,
          },
          {
            sku: 'SKU-DUP',
            description: 'Second',
            quantity: 2,
            unitPriceCents: 1000,
          },
        ],
        r33EnvelopeId: 'env-1',
        signerEmail: 'buyer@example.com',
        signedAtIso: '2026-12-19T06:30:00Z',
        r20CustomerId: 'cust-1',
        slaBudgetMs: 10_000,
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
    expect(usageBefore.totalUnits).toBe(2);

    const del = await controller.remove(reqA, created.record!.id);
    expect(del.deleted).toBe(true);

    const usageAfter = await controller.usage(reqA);
    expect(usageAfter.totalUnits).toBe(2);

    await controller.setDegradedMode(reqA, { degraded: true });
    const degradedRes = await controller.create(reqA, 'idem-deg', validPayload);
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
