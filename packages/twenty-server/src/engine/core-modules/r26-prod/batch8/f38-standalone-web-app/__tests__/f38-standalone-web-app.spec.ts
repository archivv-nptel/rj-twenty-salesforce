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
  type R26Batch8CheckpointEntity,
  type R26Batch8UsageLedgerEntity,
  type R26F36RegionalShardDirectoryStateEntity,
  type R26F37EcosystemFederationLinkStateEntity,
  type R26F38WebWorkspaceSessionStateEntity,
  type R26F39DesktopSyncStateEntity,
  type R26F40PlatformIntegrationBindingStateEntity,
} from 'src/engine/core-modules/r26-prod/batch8/entities/r26-batch8.entities';
import { R26F38StandaloneWebAppController } from 'src/engine/core-modules/r26-prod/batch8/f38-standalone-web-app/f38-standalone-web-app.controller';
import {
  F38_CLS_SLA,
  F38_EVENT_TYPE,
  F38_INP_SLA_MS,
  F38_LCP_SLA_MS,
} from 'src/engine/core-modules/r26-prod/batch8/f38-standalone-web-app/f38-standalone-web-app.schema';
import {
  R26F38StandaloneWebAppService,
  computeSessionFingerprintSha256,
  decryptPrefsAes256Gcm,
  encryptPrefsAes256Gcm,
  evaluateCoreWebVitals,
  type SealedPrefsEnvelope,
} from 'src/engine/core-modules/r26-prod/batch8/f38-standalone-web-app/f38-standalone-web-app.service';
import { TypeOrmR26Batch8StateRepository } from 'src/engine/core-modules/r26-prod/batch8/repositories/r26-batch8-state.repository';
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

const SIGNING_SECRET = 'r26-f38-test-signing-secret-min-32-chars!!';
const ENCRYPTION_KEY = 'r26-f38-test-encryption-key-min-32-chars!!';

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = ENCRYPTION_KEY;

  const envService = new R26ProdEnvService();
  const stateRepo = new TypeOrmR26Batch8StateRepository(
    createMockTypeOrmRepo<R26F36RegionalShardDirectoryStateEntity>(),
    createMockTypeOrmRepo<R26F37EcosystemFederationLinkStateEntity>(),
    createMockTypeOrmRepo<R26F38WebWorkspaceSessionStateEntity>(),
    createMockTypeOrmRepo<R26F39DesktopSyncStateEntity>(),
    createMockTypeOrmRepo<R26F40PlatformIntegrationBindingStateEntity>(),
    createMockTypeOrmRepo<R26Batch8UsageLedgerEntity>(),
    createMockTypeOrmRepo<R26Batch8CheckpointEntity>(),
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

  const service = new R26F38StandaloneWebAppService(stateRepo, envService);
  const controller = new R26F38StandaloneWebAppController(authGuard, service);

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

describe('R26-F38 Standalone Web Application', () => {
  it('evaluates Core Web Vitals SLAs and seals/decrypts prefsJsonb with AES-256-GCM', () => {
    const passing = evaluateCoreWebVitals(820, 0.02, 54);
    expect(passing.lcpSlaMs).toBe(F38_LCP_SLA_MS);
    expect(passing.clsSla).toBe(F38_CLS_SLA);
    expect(passing.inpSlaMs).toBe(F38_INP_SLA_MS);
    expect(passing.coreWebVitalsMet).toBe(true);

    const failingLcp = evaluateCoreWebVitals(1200, 0.02, 54);
    expect(failingLcp.lcpMet).toBe(false);
    expect(failingLcp.coreWebVitalsMet).toBe(false);

    const failingCls = evaluateCoreWebVitals(820, 0.05, 54);
    expect(failingCls.clsMet).toBe(false);
    expect(failingCls.coreWebVitalsMet).toBe(false);

    const failingInp = evaluateCoreWebVitals(820, 0.02, 100);
    expect(failingInp.inpMet).toBe(false);
    expect(failingInp.coreWebVitalsMet).toBe(false);

    const prefs = {
      theme: 'dark',
      sidebarCollapsed: true,
      shortcuts: ['cmd+k', 'g+f'],
    };
    const sealed = encryptPrefsAes256Gcm(prefs, ENCRYPTION_KEY);
    expect(sealed.algorithm).toBe('aes-256-gcm');
    expect(sealed.sealedDigestSha256).toHaveLength(64);
    expect(decryptPrefsAes256Gcm(sealed, ENCRYPTION_KEY)).toEqual(prefs);

    const fingerprint = computeSessionFingerprintSha256(
      'tenant-a',
      'member-1',
      '/forecasts',
      'OIDC',
      sealed.sealedDigestSha256,
    );
    expect(fingerprint).toHaveLength(64);
  });

  it('supports idempotent session bootstrap, optimistic locking 409, SSE stream, cross-tenant 404, and immutable ledger on delete', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const body = {
        activeRoute: '/forecasts' as const,
        ssoMode: 'OIDC' as const,
        prefsJsonb: { density: 'compact', pinnedViews: ['q4-pipeline'] },
        wcag22AaEnabled: true,
        onboardingStep: 'IMPORT' as const,
        commandPaletteEnabled: true,
        measuredLcpMs: 820,
        measuredCls: 0.02,
        measuredInpMs: 54,
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f38-001',
        body,
      );
      expect(created.replayed).toBe(false);
      expect(created.record.status).toBe('ACTIVE');
      expect(created.vitals.coreWebVitalsMet).toBe(true);
      expect(created.sessionFingerprintSha256).toHaveLength(64);
      expect(created.bootstrapAttestationHmac).toHaveLength(64);
      expect(created.event.type).toBe(F38_EVENT_TYPE);

      const sealedFromRecord = created.record.payloadJson
        .prefsSealed as SealedPrefsEnvelope;
      expect(decryptPrefsAes256Gcm(sealedFromRecord, ENCRYPTION_KEY)).toEqual(
        body.prefsJsonb,
      );

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f38-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);

      const updated = await controller.update(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
        {
          expectedVersion: 1,
          activeRoute: '/deal-rooms',
          onboardingStep: 'COMPLETE',
          prefsJsonb: {
            density: 'comfortable',
            pinnedViews: ['deal-war-room'],
          },
          measuredLcpMs: 1450,
          status: 'COMPLETED',
        },
      );
      expect(updated.record.version).toBe(2);
      expect(updated.record.status).toBe('COMPLETED');
      expect(updated.vitals.coreWebVitalsMet).toBe(false);

      await expect(
        controller.update(
          { headers: { authorization: `Bearer ${tokenA}` } },
          created.record.id,
          { expectedVersion: 1, status: 'ACTIVE' },
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      const sse = await controller.stream(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
      );
      expect(sse).toContain(F38_EVENT_TYPE);
      expect(sse).toContain('WEB_SESSION_PREFS_RESEALED');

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
      expect(usage.totalUnits).toBe(2); // 1 on create + 1 on update; delete never refunds
      expect(usage.totalEvents).toBe(3);
    } finally {
      cleanup();
    }
  });

  it('enforces 401/403/400 and falls back to SES-2 degraded mode when tenant is degraded', async () => {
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
          'idem-f38-403',
          {},
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          'a',
          {},
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          'idem-f38-400',
          { activeRoute: '/unknown-route', ssoMode: 'OIDC' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f38-deg',
        {
          activeRoute: '/settings/territories',
          ssoMode: 'PASSKEY',
        },
      );
      expect(degradedRes.record.status).toBe('DEGRADED');
      expect(
        'fallback' in degradedRes &&
          degradedRes.fallback?.degraded_fallback_used,
      ).toBe(true);
    } finally {
      cleanup();
    }
  });
});
