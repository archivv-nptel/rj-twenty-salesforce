import {
  featureRepository,
  featureStoreArgs,
  featureGuard,
  registerFeatureFixture,
} from 'src/engine/core-modules/r26-prod/testing/r26-feature-fixture';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
registerFeatureFixture();

import { R26F68FuzzyDedupeMergeController } from 'src/engine/core-modules/r26-prod/batch14/f68-fuzzy-dedupe-merge/f68-fuzzy-dedupe-merge.controller';
import {
  F68_ALIAS_ROUTE,
  F68_FEATURE_CODE,
  F68_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch14/f68-fuzzy-dedupe-merge/f68-fuzzy-dedupe-merge.schema';
import {
  computeNormalizedDomainHash,
  computeTrigramJaccardSimilarity,
  R26F68FuzzyDedupeMergeService,
} from 'src/engine/core-modules/r26-prod/batch14/f68-fuzzy-dedupe-merge/f68-fuzzy-dedupe-merge.service';
import { TypeOrmR26Batch14StateRepository } from 'src/engine/core-modules/r26-prod/batch14/repositories/r26-batch14-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { type R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

describe('R26-F68 Real-Time Fuzzy Deduplication & Golden-Record Merge', () => {
  const signingSecret = 'r26-test-signing-secret-f68-32bytes!!';

  function buildHarness(cloudEventBus?: R26CloudEventBusService) {
    process.env.R26_SIGNING_SECRET = signingSecret;
    process.env.R26_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const stateRepo = new TypeOrmR26Batch14StateRepository(
      ...featureStoreArgs(),
    );

    const envService = new R26ProdEnvService();
    const resolveRoles = (userId: string): R26Role[] =>
      userId === 'native-admin'
        ? ['admin']
        : userId.includes('viewer')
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

    const service = new R26F68FuzzyDedupeMergeService(
      featureGuard(),
      stateRepo,
      envService,
      cloudEventBus,
    );
    const controller = new R26F68FuzzyDedupeMergeController(authGuard, service);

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

    return { controller, service, makeReq };
  }

  const validPayload = {
    entityType: 'COMPANY' as const,
    duplicateThreshold: 0.55,
    domainMatchBoost: 0.45,
    survivorshipStrategy: 'COMPLETENESS_THEN_RECENCY' as const,
    candidates: [
      {
        recordId: 'rec-acme-1',
        name: 'Acme Corporation',
        domain: 'https://www.acme.com/about',
        email: 'sales@acme.com',
        phone: '+1-415-555-0101',
        updatedAtIso: '2026-12-01T10:00:00.000Z',
      },
      {
        recordId: 'rec-acme-2',
        name: 'Acme Corp.',
        domain: 'acme.com',
        industry: 'Enterprise Software',
        address: '100 Market St, San Francisco, CA',
        updatedAtIso: '2026-12-10T10:00:00.000Z',
      },
      {
        recordId: 'rec-globex-1',
        name: 'Globex Industries',
        domain: 'globex.example',
        updatedAtIso: '2026-12-05T10:00:00.000Z',
      },
    ],
  };

  it('moves and restores native CRM relationships in the same transaction as the merge', async () => {
    const tenant = '11111111-1111-4111-8111-111111111111';
    const { controller, makeReq } = buildHarness();
    const req = makeReq('native-admin', tenant);
    const ids = [
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ];
    const snapshot = () =>
      featureStoreArgs()[0].runInTenantContext(tenant, (m) =>
        m.query<{ parent: string }[]>(
          'SELECT id,"companyId" AS parent FROM workspace_fixture.person UNION ALL SELECT id,"companyId" FROM workspace_fixture.opportunity ORDER BY id',
        ),
      );
    const before = await snapshot();
    const created = await controller.create(
      req,
      {
        ...validPayload,
        nativeCrm: true,
        candidates: validPayload.candidates
          .slice(0, 2)
          .map((c, i) => ({ ...c, recordId: ids[i] })),
      },
      'native-bind',
    );
    expect((await snapshot()).map((r) => r.parent)).toEqual(
      Array(4).fill(created.dedupe.clusters[0].primaryRecordId),
    );
    await expect(
      controller.unmerge(makeReq('member', tenant), created.record.id, {
        expectedVersion: 1,
      }),
    ).rejects.toThrow(ForbiddenException);
    await controller.unmerge(req, created.record.id, { expectedVersion: 1 });
    expect(await snapshot()).toEqual(before);
  });
  it('registers primary and alias routes with exact contract parity', () => {
    const controllerPaths = Reflect.getMetadata(
      'path',
      R26F68FuzzyDedupeMergeController,
    ) as string[];
    expect(controllerPaths).toEqual([F68_PRIMARY_ROUTE, F68_ALIAS_ROUTE]);
  });

  it('deduplicates via pg_trgm similarity + domain SHA-256 hash, merges golden record, supports 1-click unmerge undo, idempotency, 409 conflicts, SSE, and immutable usage ledger', async () => {
    const { controller, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    expect(
      computeTrigramJaccardSimilarity('Acme Corporation', 'Acme Corp.'),
    ).toBeGreaterThan(0.4);
    expect(computeNormalizedDomainHash('https://www.acme.com/about')).toBe(
      computeNormalizedDomainHash('acme.com'),
    );

    const created = await controller.create(
      memberReq,
      validPayload,
      'idem-f68-001',
    );
    expect(created.replayed).toBe(false);
    expect(created.dedupe.clusterCount).toBe(2);
    expect(created.dedupe.mergedDuplicateCount).toBe(1);
    expect(created.dedupe.reversible).toBe(true);
    expect(created.dedupe.unmergeTokenSha256).toHaveLength(64);
    expect(created.dedupe.preMergeSnapshots).toHaveLength(2);
    expect(created.preMergeSnapshot.records).toHaveLength(3);
    expect(created.preMergeSnapshot.mergedAtIso).toBeTruthy();
    expect(created.dedupe.slaWithin50ms).toBe(true);
    expect(created.measuredLatencyMs).toBeLessThanOrEqual(50);
    expect(created.slaWithin50ms).toBe(true);
    await expect(
      controller.create(
        memberReq,
        { ...validPayload, nativeCrm: true },
        'blocked-native',
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.real_time_fuzzy_deduplication_golden_record_merge.v1',
    );

    const acmeCluster = created.dedupe.clusters.find((c) =>
      c.mergedRecordIds.includes('rec-acme-1'),
    );
    expect(acmeCluster?.mergedRecordIds).toEqual(['rec-acme-1', 'rec-acme-2']);
    expect(acmeCluster?.goldenRecord.phone).toBe('+1-415-555-0101');
    expect(acmeCluster?.goldenRecord.industry).toBe('Enterprise Software');
    expect(await featureRepository(68, 'state').count()).toBeGreaterThan(0);

    // Idempotent replay
    const replay = await controller.create(
      memberReq,
      validPayload,
      'idem-f68-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    // 409 idempotency payload conflict
    await expect(
      controller.create(
        memberReq,
        { ...validPayload, duplicateThreshold: 0.75 },
        'idem-f68-001',
      ),
    ).rejects.toThrow(ConflictException);

    // Tenant isolation
    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    // 1-click unmerge undo via PATCH
    const reverted = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      revertMerge: true,
      unmergeTokenSha256: created.dedupe.unmergeTokenSha256,
    });
    expect(reverted).toMatchObject({ reverted: true });
    expect(reverted.dedupe.reverted).toBe(true);
    expect(reverted).toMatchObject({
      restoredRecords: validPayload.candidates,
    });

    // 409 optimistic lock version conflict
    await expect(
      controller.update(memberReq, created.record.id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    // SSE stream includes merge and REVERTED checkpoints
    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: MERGED_1_DUPLICATES');
    expect(sse).toContain('event: REVERTED');

    // Cascading delete removes checkpoints but preserves immutable usage ledger
    const deleted = await controller.remove(operatorReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);
    expect(await featureRepository(68, 'checkpoints').find()).toHaveLength(0);

    const usage = await controller.usage(memberReq);
    expect(usage.totalUnits).toBe(4);
    expect(await featureRepository(68, 'usage_ledger').find()).toHaveLength(3);
  });

  it('supports 1-click unmergeGoldenRecord via POST :id/unmerge with snapshot restore, optimistic locking, checkpoint, and live CloudEvent', async () => {
    const publishSpy = jest.fn(() => ({
      eventId: 'evt-f68-1',
      eventType:
        'com.meridian.r26.real_time_fuzzy_deduplication_golden_record_merge.v1',
      channel: 'r26.cloudevent.r26-f68',
      emittedLive: true,
      emittedAtIso: new Date().toISOString(),
    }));
    const bus = { publish: publishSpy } as unknown as R26CloudEventBusService;
    const { controller, makeReq } = buildHarness(bus);
    const memberReq = makeReq('member-1', 'ws-alpha');

    const created = await controller.create(
      memberReq,
      validPayload,
      'idem-f68-unmerge-01',
    );
    expect(created.record.version).toBe(1);
    const replay = await controller.create(
      memberReq,
      validPayload,
      'idem-f68-unmerge-01',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.preMergeSnapshot).toEqual(created.preMergeSnapshot);
    expect(publishSpy).toHaveBeenCalledTimes(1);

    // Reject invalid expectedVersion via Zod
    await expect(
      controller.unmerge(memberReq, created.record.id, { expectedVersion: 0 }),
    ).rejects.toThrow(BadRequestException);

    // Reject stale expectedVersion with 409
    await expect(
      controller.unmerge(memberReq, created.record.id, { expectedVersion: 99 }),
    ).rejects.toThrow(ConflictException);

    // Execute 1-click unmerge
    const unmerged = await controller.unmerge(memberReq, created.record.id, {
      expectedVersion: 1,
    });
    expect(unmerged.unmerged).toBe(true);
    expect(unmerged.unmergedBy).toBe('member-1');
    expect(unmerged.unmergedAtIso).toBeTruthy();
    expect(unmerged.record.version).toBe(2);
    expect(unmerged.restoredRecords).toHaveLength(3);
    expect(
      (unmerged.record.payloadJson as Record<string, unknown>).unmerged,
    ).toBe(true);
    expect(
      (await featureRepository(68, 'checkpoints').find()).some(
        (cp) => cp.stage === 'UNMERGE_COMPLETED',
      ),
    ).toBe(true);
    expect(publishSpy).toHaveBeenCalledTimes(2);
    expect(publishSpy).toHaveBeenLastCalledWith(
      F68_FEATURE_CODE,
      expect.objectContaining({
        specversion: '1.0',
        data: expect.objectContaining({
          action: 'UNMERGE_COMPLETED',
          unmerged: true,
        }),
      }),
    );

    // Repeating unmerge with stale version 1 fails with 409
    await expect(
      controller.unmerge(memberReq, created.record.id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces auth guard (401/403), rejects duplicate recordIds, isolates degraded mode, and trips circuit breaker on non-4xx failures', async () => {
    const { controller, makeReq } = buildHarness();
    const viewerReq = makeReq('viewer-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const memberReq = makeReq('member-1', 'ws-alpha');

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(viewerReq, validPayload, 'idem-f68-viewer'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.setDegradedMode(memberReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.create(
        memberReq,
        {
          ...validPayload,
          candidates: [validPayload.candidates[0], validPayload.candidates[0]],
        },
        'idem-f68-dup-id',
      ),
    ).rejects.toThrow(BadRequestException);

    // Per-tenant degraded mode
    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      validPayload,
      'idem-f68-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.fallback?.degraded_fallback_used).toBe(true);

    // Disable manual degraded mode first so we isolate circuit-breaker tripping
    await controller.setDegradedMode(operatorReq, { degraded: false });

    // Circuit breaker opens after 5 consecutive non-4xx failures -> auto degraded fallback

    const writeFailure = jest
      .spyOn(featureRepository(68, 'state'), 'save')
      .mockRejectedValue(new Error('DB_CONNECTION_LOST'));
    for (let i = 0; i < 5; i += 1) {
      await expect(
        controller.create(memberReq, validPayload, `idem-f68-cb-${i}`),
      ).rejects.toThrow('DB_CONNECTION_LOST');
    }
    writeFailure.mockRestore();
    const circuitOpenResult = await controller.create(
      memberReq,
      validPayload,
      'idem-f68-cb-open',
    );
    expect(circuitOpenResult.record.status).toBe('DEGRADED');
    expect(circuitOpenResult.fallback?.degraded_fallback_used).toBe(true);
  });
});
