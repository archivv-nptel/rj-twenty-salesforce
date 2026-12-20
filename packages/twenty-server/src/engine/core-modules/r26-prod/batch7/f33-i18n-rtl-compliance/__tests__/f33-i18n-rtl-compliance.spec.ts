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
import { R26F33I18nRtlComplianceController } from 'src/engine/core-modules/r26-prod/batch7/f33-i18n-rtl-compliance/f33-i18n-rtl-compliance.controller';
import {
  R26F33I18nRtlComplianceService,
  compileLocaleBundle,
  resolveLocaleDirection,
  validateIcuMessageCatalog,
} from 'src/engine/core-modules/r26-prod/batch7/f33-i18n-rtl-compliance/f33-i18n-rtl-compliance.service';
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

const SIGNING_SECRET = 'r26-f33-test-signing-secret-min-32-chars!!';

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = 'r26-f33-test-encryption-key-min-32-chars!!';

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

  const service = new R26F33I18nRtlComplianceService(stateRepo, envService);
  const controller = new R26F33I18nRtlComplianceController(authGuard, service);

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

function buildIncompressibleMessages(count: number): Record<string, string> {
  const catalog: Record<string, string> = {};
  let seed = 0x12345678;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed;
  };
  for (let i = 0; i < count; i += 1) {
    let chunk = '';
    for (let j = 0; j < 20; j += 1) {
      chunk += nextRand().toString(36);
    }
    catalog[`k_${i.toString(36)}`] = chunk;
  }
  return catalog;
}

describe('R26-F33 Full i18n, RTL & Regional Compliance Pack', () => {
  it('validates ICU message syntax, resolves RTL/LTR direction, and enforces gzipSync 15KB SLA', () => {
    expect(resolveLocaleDirection('ar-SA')).toBe('rtl');
    expect(resolveLocaleDirection('he-IL')).toBe('rtl');
    expect(resolveLocaleDirection('fa_IR')).toBe('rtl');
    expect(resolveLocaleDirection('ur-PK')).toBe('rtl');
    expect(resolveLocaleDirection('en-US')).toBe('ltr');
    expect(resolveLocaleDirection('de-DE')).toBe('ltr');

    const validResult = validateIcuMessageCatalog({
      greeting: 'Hello, {name}!',
      items: '{count, plural, one {# item} other {# items}}',
    });
    expect(validResult.valid).toBe(true);
    expect(validResult.messageCount).toBe(2);
    expect(validResult.placeholderCount).toBe(2);

    expect(() =>
      validateIcuMessageCatalog({
        broken: 'Hello, {name!',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      validateIcuMessageCatalog({
        extraClose: 'Hello, name}!',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      validateIcuMessageCatalog({
        emptyPlaceholder: 'Hello, {   }!',
      }),
    ).toThrow(BadRequestException);

    const compiled = compileLocaleBundle('ar-SA', {
      z_last: 'آخر {user}',
      a_first: 'أول',
    });
    expect(compiled.direction).toBe('rtl');
    expect(Object.keys(compiled.canonicalMessages)).toEqual([
      'a_first',
      'z_last',
    ]);
    expect(compiled.gzipBytes).toBeGreaterThan(0);
    expect(compiled.gzipBytes).toBeLessThan(15_360);
    expect(compiled.slaMet).toBe(true);
    expect(compiled.bundleDigestSha256).toHaveLength(64);

    const oversized = buildIncompressibleMessages(250);
    expect(() => compileLocaleBundle('en-US', oversized, 15_360)).toThrow(
      BadRequestException,
    );
  });

  it('supports idempotent bundle creation, optimistic locking 409, SSE stream, cross-tenant 404, and immutable ledger on delete', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const body = {
        locale: 'ar-SA',
        namespace: 'crm-shell',
        regionCode: 'MEA',
        complianceProfiles: ['PDPL_SA', 'GDPR'],
        messages: {
          welcome: 'مرحبا {name}',
          dealCount: '{count, plural, one {صفقة واحدة} other {# صفقات}}',
        },
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f33-001',
        body,
      );
      expect(created.replayed).toBe(false);
      expect(created.bundle.direction).toBe('rtl');
      expect(created.bundle.slaMet).toBe(true);

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f33-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);

      const updated = await controller.update(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
        {
          expectedVersion: 1,
          messages: {
            welcome: 'أهلا وسهلا {name}',
            dealCount: '{count, plural, one {صفقة} other {# صفقات}}',
          },
        },
      );
      expect(updated.record.version).toBe(2);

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
      expect(sse).toContain(
        'com.meridian.r26.full_i18n_rtl_regional_compliance_pack.v1',
      );
      expect(sse).toContain('BUNDLE_RECOMPILED');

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
      expect(usage.totalUnits).toBe(3); // 2 messages on create + 1 on update; delete never refunds
      expect(usage.totalEvents).toBe(3);
    } finally {
      cleanup();
    }
  });

  it('enforces 401/403/400 and falls back to SES-2 degraded LTR mode when tenant is degraded', async () => {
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
          'idem-f33-403',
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
          'idem-f33-400',
          { locale: 'en-US', messages: {} },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f33-deg',
        {
          locale: 'he-IL',
          namespace: 'checkout',
          messages: {
            total: 'סה"כ {amount}',
          },
        },
      );
      expect(degradedRes.record.status).toBe('DEGRADED');
      expect(degradedRes.bundle.direction).toBe('ltr');
      expect(
        'fallback' in degradedRes &&
          degradedRes.fallback?.degraded_fallback_used,
      ).toBe(true);
    } finally {
      cleanup();
    }
  });
});
