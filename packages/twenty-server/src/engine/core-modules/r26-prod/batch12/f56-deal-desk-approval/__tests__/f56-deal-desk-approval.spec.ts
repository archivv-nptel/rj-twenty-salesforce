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
  type R26F57QuoteEsignInvoiceStateEntity,
  type R26F58UsageTierEstimatorStateEntity,
  type R26F59NativeSalesSequencesStateEntity,
  type R26F60SpeedToLeadRouterStateEntity,
} from 'src/engine/core-modules/r26-prod/batch12/entities/r26-batch12.entities';
import { R26F56DealDeskApprovalController } from 'src/engine/core-modules/r26-prod/batch12/f56-deal-desk-approval/f56-deal-desk-approval.controller';
import { R26F56DealDeskApprovalService } from 'src/engine/core-modules/r26-prod/batch12/f56-deal-desk-approval/f56-deal-desk-approval.service';
import { TypeOrmR26Batch12StateRepository } from 'src/engine/core-modules/r26-prod/batch12/repositories/r26-batch12-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  let seq = 1;
  return {
    rows,
    create: jest.fn((data: Partial<T>) => ({
      id: `id-${seq++}`,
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
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      return (
        rows.find((row) =>
          Object.entries(opts.where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      if (!opts?.where) {
        return [...rows];
      }
      return rows.filter((row) =>
        Object.entries(opts.where ?? {}).every(
          ([k, v]) => (row as Record<string, unknown>)[k] === v,
        ),
      );
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        const target = rows.find((row) =>
          Object.entries(criteria).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        );
        if (!target) {
          return { affected: 0 };
        }
        Object.assign(target, patch);
        return { affected: 1 };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i] as Record<string, unknown>;
        if (Object.entries(criteria).every(([k, v]) => row[k] === v)) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
}

describe('R26-F56 Multi-Stage Discount & Deal-Desk Approval Gate', () => {
  const signingSecret = 'r26-test-signing-secret-f56-32bytes!!';

  function buildHarness() {
    process.env.R26_SIGNING_SECRET = signingSecret;
    process.env.R26_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const f56Repo = createMockRepo<R26F56DealDeskApprovalStateEntity>();
    const f57Repo = createMockRepo<R26F57QuoteEsignInvoiceStateEntity>();
    const f58Repo = createMockRepo<R26F58UsageTierEstimatorStateEntity>();
    const f59Repo = createMockRepo<R26F59NativeSalesSequencesStateEntity>();
    const f60Repo = createMockRepo<R26F60SpeedToLeadRouterStateEntity>();
    const ledgerRepo = createMockRepo<R26Batch12UsageLedgerEntity>();
    const cpRepo = createMockRepo<R26Batch12CheckpointEntity>();

    const stateRepo = new TypeOrmR26Batch12StateRepository(
      f56Repo as unknown as Repository<R26F56DealDeskApprovalStateEntity>,
      f57Repo as unknown as Repository<R26F57QuoteEsignInvoiceStateEntity>,
      f58Repo as unknown as Repository<R26F58UsageTierEstimatorStateEntity>,
      f59Repo as unknown as Repository<R26F59NativeSalesSequencesStateEntity>,
      f60Repo as unknown as Repository<R26F60SpeedToLeadRouterStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch12UsageLedgerEntity>,
      cpRepo as unknown as Repository<R26Batch12CheckpointEntity>,
    );

    const envService = new R26ProdEnvService();
    const resolveRoles = (userId: string): R26Role[] =>
      userId.includes('viewer')
        ? ['viewer']
        : userId.includes('operator')
          ? ['operator']
          : ['member'];

    const authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles: resolveRoles(userId),
          }),
        ),
      },
    );

    const service = new R26F56DealDeskApprovalService(stateRepo, envService);
    const controller = new R26F56DealDeskApprovalController(authGuard, service);

    const cfg = envService.getValidatedConfig();
    const makeReq = (
      userId: string,
      workspaceId: string,
    ): R26AuthRequestLike => ({
      headers: {
        authorization: `Bearer ${signR26Token(
          {
            sub: userId,
            workspaceId,
            roles: resolveRoles(userId),
            iss: cfg.issuer,
            aud: cfg.audience,
            exp: Math.floor(Date.now() / 1000) + 3600,
          },
          signingSecret,
        )}`,
      },
    });

    return { controller, f56Repo, ledgerRepo, makeReq };
  }

  const validGatedPayload = {
    quoteId: 'Q-2026-1001',
    opportunityId: 'OPP-9001',
    listPriceCents: 10_000_000,
    requestedDiscountPct: 28,
    grossMarginFloorPct: 65,
    estimatedCogsPct: 18,
    pendingHours: 26,
    stages: [
      {
        stageOrder: 1,
        approverRole: 'SALES_MANAGER' as const,
        approverId: 'mgr-01',
        decision: 'APPROVED' as const,
      },
      {
        stageOrder: 2,
        approverRole: 'DEAL_DESK' as const,
        approverId: 'dd-01',
        decision: 'PENDING' as const,
      },
    ],
  };

  it('enforces >20% discount gate, 24h auto-escalation, immutable HMAC signatures, idempotent replay, 409 conflict, optimistic locking, SSE, and immutable ledger on delete', async () => {
    const { controller, f56Repo, ledgerRepo, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    const created = await controller.create(
      memberReq,
      validGatedPayload,
      'idem-f56-001',
    );
    expect(created.replayed).toBe(false);
    expect(created.evaluation.requiresDealDeskGate).toBe(true);
    expect(created.evaluation.autoEscalated).toBe(true);
    expect(created.evaluation.fsmState).toBe('AUTO_ESCALATED_24H');
    expect(created.evaluation.immutableApproverSignatures).toHaveLength(2);
    expect(f56Repo.save).toHaveBeenCalled();

    const replay = await controller.create(
      memberReq,
      validGatedPayload,
      'idem-f56-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    await expect(
      controller.create(
        memberReq,
        { ...validGatedPayload, requestedDiscountPct: 30 },
        'idem-f56-001',
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      pendingHours: 4,
      stages: [
        {
          stageOrder: 1,
          approverRole: 'SALES_MANAGER',
          approverId: 'mgr-01',
          decision: 'APPROVED',
        },
        {
          stageOrder: 2,
          approverRole: 'DEAL_DESK',
          approverId: 'dd-01',
          decision: 'APPROVED',
        },
      ],
    });
    expect(updated.evaluation.fsmState).toBe('APPROVED');
    expect(updated.record.status).toBe('COMPLETED');

    await expect(
      controller.update(memberReq, created.record.id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: AUTO_ESCALATED_24H');

    const usageBefore = await controller.usage(memberReq);
    expect(usageBefore.totalUnits).toBe(3);

    await controller.remove(operatorReq, created.record.id);
    const usageAfter = await controller.usage(memberReq);
    expect(usageAfter.totalUnits).toBe(3);
    expect(ledgerRepo.rows).toHaveLength(3);
  });

  it('rejects unauthenticated requests, viewer mutations, insufficient stages for >20% discount, and isolates degraded mode', async () => {
    const { controller, makeReq } = buildHarness();
    const viewerReq = makeReq('viewer-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const memberReq = makeReq('member-1', 'ws-alpha');

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );

    await expect(
      controller.create(viewerReq, validGatedPayload, 'idem-f56-v1'),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.create(
        memberReq,
        {
          ...validGatedPayload,
          stages: [validGatedPayload.stages[0]],
        },
        'idem-f56-bad',
      ),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      validGatedPayload,
      'idem-f56-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.fallback?.degraded_fallback_used).toBe(true);
  });
});
