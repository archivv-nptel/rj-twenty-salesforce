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
  type R26Batch5CheckpointEntity,
  type R26Batch5UsageLedgerEntity,
  type R26F21PerfBenchmarkRunStateEntity,
  type R26F22CollabCrdtSnapshotStateEntity,
  type R26F23ReportScheduleStateEntity,
  type R26F24DocumentExportJobStateEntity,
  type R26F25ExperimentAssignmentStateEntity,
} from 'src/engine/core-modules/r26-prod/batch5/entities/r26-batch5.entities';
import { R26F25FeatureFlagsController } from 'src/engine/core-modules/r26-prod/batch5/f25-feature-flags/f25-feature-flags.controller';
import {
  R26F25FeatureFlagsService,
  computeStickyBucketBps,
  evaluateFeatureFlagAssignment,
} from 'src/engine/core-modules/r26-prod/batch5/f25-feature-flags/f25-feature-flags.service';
import { TypeOrmR26Batch5StateRepository } from 'src/engine/core-modules/r26-prod/batch5/repositories/r26-batch5-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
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
      async (where: Record<string, unknown>, patch: Partial<T>) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i];
          const matches = Object.entries(where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          );
          if (matches) {
            rows[i] = { ...row, ...patch, updatedAt: new Date() };
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (where: Record<string, unknown>) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i];
        const matches = Object.entries(where).every(
          ([k, v]) => (row as Record<string, unknown>)[k] === v,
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

const SIGNING_SECRET = 'r26-f25-test-signing-secret-min-32-chars!!';

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = 'r26-f25-test-encryption-key-min-32-chars!!';

  const envService = new R26ProdEnvService();
  const stateRepo = new TypeOrmR26Batch5StateRepository(
    createMockTypeOrmRepo<R26F21PerfBenchmarkRunStateEntity>(),
    createMockTypeOrmRepo<R26F22CollabCrdtSnapshotStateEntity>(),
    createMockTypeOrmRepo<R26F23ReportScheduleStateEntity>(),
    createMockTypeOrmRepo<R26F24DocumentExportJobStateEntity>(),
    createMockTypeOrmRepo<R26F25ExperimentAssignmentStateEntity>(),
    createMockTypeOrmRepo<R26Batch5UsageLedgerEntity>(),
    createMockTypeOrmRepo<R26Batch5CheckpointEntity>(),
  );

  const authGuard = new R26ProdAuthGuard(
    envService,
    { findActiveByHash: async () => null },
    {
      findActiveMembership: async (userId: string, workspaceId: string) => ({
        userId,
        workspaceId,
        roles: (userId === 'viewer-1'
          ? ['viewer']
          : userId === 'operator-1'
            ? ['operator']
            : ['member']) as R26Role[],
        active: true,
      }),
    },
  );

  const service = new R26F25FeatureFlagsService(stateRepo, envService);
  const controller = new R26F25FeatureFlagsController(authGuard, service);

  const issueBearer = (tenantId: string, actorId: string, roles: R26Role[]) =>
    signR26Token(
      {
        sub: actorId,
        workspaceId: tenantId,
        roles,
        iss: 'rj-twenty-salesforce',
        aud: 'meridian-r26-api',
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      SIGNING_SECRET,
    );

  const cleanup = () => {
    process.env.R26_SIGNING_SECRET = prevSecret;
    process.env.R26_ENCRYPTION_KEY = prevEnc;
  };

  return { controller, service, issueBearer, cleanup };
}

describe('R26-F25 Feature Flags & Controlled Rollout SDK', () => {
  it('computes deterministic SHA-256 sticky buckets and evaluates targeting rules & kill-switch within <2ms SLA', () => {
    const b1 = computeStickyBucketBps(
      'tenant-a',
      'checkout_v2',
      'salt-1',
      'user-42',
    );
    const b2 = computeStickyBucketBps(
      'tenant-a',
      'checkout_v2',
      'salt-1',
      'user-42',
    );
    expect(b1).toBe(b2);
    expect(b1).toBeGreaterThanOrEqual(0);
    expect(b1).toBeLessThan(10_000);

    const ruleEval = evaluateFeatureFlagAssignment({
      tenantId: 'tenant-a',
      flagKey: 'checkout_v2',
      salt: 'salt-1',
      rolloutPercent: 50,
      killSwitchActive: false,
      defaultVariant: 'control',
      variants: [
        { key: 'control', weightBps: 5000, payload: {} },
        { key: 'treatment', weightBps: 5000, payload: { badge: 'new' } },
      ],
      targetingRules: [
        {
          id: 'vip-rule',
          attribute: 'plan',
          operator: 'eq',
          value: 'enterprise',
          variantKey: 'treatment',
        },
      ],
      subjectKey: 'user-42',
      attributes: { plan: 'enterprise' },
    });
    expect(ruleEval.variantKey).toBe('treatment');
    expect(ruleEval.reason).toBe('TARGETING_RULE');
    expect(ruleEval.matchedRuleId).toBe('vip-rule');
    expect(ruleEval.slaMet).toBe(true);

    const killEval = evaluateFeatureFlagAssignment({
      tenantId: 'tenant-a',
      flagKey: 'checkout_v2',
      salt: 'salt-1',
      rolloutPercent: 100,
      killSwitchActive: true,
      defaultVariant: 'control',
      variants: [
        { key: 'control', weightBps: 5000, payload: {} },
        { key: 'treatment', weightBps: 5000, payload: {} },
      ],
      targetingRules: [],
      subjectKey: 'user-42',
      attributes: {},
    });
    expect(killEval.variantKey).toBe('control');
    expect(killEval.reason).toBe('KILL_SWITCH');
  });

  it('supports idempotent CRUD, evaluation, optimistic locking 409, SSE stream, cross-tenant 404, and immutable ledger on delete', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const body = {
        flagKey: 'ai_copilot_sidebar',
        environment: 'production',
        salt: 'prod-salt-2026',
        rolloutPercent: 100,
        killSwitchActive: false,
        defaultVariant: 'control',
        variants: [
          { key: 'control', weightBps: 4000, payload: {} },
          { key: 'copilot_v2', weightBps: 6000, payload: { streaming: true } },
        ],
        targetingRules: [
          {
            id: 'beta-domain',
            attribute: 'emailDomain',
            operator: 'startsWith',
            value: 'acme',
            variantKey: 'copilot_v2',
          },
        ],
        sampleSubjectKey: 'usr-9001',
        sampleAttributes: { emailDomain: 'acme.io' },
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f25-001',
        body,
      );
      expect(created.replayed).toBe(false);
      expect(created.sampleEvaluation?.variantKey).toBe('copilot_v2');

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f25-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);

      const evalRes = await controller.evaluate(
        { headers: { authorization: `Bearer ${tokenA}` } },
        {
          flagId: created.record.id,
          subjectKey: 'usr-9001',
          attributes: { emailDomain: 'acme.io' },
        },
      );
      expect(evalRes.evaluation.variantKey).toBe('copilot_v2');

      const updated = await controller.update(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
        { expectedVersion: 1, rolloutPercent: 50 },
      );
      expect(updated.record.version).toBe(2);

      await expect(
        controller.update(
          { headers: { authorization: `Bearer ${tokenA}` } },
          created.record.id,
          { expectedVersion: 1, rolloutPercent: 25 },
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      const sse = await controller.stream(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
      );
      expect(sse).toContain(
        'com.meridian.r26.r16_feature_flags_controlled_rollout_sdk.v1',
      );
      expect(sse).toContain('ROLLOUT_UPDATED');

      await expect(
        controller.getOne(
          { headers: { authorization: `Bearer ${tokenB}` } },
          created.record.id,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);

      const deleted = await controller.remove(
        { headers: { authorization: `Bearer ${opTokenA}` } },
        created.record.id,
      );
      expect(deleted.deleted).toBe(true);
      expect(deleted.checkpointsRemoved).toBe(2);

      const usage = await controller.usage({
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(usage.totalUnits).toBe(2);
      expect(usage.totalEvents).toBe(3);
    } finally {
      cleanup();
    }
  });

  it('rejects invalid variant weights (400), missing auth (401), viewer mutation (403), and serves SES-2 degraded fallback', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const memberToken = issueBearer('tenant-deg', 'member-1', ['member']);
      const viewerToken = issueBearer('tenant-deg', 'viewer-1', ['viewer']);
      const opToken = issueBearer('tenant-deg', 'operator-1', ['operator']);

      await expect(controller.list({ headers: {} })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${viewerToken}` } },
          'idem-f25-403',
          {},
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          'idem-f25-bad-weights',
          {
            flagKey: 'bad_weights_flag',
            rolloutPercent: 50,
            defaultVariant: 'control',
            variants: [
              { key: 'control', weightBps: 3000, payload: {} },
              { key: 'v2', weightBps: 3000, payload: {} },
            ],
          },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f25-deg',
        {
          flagKey: 'safe_fallback_flag',
          rolloutPercent: 100,
          defaultVariant: 'control',
          variants: [
            { key: 'control', weightBps: 5000, payload: {} },
            { key: 'v2', weightBps: 5000, payload: {} },
          ],
        },
      );
      expect(degradedRes.record.status).toBe('DEGRADED');
      expect(degradedRes.fallback?.degraded_fallback_used).toBe(true);
    } finally {
      cleanup();
    }
  });
});
