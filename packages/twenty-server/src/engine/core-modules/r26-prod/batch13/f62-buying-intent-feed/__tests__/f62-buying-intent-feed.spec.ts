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
import { R26F62BuyingIntentFeedController } from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/f62-buying-intent-feed.controller';
import { F62_EVENT_TYPE } from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/f62-buying-intent-feed.schema';
import { R26F62BuyingIntentFeedService } from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/f62-buying-intent-feed.service';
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

describe('R26-F62 Signal-Based Buying-Intent Trigger Feed', () => {
  const signingSecret = 'r26-test-signing-secret-f62-32bytes!!';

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

    const service = new R26F62BuyingIntentFeedService(stateRepo, envService);
    const controller = new R26F62BuyingIntentFeedController(authGuard, service);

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

    return {
      controller,
      service,
      stateRepo,
      f62Repo,
      ledgerRepo,
      cpRepo,
      makeReq,
    };
  }

  const validFeedPayload = {
    accountId: 'ACC-9001',
    companyDomain: 'Acme-Cloud.IO',
    minIcpScore: 65,
    highIntentThreshold: 75,
    feedWindowHours: 168,
    signals: [
      {
        signalId: 'sig-pricing-1',
        signalType: 'pricing_page_visit' as const,
        strength: 92,
        icpScore: 88,
        source: 'first-party-web',
        confidence: 0.95,
        recencyHours: 2,
      },
      {
        signalId: 'sig-funding-1',
        signalType: 'funding_round' as const,
        strength: 85,
        icpScore: 82,
        source: 'crunchbase-feed',
        confidence: 0.9,
        recencyHours: 10,
      },
      {
        signalId: 'sig-noise-1',
        signalType: 'hiring_spike' as const,
        strength: 70,
        icpScore: 40,
        source: 'job-board-scraper',
        confidence: 0.7,
        recencyHours: 24,
      },
    ],
  };

  it('filters noise by minIcpScore, scores high-intent tier with 2.5x reply-rate lift, supports idempotency replay, 409 conflict, optimistic locking, SSE, and immutable ledger on delete', async () => {
    const { controller, f62Repo, ledgerRepo, cpRepo, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    const created = await controller.create(
      memberReq,
      validFeedPayload,
      'idem-f62-001',
    );
    expect(created.replayed).toBe(false);
    expect(created.evaluation.companyDomain).toBe('acme-cloud.io');
    expect(created.evaluation.totalSignalsReceived).toBe(3);
    expect(created.evaluation.qualifiedSignalCount).toBe(2);
    expect(created.evaluation.filteredNoiseCount).toBe(1);
    expect(created.evaluation.filteredSignalIds).toEqual(['sig-noise-1']);
    expect(created.evaluation.intentTier).toBe('HIGH_INTENT');
    expect(created.evaluation.replyRateLiftMultiplier).toBe(2.5);
    expect(created.evaluation.triggerRecommended).toBe(true);
    expect(created.evaluation.feedDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(created.evaluation.attestationHmac).toMatch(/^[a-f0-9]{64}$/);
    expect(created.cloudEvent.type).toBe(F62_EVENT_TYPE);
    expect(f62Repo.save).toHaveBeenCalled();

    const replay = await controller.create(
      memberReq,
      validFeedPayload,
      'idem-f62-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    await expect(
      controller.create(
        memberReq,
        { ...validFeedPayload, minIcpScore: 85 },
        'idem-f62-001',
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      minIcpScore: 90,
    });
    expect(updated.evaluation.qualifiedSignalCount).toBe(0);
    expect(updated.evaluation.filteredNoiseCount).toBe(3);
    expect(updated.evaluation.intentTier).toBe('LOW_INTENT');
    expect(updated.evaluation.replyRateLiftMultiplier).toBe(1.0);

    await expect(
      controller.update(memberReq, created.record.id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: EVALUATED_HIGH_INTENT');
    expect(sse).toContain('event: RE_EVALUATED_LOW_INTENT');
    expect(sse).toContain('digestSha256');

    const deleted = await controller.remove(operatorReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);
    expect(cpRepo.rows).toHaveLength(0);

    const usage = await controller.usage(memberReq);
    expect(usage.totalUnits).toBe(2);
    expect(ledgerRepo.rows).toHaveLength(3);
  });

  it('enforces auth, RBAC, duplicate signalId rejection, and degraded mode fallback', async () => {
    const { controller, makeReq } = buildHarness();
    const viewerReq = makeReq('viewer-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const memberReq = makeReq('member-1', 'ws-alpha');

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );

    await expect(
      controller.create(viewerReq, validFeedPayload, 'idem-f62-v1'),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.create(
        memberReq,
        {
          ...validFeedPayload,
          signals: [
            validFeedPayload.signals[0],
            { ...validFeedPayload.signals[0] },
          ],
        },
        'idem-f62-dup',
      ),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      validFeedPayload,
      'idem-f62-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.fallback?.degraded_fallback_used).toBe(true);
    expect(degraded.fallback?.code).toBe('OWN16_PROVIDER_UNAVAILABLE');
  });
});
