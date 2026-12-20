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
  type R26Batch7CheckpointEntity,
  type R26Batch7UsageLedgerEntity,
  type R26F31DeploymentReleaseMetaStateEntity,
  type R26F32InstalledExtensionStateEntity,
  type R26F33I18nOverrideBundleStateEntity,
  type R26F34MobileSyncCursorStateEntity,
  type R26F35AutonomousAgentRunStateEntity,
} from 'src/engine/core-modules/r26-prod/batch7/entities/r26-batch7.entities';
import { R26F32SandboxedPluginRuntimeController } from 'src/engine/core-modules/r26-prod/batch7/f32-sandboxed-plugin-runtime/f32-sandboxed-plugin-runtime.controller';
import { F32_EVENT_TYPE } from 'src/engine/core-modules/r26-prod/batch7/f32-sandboxed-plugin-runtime/f32-sandboxed-plugin-runtime.schema';
import {
  R26F32SandboxedPluginRuntimeService,
  computePluginBundleDigest,
  evaluatePluginCapabilityGate,
  validateHookResourceBudget,
} from 'src/engine/core-modules/r26-prod/batch7/f32-sandboxed-plugin-runtime/f32-sandboxed-plugin-runtime.service';
import { TypeOrmR26Batch7StateRepository } from 'src/engine/core-modules/r26-prod/batch7/repositories/r26-batch7-state.repository';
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

const SIGNING_SECRET = 'r26-f32-test-signing-secret-min-32-chars!!';

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = 'r26-f32-test-encryption-key-min-32-chars!!';

  const envService = new R26ProdEnvService();
  const stateRepo = new TypeOrmR26Batch7StateRepository(
    createMockTypeOrmRepo<R26F31DeploymentReleaseMetaStateEntity>(),
    createMockTypeOrmRepo<R26F32InstalledExtensionStateEntity>(),
    createMockTypeOrmRepo<R26F33I18nOverrideBundleStateEntity>(),
    createMockTypeOrmRepo<R26F34MobileSyncCursorStateEntity>(),
    createMockTypeOrmRepo<R26F35AutonomousAgentRunStateEntity>(),
    createMockTypeOrmRepo<R26Batch7UsageLedgerEntity>(),
    createMockTypeOrmRepo<R26Batch7CheckpointEntity>(),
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

  const service = new R26F32SandboxedPluginRuntimeService(
    stateRepo,
    envService,
  );
  const controller = new R26F32SandboxedPluginRuntimeController(
    authGuard,
    service,
  );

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

  return { controller, issueBearer, cleanup };
}

describe('R26-F32 Sandboxed Plugin & Marketplace Hook Runtime', () => {
  it('enforces least-privilege capability gate, resource budgets, and deterministic SHA-256 digests', () => {
    const allowed = evaluatePluginCapabilityGate(
      ['crm:read', 'webhook:emit'],
      ['crm:read'],
    );
    expect(allowed.allowed).toBe(true);
    expect(allowed.grantedCapabilities).toEqual(['crm:read', 'webhook:emit']);

    expect(() =>
      evaluatePluginCapabilityGate(['crm:read', 'fs:write'], ['crm:read']),
    ).toThrow(ForbiddenException);

    expect(() =>
      evaluatePluginCapabilityGate(['crm:read'], ['process:exec']),
    ).toThrow(ForbiddenException);

    expect(() =>
      evaluatePluginCapabilityGate(['crm:read'], ['network:egress']),
    ).toThrow(ForbiddenException);

    expect(validateHookResourceBudget(500, 256).withinBudget).toBe(true);
    expect(() => validateHookResourceBudget(501, 128)).toThrow(
      BadRequestException,
    );
    expect(() => validateHookResourceBudget(100, 257)).toThrow(
      BadRequestException,
    );

    const digest1 = computePluginBundleDigest({
      pluginKey: 'acme.sync',
      pluginVersion: '1.2.0',
      hookEvent: 'deal.updated',
      entrypoint: 'dist/index.js',
      bundleContentBase64: 'Y29uc29sZS5sb2coInNhbmRib3giKTs=',
      grantedCapabilities: ['webhook:emit', 'crm:read'],
    });
    const digest2 = computePluginBundleDigest({
      pluginKey: 'acme.sync',
      pluginVersion: '1.2.0',
      hookEvent: 'deal.updated',
      entrypoint: 'dist/index.js',
      bundleContentBase64: 'Y29uc29sZS5sb2coInNhbmRib3giKTs=',
      grantedCapabilities: ['crm:read', 'webhook:emit'],
    });
    expect(digest1.manifestDigestSha256).toBe(digest2.manifestDigestSha256);
    expect(digest1.bundleDigestSha256).toHaveLength(64);
  });

  it('supports idempotent create, POST /invoke with <20ms cold-start SLA, optimistic locking 409, SSE stream, cross-tenant 404, and immutable ledger on delete', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const body = {
        pluginKey: 'meridian.revenue-guard',
        pluginVersion: '2.0.1',
        hookEvent: 'opportunity.stage_changed',
        entrypoint: 'dist/hook.js',
        bundleContentBase64:
          'ZXhwb3J0IGZ1bmN0aW9uIGhhbmRsZSgpIHsgcmV0dXJuIHRydWU7IH0=',
        grantedCapabilities: ['crm:read', 'audit:append'],
        requestedCapabilities: ['crm:read'],
        cpuMs: 120,
        memoryMb: 64,
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f32-001',
        body,
      );
      expect(created.replayed).toBe(false);
      expect(created.coldStartSlaMet).toBe(true);
      expect(created.coldStartMs).toBeLessThan(20);
      expect(created.manifestSignatureHmac).toHaveLength(64);
      expect(created.event.type).toBe(F32_EVENT_TYPE);

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f32-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);

      const invoked = await controller.invoke(
        { headers: { authorization: `Bearer ${tokenA}` } },
        {
          pluginId: created.record.id,
          requestedCapabilities: ['crm:read'],
          cpuMs: 80,
          memoryMb: 64,
          payload: { dealId: 'opp-101' },
        },
      );
      expect(invoked.executionOutcome).toBe('EXECUTED');
      expect(invoked.coldStartSlaMet).toBe(true);
      expect(invoked.coldStartMs).toBeLessThan(20);
      expect(invoked.invocationSignatureHmac).toHaveLength(64);

      await expect(
        controller.invoke(
          { headers: { authorization: `Bearer ${tokenA}` } },
          {
            pluginId: created.record.id,
            requestedCapabilities: ['network:egress'],
            cpuMs: 50,
            memoryMb: 32,
          },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        controller.invoke(
          { headers: { authorization: `Bearer ${tokenA}` } },
          {
            pluginId: created.record.id,
            requestedCapabilities: ['crm:read'],
            cpuMs: 900,
            memoryMb: 64,
          },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        controller.invoke(
          { headers: { authorization: `Bearer ${tokenB}` } },
          {
            pluginId: created.record.id,
            requestedCapabilities: ['crm:read'],
            cpuMs: 50,
            memoryMb: 32,
          },
        ),
      ).rejects.toBeInstanceOf(NotFoundException);

      const updated = await controller.update(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
        {
          expectedVersion: 1,
          status: 'COMPLETED',
          grantedCapabilities: ['crm:read', 'audit:append', 'webhook:emit'],
        },
      );
      expect(updated.record.version).toBe(2);

      await expect(
        controller.update(
          { headers: { authorization: `Bearer ${tokenA}` } },
          created.record.id,
          { expectedVersion: 1, status: 'FAILED' },
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      const sse = await controller.stream(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
      );
      expect(sse).toContain(F32_EVENT_TYPE);
      expect(sse).toContain('PLUGIN_MANIFEST_UPDATED');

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
      expect(usage.totalUnits).toBe(2); // 1 create + 1 update; delete never refunds
      expect(usage.totalEvents).toBe(3); // create + update + delete
    } finally {
      cleanup();
    }
  });

  it('enforces 401/403/400 and returns SES-2 fallback envelope under degraded mode', async () => {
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
          'idem-f32-403',
          {},
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        controller.invoke(
          { headers: { authorization: `Bearer ${viewerToken}` } },
          { pluginId: randomUUID() },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          undefined,
          {},
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          'idem-f32-bad',
          { pluginKey: 'x' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f32-deg',
        {
          pluginKey: 'acme.degraded-hook',
          pluginVersion: '1.0.0',
          hookEvent: 'lead.created',
          entrypoint: 'dist/index.js',
          bundleContentBase64: 'cmV0dXJuIHRydWU7',
          grantedCapabilities: ['crm:read'],
          requestedCapabilities: ['crm:read'],
        },
      );
      expect(degradedRes.record.status).toBe('DEGRADED');
      expect(
        'fallback' in degradedRes &&
          degradedRes.fallback?.degraded_fallback_used,
      ).toBe(true);

      const degradedInvoke = await controller.invoke(
        { headers: { authorization: `Bearer ${memberToken}` } },
        {
          pluginId: degradedRes.record.id,
          requestedCapabilities: ['crm:read'],
          cpuMs: 25,
          memoryMb: 32,
        },
      );
      expect(degradedInvoke.executionOutcome).toBe('FALLBACK_NOOP');
      expect(
        'fallback' in degradedInvoke &&
          degradedInvoke.fallback?.degraded_fallback_used,
      ).toBe(true);
    } finally {
      cleanup();
    }
  });
});
