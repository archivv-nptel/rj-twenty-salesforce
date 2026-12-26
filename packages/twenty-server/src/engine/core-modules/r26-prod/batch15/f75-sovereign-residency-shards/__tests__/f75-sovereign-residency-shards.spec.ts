import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type Repository } from 'typeorm';

import {
  type R26Batch15CheckpointEntity,
  type R26Batch15UsageLedgerEntity,
  type R26F75SovereignResidencyShardsStateEntity,
} from 'src/engine/core-modules/r26-prod/batch15/entities/r26-batch15.entities';
import { R26F75SovereignResidencyShardsController } from 'src/engine/core-modules/r26-prod/batch15/f75-sovereign-residency-shards/f75-sovereign-residency-shards.controller';
import {
  F75_ALIAS_ROUTE,
  F75_EVENT_TYPE,
  F75_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch15/f75-sovereign-residency-shards/f75-sovereign-residency-shards.schema';
import { R26F75SovereignResidencyShardsService } from 'src/engine/core-modules/r26-prod/batch15/f75-sovereign-residency-shards/f75-sovereign-residency-shards.service';
import { TypeOrmR26Batch15StateRepository } from 'src/engine/core-modules/r26-prod/batch15/repositories/r26-batch15-state.repository';
import {
  type R26AuthRequestLike,
  R26ProdAuthGuard,
  signR26Token,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SECRET = 'r26-f75-sovereign-test-secret-key-at-least-32-chars!';

function createMockTypeOrmRepo<T extends { id: string }>() {
  const rows: T[] = [];
  const repo = {
    create: jest.fn((data: Partial<T>) => ({
      id: randomUUID(),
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
    findOne: jest.fn(
      async (opts: { where: Record<string, unknown> }) =>
        rows.find((row) =>
          Object.entries(opts.where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        ) ?? null,
    ),
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) =>
      opts?.where
        ? rows.filter((row) =>
            Object.entries(opts.where!).every(
              ([k, v]) => (row as Record<string, unknown>)[k] === v,
            ),
          )
        : [...rows],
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
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const matches = Object.entries(criteria).every(
          ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
        );
        if (matches) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
  return { repo: repo as unknown as Repository<T>, rows };
}

function buildAuthRequest(
  tenantId: string,
  actorId: string,
  roles: Array<'viewer' | 'member' | 'operator' | 'admin'>,
): R26AuthRequestLike {
  const token = signR26Token(
    {
      sub: actorId,
      workspaceId: tenantId,
      roles,
      iss: 'rj-twenty-salesforce',
      aud: 'meridian-r26-api',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    TEST_SECRET,
  );
  return { headers: { authorization: `Bearer ${token}` } };
}

const VALID_SHARD_PAYLOAD = {
  shardName: 'India DPDP Sovereign Shard',
  primaryRegion: 'IN_MUMBAI' as const,
  complianceProfile: 'DPDP_INDIA' as const,
  airGappedMode: true,
  r38LocalLlmEndpoint: 'http://r38-llm.sovereign.svc.cluster.local:8080',
  pgShardDsnHost: 'pg-in-mumbai-01.internal',
  helmChartVersion: '2.15.0-sovereign',
  egressAllowedRegions: ['IN_MUMBAI' as const],
  minimumKAnonymity: 15,
  globalRollupFields: [
    {
      fieldName: 'arr_usd',
      containsPii: false,
      aggregationType: 'SUM' as const,
      kAnonymityCohortSize: 42,
    },
    {
      fieldName: 'active_opportunities',
      containsPii: false,
      aggregationType: 'COUNT' as const,
      kAnonymityCohortSize: 42,
    },
  ],
};

describe('R26-F75 Sovereign Air-Gapped & Regional Data-Residency Shards', () => {
  let controller: R26F75SovereignResidencyShardsController;
  let f75Mock: ReturnType<
    typeof createMockTypeOrmRepo<R26F75SovereignResidencyShardsStateEntity>
  >;
  let ledgerMock: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch15UsageLedgerEntity>
  >;
  let ckptMock: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch15CheckpointEntity>
  >;

  beforeEach(() => {
    process.env.R26_SIGNING_SECRET = TEST_SECRET;
    process.env.R26_ENCRYPTION_KEY = TEST_SECRET;
    const envService = new R26ProdEnvService();
    const authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles:
              userId === 'actor-v'
                ? (['viewer'] as const)
                : (['viewer', 'member', 'operator'] as const),
          }),
        ),
      },
    );

    f75Mock =
      createMockTypeOrmRepo<R26F75SovereignResidencyShardsStateEntity>();
    ledgerMock = createMockTypeOrmRepo<R26Batch15UsageLedgerEntity>();
    ckptMock = createMockTypeOrmRepo<R26Batch15CheckpointEntity>();
    const noopRepo = createMockTypeOrmRepo<{ id: string }>().repo;

    const stateRepo = new TypeOrmR26Batch15StateRepository(
      noopRepo as never,
      noopRepo as never,
      noopRepo as never,
      noopRepo as never,
      f75Mock.repo,
      ledgerMock.repo,
      ckptMock.repo,
    );

    const service = new R26F75SovereignResidencyShardsService(
      stateRepo,
      envService,
    );
    controller = new R26F75SovereignResidencyShardsController(
      authGuard,
      service,
    );
  });

  it('exposes exact roadmap primary route and slug alias', () => {
    expect(F75_PRIMARY_ROUTE).toBe(
      'api/v2/rj_twenty_salesforce/sovereign-air-gapped-regional-data-residency-shards',
    );
    expect(F75_ALIAS_ROUTE).toBe('api/v2/r26/f75/sovereign-residency-shards');
  });

  it('verifies 0 cross-region PII, on-prem R38 LLM endpoint, Helm air-gap manifest, and anonymized global rollups', async () => {
    const req = buildAuthRequest('tenant-alpha', 'actor-m', ['member']);
    const created = await controller.create(
      req,
      VALID_SHARD_PAYLOAD,
      'idem-f75-1',
    );

    expect('shardPlan' in created).toBe(true);
    if (!('shardPlan' in created)) {
      throw new Error('Expected shardPlan response');
    }

    expect(created.shardPlan.crossRegionPiiLeakCount).toBe(0);
    expect(created.shardPlan.zeroCrossRegionPiiVerified).toBe(true);
    expect(created.shardPlan.r38OnPremLlmVerified).toBe(true);
    expect(created.shardPlan.helmReleaseManifest.networkPolicy).toBe(
      'DENY_ALL_EXTERNAL_EGRESS',
    );
    expect(created.shardPlan.anonymizedGlobalRollupFields).toEqual([
      'SUM(arr_usd)',
      'COUNT(active_opportunities)',
    ]);
    expect(created.cloudEvent.type).toBe(F75_EVENT_TYPE);
  });

  it('blocks cross-region PII fields, RAW rollup fields, and k-anonymity violations', async () => {
    const req = buildAuthRequest('tenant-alpha', 'actor-m', ['member']);

    // PII field in global rollup -> 400
    await expect(
      controller.create(
        req,
        {
          ...VALID_SHARD_PAYLOAD,
          globalRollupFields: [
            {
              fieldName: 'contact_email',
              containsPii: false,
              aggregationType: 'COUNT',
              kAnonymityCohortSize: 50,
            },
          ],
        },
        'idem-f75-pii',
      ),
    ).rejects.toThrow(BadRequestException);

    // RAW global rollup -> 400
    await expect(
      controller.create(
        req,
        {
          ...VALID_SHARD_PAYLOAD,
          globalRollupFields: [
            {
              fieldName: 'arr_usd',
              containsPii: false,
              aggregationType: 'RAW',
              kAnonymityCohortSize: 50,
            },
          ],
        },
        'idem-f75-raw',
      ),
    ).rejects.toThrow(BadRequestException);

    // Public cloud LLM endpoint -> 400 (Zod validation)
    await expect(
      controller.create(
        req,
        {
          ...VALID_SHARD_PAYLOAD,
          r38LocalLlmEndpoint: 'https://api.public-cloud-llm.example.com/v1',
        },
        'idem-f75-public-llm',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('supports idempotent replay, 409 conflict, optimistic update, SSE stream, and cascading delete', async () => {
    const memberReq = buildAuthRequest('tenant-alpha', 'actor-m', ['member']);
    const operatorReq = buildAuthRequest('tenant-alpha', 'actor-o', [
      'operator',
    ]);

    const created = await controller.create(
      memberReq,
      VALID_SHARD_PAYLOAD,
      'idem-f75-crud',
    );
    if (!('record' in created)) {
      throw new Error('Expected created record');
    }

    const replay = await controller.create(
      memberReq,
      VALID_SHARD_PAYLOAD,
      'idem-f75-crud',
    );
    expect('replayed' in replay && replay.replayed).toBe(true);

    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      helmChartVersion: '2.16.0-sovereign',
    });
    expect(updated.record.version).toBe(2);
    expect(updated.shardPlan.helmReleaseManifest.chartVersion).toBe(
      '2.16.0-sovereign',
    );

    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 1,
        status: 'DEGRADED',
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: sovereign_shard_checkpoint');
    expect(sse).toContain('SOVEREIGN_SHARD_UPDATED');

    const deleted = await controller.remove(operatorReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);
    expect(ckptMock.rows).toHaveLength(0);

    const usage = await controller.usage(memberReq);
    expect(usage.totalUnits).toBe(2);
    expect(usage.totalEvents).toBe(3);
  });

  it('enforces fail-closed auth, RBAC, and tenant-scoped degraded mode', async () => {
    const viewerReq = buildAuthRequest('tenant-alpha', 'actor-v', ['viewer']);
    const memberReq = buildAuthRequest('tenant-alpha', 'actor-m', ['member']);
    const operatorReq = buildAuthRequest('tenant-alpha', 'actor-o', [
      'operator',
    ]);

    await expect(
      controller.create({ headers: {} }, VALID_SHARD_PAYLOAD, 'idem-unauth'),
    ).rejects.toThrow(UnauthorizedException);

    await expect(
      controller.setDegradedMode(viewerReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);

    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      VALID_SHARD_PAYLOAD,
      'idem-f75-degraded',
    );
    expect(
      'degraded_fallback_used' in degraded && degraded.degraded_fallback_used,
    ).toBe(true);
  });
});
