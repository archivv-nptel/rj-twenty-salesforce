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
import { R26F60SpeedToLeadRouterController } from 'src/engine/core-modules/r26-prod/batch12/f60-speed-to-lead-router/f60-speed-to-lead-router.controller';
import { R26F60SpeedToLeadRouterService } from 'src/engine/core-modules/r26-prod/batch12/f60-speed-to-lead-router/f60-speed-to-lead-router.service';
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

describe('R26-F60 R18 Instant Lead-to-Rep Speed-to-Lead Router', () => {
  const signingSecret = 'r26-test-signing-secret-f60-32bytes!!';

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

    const service = new R26F60SpeedToLeadRouterService(stateRepo, envService);
    const controller = new R26F60SpeedToLeadRouterController(
      authGuard,
      service,
    );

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

    return { controller, f60Repo, ledgerRepo, makeReq };
  }

  const validLeadPayload = {
    leadId: 'LEAD-4041',
    leadEmail: 'vp.ops@acme-cloud.io',
    companyDomain: 'acme-cloud.io',
    region: 'US-WEST',
    icpFitScore: 91,
    cacheFresh: true,
    repPool: [
      {
        repId: 'rep-west-1',
        region: 'US-WEST',
        weight: 2,
        activeLeadCount: 6,
        maxDailyCap: 50,
        available: true,
      },
      {
        repId: 'rep-west-2',
        region: 'US-WEST',
        weight: 1,
        activeLeadCount: 1,
        maxDailyCap: 50,
        available: true,
      },
    ],
  };

  it('routes inbound lead within <120ms SLA via weighted round-robin, supports idempotency replay, 409 conflict, optimistic locking, SSE, and immutable ledger on delete', async () => {
    const { controller, f60Repo, ledgerRepo, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    const created = await controller.create(
      memberReq,
      validLeadPayload,
      'idem-f60-001',
    );
    expect(created.replayed).toBe(false);
    expect(created.assignment.assignedRepId).toBe('rep-west-2');
    expect(created.assignment.routingStrategy).toBe('WEIGHTED_ROUND_ROBIN');
    expect(created.assignment.icpTier).toBe('A_PRIORITY');
    expect(created.slaWithin120ms).toBe(true);
    expect(f60Repo.save).toHaveBeenCalled();

    const replay = await controller.create(
      memberReq,
      validLeadPayload,
      'idem-f60-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    await expect(
      controller.create(
        memberReq,
        { ...validLeadPayload, icpFitScore: 40 },
        'idem-f60-001',
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      matchedAccountOwnerId: 'ae-named-owner',
    });
    expect(updated.assignment.assignedRepId).toBe('ae-named-owner');
    expect(updated.assignment.routingStrategy).toBe('ACCOUNT_OWNER_MATCH');

    await expect(
      controller.update(memberReq, created.record.id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: ROUTED_WEIGHTED_ROUND_ROBIN');

    await controller.remove(operatorReq, created.record.id);
    const usage = await controller.usage(memberReq);
    expect(usage.totalUnits).toBe(2);
    expect(ledgerRepo.rows).toHaveLength(3);
  });

  it('enforces auth, RBAC, pool capacity validation, and degraded PG fallback routing', async () => {
    const { controller, makeReq } = buildHarness();
    const viewerReq = makeReq('viewer-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const memberReq = makeReq('member-1', 'ws-alpha');

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );

    await expect(
      controller.create(viewerReq, validLeadPayload, 'idem-f60-v1'),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.create(
        memberReq,
        {
          ...validLeadPayload,
          repPool: [
            {
              repId: 'rep-full',
              region: 'US-WEST',
              weight: 1,
              activeLeadCount: 50,
              maxDailyCap: 50,
              available: true,
            },
          ],
        },
        'idem-f60-full',
      ),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      { ...validLeadPayload, matchedAccountOwnerId: 'ae-cached' },
      'idem-f60-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.assignment.routingStrategy).toBe('PG_FALLBACK_ROUND_ROBIN');
    expect(degraded.fallback?.degraded_fallback_used).toBe(true);
  });
});
