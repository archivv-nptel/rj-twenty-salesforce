import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import {
  type R26Batch13CheckpointEntity,
  type R26Batch13UsageLedgerEntity,
  type R26F61MultiTouchAttributionStateEntity,
  type R26F62BuyingIntentFeedStateEntity,
  type R26F63OutboundAbTestingStateEntity,
  type R26F64AccountHierarchyWhitespaceStateEntity,
  type R26F65SupportHealthSidebarStateEntity,
} from 'src/engine/core-modules/r26-prod/batch13/entities/r26-batch13.entities';
import { R26F61MultiTouchAttributionController } from 'src/engine/core-modules/r26-prod/batch13/f61-multi-touch-attribution/f61-multi-touch-attribution.controller';
import { R26F61MultiTouchAttributionService } from 'src/engine/core-modules/r26-prod/batch13/f61-multi-touch-attribution/f61-multi-touch-attribution.service';
import { TypeOrmR26Batch13StateRepository } from 'src/engine/core-modules/r26-prod/batch13/repositories/r26-batch13-state.repository';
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

describe('R26-F61 Multi-Touch Attribution Ledger (R12 Social + R05 Web + R07)', () => {
  const signingSecret = 'r26-test-signing-secret-f61-32bytes!!';

  function buildHarness() {
    process.env.R26_SIGNING_SECRET = signingSecret;
    process.env.R26_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const f61Repo = createMockRepo<R26F61MultiTouchAttributionStateEntity>();
    const f62Repo = createMockRepo<R26F62BuyingIntentFeedStateEntity>();
    const f63Repo = createMockRepo<R26F63OutboundAbTestingStateEntity>();
    const f64Repo =
      createMockRepo<R26F64AccountHierarchyWhitespaceStateEntity>();
    const f65Repo = createMockRepo<R26F65SupportHealthSidebarStateEntity>();
    const ledgerRepo = createMockRepo<R26Batch13UsageLedgerEntity>();
    const cpRepo = createMockRepo<R26Batch13CheckpointEntity>();

    const stateRepo = new TypeOrmR26Batch13StateRepository(
      f61Repo as unknown as Repository<R26F61MultiTouchAttributionStateEntity>,
      f62Repo as unknown as Repository<R26F62BuyingIntentFeedStateEntity>,
      f63Repo as unknown as Repository<R26F63OutboundAbTestingStateEntity>,
      f64Repo as unknown as Repository<R26F64AccountHierarchyWhitespaceStateEntity>,
      f65Repo as unknown as Repository<R26F65SupportHealthSidebarStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch13UsageLedgerEntity>,
      cpRepo as unknown as Repository<R26Batch13CheckpointEntity>,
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

    const service = new R26F61MultiTouchAttributionService(
      stateRepo,
      envService,
    );
    const controller = new R26F61MultiTouchAttributionController(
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

    return { controller, f61Repo, ledgerRepo, makeReq };
  }

  const validPayload = {
    dealId: 'DEAL-6100',
    accountId: 'ACC-9001',
    revenueCents: 100_000,
    currency: 'USD',
    model: 'W_SHAPED' as const,
    touchpoints: [
      {
        touchId: 't-1',
        source: 'R12_SOCIAL' as const,
        channel: 'linkedin',
        utmSource: 'linkedin',
        occurredAtIso: '2026-11-01T10:00:00.000Z',
        milestone: 'FIRST_TOUCH' as const,
      },
      {
        touchId: 't-2',
        source: 'SELF_REPORTED_DARK_SOCIAL' as const,
        channel: 'podcast',
        occurredAtIso: '2026-11-10T10:00:00.000Z',
        milestone: 'LEAD_CREATION' as const,
        selfReportedText: 'Heard founder on podcast',
      },
      {
        touchId: 't-3',
        source: 'R05_WEB' as const,
        channel: 'pricing_page',
        firstPartyCookieHash: 'cookie-sha256-hash-1',
        occurredAtIso: '2026-11-20T10:00:00.000Z',
        milestone: 'OPP_CREATION' as const,
      },
      {
        touchId: 't-4',
        source: 'R07_PRODUCT_USAGE' as const,
        channel: 'pql_trial',
        occurredAtIso: '2026-12-01T10:00:00.000Z',
        milestone: 'CLOSED' as const,
      },
    ],
  };

  it('computes W-shaped attribution conserving exact revenue cents, merges dark social, supports idempotency replay, 409 conflict, optimistic locking, SSE, and immutable ledger on delete', async () => {
    const { controller, f61Repo, ledgerRepo, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    const created = await controller.create(
      memberReq,
      validPayload,
      'idem-f61-001',
    );
    expect(created.replayed).toBe(false);
    expect(created.attribution.dealToTouchLinkedPct).toBe(100);
    expect(created.attribution.darkSocialCount).toBe(1);
    const totalAllocated = created.attribution.allocations.reduce(
      (sum, a) => sum + a.attributedRevenueCents,
      0,
    );
    expect(totalAllocated).toBe(100_000);
    expect(f61Repo.save).toHaveBeenCalled();

    const replay = await controller.create(
      memberReq,
      validPayload,
      'idem-f61-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    await expect(
      controller.create(
        memberReq,
        { ...validPayload, revenueCents: 200_000 },
        'idem-f61-001',
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      model: 'LINEAR',
    });
    expect(updated.attribution.model).toBe('LINEAR');
    expect(
      updated.attribution.allocations.reduce(
        (sum, a) => sum + a.attributedRevenueCents,
        0,
      ),
    ).toBe(100_000);

    await expect(
      controller.update(memberReq, created.record.id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: ATTRIBUTED_W_SHAPED');

    await controller.remove(operatorReq, created.record.id);
    const usage = await controller.usage(memberReq);
    expect(usage.totalUnits).toBe(5);
    expect(ledgerRepo.rows).toHaveLength(3);
  });

  it('rejects unauthenticated requests, viewer mutations, duplicate touchIds, and isolates degraded mode', async () => {
    const { controller, makeReq } = buildHarness();
    const viewerReq = makeReq('viewer-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const memberReq = makeReq('member-1', 'ws-alpha');

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(viewerReq, validPayload, 'idem-f61-v1'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.create(
        memberReq,
        {
          ...validPayload,
          touchpoints: [
            validPayload.touchpoints[0],
            validPayload.touchpoints[0],
          ],
        },
        'idem-f61-dup',
      ),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      validPayload,
      'idem-f61-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.fallback?.degraded_fallback_used).toBe(true);
  });
});
