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
  type R26Batch6CheckpointEntity,
  type R26Batch6UsageLedgerEntity,
  type R26F26CommsDeliveryLogStateEntity,
  type R26F27EnterpriseScimSyncStateEntity,
  type R26F28GraphSyncEntitiesStateEntity,
  type R26F29AudioMediaSessionStateEntity,
  type R26F30OcrExtractionJobStateEntity,
} from 'src/engine/core-modules/r26-prod/batch6/entities/r26-batch6.entities';
import { R26F27SsoScimAuditController } from 'src/engine/core-modules/r26-prod/batch6/f27-sso-scim-audit/f27-sso-scim-audit.controller';
import { F27_GENESIS_HASH } from 'src/engine/core-modules/r26-prod/batch6/f27-sso-scim-audit/f27-sso-scim-audit.schema';
import {
  R26F27SsoScimAuditService,
  appendAuditHashChain,
  computeAtomicScimTupleDiff,
  validateSsoAssertionClaims,
  verifyAuditHashChain,
} from 'src/engine/core-modules/r26-prod/batch6/f27-sso-scim-audit/f27-sso-scim-audit.service';
import { TypeOrmR26Batch6StateRepository } from 'src/engine/core-modules/r26-prod/batch6/repositories/r26-batch6-state.repository';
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

const SIGNING_SECRET = 'r26-f27-test-signing-secret-min-32-chars!!';

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = 'r26-f27-test-encryption-key-min-32-chars!!';

  const envService = new R26ProdEnvService();
  const stateRepo = new TypeOrmR26Batch6StateRepository(
    createMockTypeOrmRepo<R26F26CommsDeliveryLogStateEntity>(),
    createMockTypeOrmRepo<R26F27EnterpriseScimSyncStateEntity>(),
    createMockTypeOrmRepo<R26F28GraphSyncEntitiesStateEntity>(),
    createMockTypeOrmRepo<R26F29AudioMediaSessionStateEntity>(),
    createMockTypeOrmRepo<R26F30OcrExtractionJobStateEntity>(),
    createMockTypeOrmRepo<R26Batch6UsageLedgerEntity>(),
    createMockTypeOrmRepo<R26Batch6CheckpointEntity>(),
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

  const service = new R26F27SsoScimAuditService(stateRepo, envService);
  const controller = new R26F27SsoScimAuditController(authGuard, service);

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

describe('R26-F27 SSO (SAML/OIDC), SCIM & Immutable Audit Log', () => {
  it('computes deduplicated atomic SCIM-to-ReBAC tuple diff with deterministic digest within <50ms SLA', () => {
    const diff1 = computeAtomicScimTupleDiff(
      'tenant-a',
      'grp-sec-ops',
      ['u1', 'u2', 'u2'],
      ['u2', 'u3', 'u3', 'u4'],
      { 'grp-sec-ops': 'operator' },
    );
    const diff2 = computeAtomicScimTupleDiff(
      'tenant-a',
      'grp-sec-ops',
      ['u2', 'u1'],
      ['u4', 'u3', 'u2'],
      { 'grp-sec-ops': 'operator' },
    );

    expect(diff1.writes).toEqual([
      {
        object: 'workspace:tenant-a',
        relation: 'operator',
        subject: 'user:u3',
      },
      {
        object: 'workspace:tenant-a',
        relation: 'operator',
        subject: 'user:u4',
      },
    ]);
    expect(diff1.deletes).toEqual([
      {
        object: 'workspace:tenant-a',
        relation: 'operator',
        subject: 'user:u1',
      },
    ]);
    expect(diff1.syncDigestSha256).toBe(diff2.syncDigestSha256);
    expect(diff1.propagationLatencyMs).toBeLessThan(50);
    expect(diff1.slaMet).toBe(true);
  });

  it('validates SAML/OIDC assertion claims and rejects disallowed domains, wrong issuer, or expired assertions (403)', () => {
    const nowSec = 1_797_661_442;
    const valid = validateSsoAssertionClaims(
      {
        sub: 'idp-user-1',
        email: 'alice@meridian.io',
        iss: 'https://idp.meridian.io',
        exp: nowSec + 300,
        groups: ['grp-eng'],
      },
      ['meridian.io', 'acme.com'],
      'https://idp.meridian.io',
      nowSec,
    );
    expect(valid.emailDomain).toBe('meridian.io');

    expect(() =>
      validateSsoAssertionClaims(
        {
          sub: 'idp-user-2',
          email: 'mallory@evil.test',
          iss: 'https://idp.meridian.io',
          exp: nowSec + 300,
          groups: [],
        },
        ['meridian.io'],
        'https://idp.meridian.io',
        nowSec,
      ),
    ).toThrow(ForbiddenException);

    expect(() =>
      validateSsoAssertionClaims(
        {
          sub: 'idp-user-3',
          email: 'bob@meridian.io',
          iss: 'https://wrong-idp.test',
          exp: nowSec + 300,
          groups: [],
        },
        ['meridian.io'],
        'https://idp.meridian.io',
        nowSec,
      ),
    ).toThrow(ForbiddenException);

    expect(() =>
      validateSsoAssertionClaims(
        {
          sub: 'idp-user-4',
          email: 'carol@meridian.io',
          iss: 'https://idp.meridian.io',
          exp: nowSec - 1,
          groups: [],
        },
        ['meridian.io'],
        'https://idp.meridian.io',
        nowSec,
      ),
    ).toThrow(ForbiddenException);
  });

  it('builds and verifies tamper-evident SHA-256 hash-chained immutable audit entries', () => {
    const e1 = appendAuditHashChain(F27_GENESIS_HASH, {
      action: 'SSO_CONFIG_CREATED',
      actorId: 'admin-1',
      tenantId: 'tenant-a',
      resourceId: 'res-1',
      timestampIso: '2026-12-19T00:00:00.000Z',
    });
    const e2 = appendAuditHashChain(e1.entryHash, {
      action: 'SCIM_GROUP_SYNCED',
      actorId: 'scim-bot',
      tenantId: 'tenant-a',
      resourceId: 'res-1',
      timestampIso: '2026-12-19T00:01:00.000Z',
    });

    expect(verifyAuditHashChain([e1, e2])).toBe(true);
    expect(
      verifyAuditHashChain([
        e1,
        {
          ...e2,
          entry: { ...e2.entry, action: 'TAMPERED_ACTION' },
        },
      ]),
    ).toBe(false);
  });

  it('supports idempotent CRUD, SSO validation, SCIM sync, optimistic locking 409, SSE stream, cross-tenant 404, and immutable ledger on delete', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const futureExp = Math.floor(Date.now() / 1000) + 600;
      const body = {
        providerName: 'Okta Enterprise SAML',
        protocol: 'SAML_2_0',
        expectedIssuer: 'https://okta.meridian.io',
        allowedDomains: ['meridian.io'],
        groupId: 'grp-admins',
        previousMembers: ['u-old'],
        nextMembers: ['u-1', 'u-2'],
        roleMapping: { 'grp-admins': 'admin' },
        sampleAssertion: {
          sub: 'okta-u-1',
          email: 'lead@meridian.io',
          iss: 'https://okta.meridian.io',
          exp: futureExp,
          groups: ['grp-admins'],
        },
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f27-001',
        body,
      );
      expect(created.replayed).toBe(false);
      expect(created.tupleDiff.writes).toHaveLength(2);
      expect(created.tupleDiff.deletes).toHaveLength(1);
      expect(created.tupleDiff.slaMet).toBe(true);

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f27-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);

      const validated = await controller.validateAssertion(
        { headers: { authorization: `Bearer ${tokenA}` } },
        {
          configId: created.record.id,
          claims: {
            sub: 'okta-u-2',
            email: 'dev@meridian.io',
            iss: 'https://okta.meridian.io',
            exp: futureExp,
            groups: ['grp-admins'],
          },
        },
      );
      expect(validated.validated.emailDomain).toBe('meridian.io');
      expect(validated.auditEntry.prevHash).toBe(created.auditEntry.entryHash);

      const synced = await controller.syncScim(
        { headers: { authorization: `Bearer ${tokenA}` } },
        {
          configId: created.record.id,
          nextMembers: ['u-2', 'u-3'],
        },
      );
      expect(synced.record.version).toBe(2);
      expect(synced.tupleDiff.writes).toHaveLength(1);
      expect(synced.tupleDiff.deletes).toHaveLength(1);
      expect(synced.chainVerified).toBe(true);

      await expect(
        controller.update(
          { headers: { authorization: `Bearer ${tokenA}` } },
          created.record.id,
          { expectedVersion: 1, allowedDomains: ['other.io'] },
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      const sse = await controller.stream(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
      );
      expect(sse).toContain(
        'com.meridian.r26.sso_saml_oidc_scim_immutable_audit_log.v1',
      );
      expect(sse).toContain('SCIM_SYNC_APPLIED');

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

  it('rejects validation errors (400), missing auth (401), viewer mutation (403), and serves SES-2 degraded fallback', async () => {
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
          'idem-f27-403',
          {},
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          'x',
          {},
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          'idem-f27-400',
          { providerName: 'a' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f27-deg',
        {
          providerName: 'Azure AD OIDC',
          protocol: 'OIDC',
          expectedIssuer: 'https://login.microsoftonline.com/tenant',
          allowedDomains: ['corp.example'],
          groupId: 'grp-users',
          previousMembers: [],
          nextMembers: ['u-1'],
        },
      );
      expect(degradedRes.record.status).toBe('DEGRADED');
      expect(degradedRes.fallback?.degraded_fallback_used).toBe(true);
    } finally {
      cleanup();
    }
  });
});
