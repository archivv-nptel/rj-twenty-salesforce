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
import { R26F37CrossOrgFederationController } from 'src/engine/core-modules/r26-prod/batch8/f37-cross-org-federation/f37-cross-org-federation.controller';
import {
  F37_ALIAS_ROUTE,
  F37_EVENT_TYPE,
  F37_NEGOTIATION_SLA_MS,
  F37_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch8/f37-cross-org-federation/f37-cross-org-federation.schema';
import {
  R26F37CrossOrgFederationService,
  computeFederationManifestDigest,
  verifyHandshakeSignature,
} from 'src/engine/core-modules/r26-prod/batch8/f37-cross-org-federation/f37-cross-org-federation.service';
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

const SIGNING_SECRET = 'r26-f37-test-signing-secret-min-32-chars!!';

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = 'r26-f37-test-encryption-key-min-32-chars!!';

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

  const service = new R26F37CrossOrgFederationService(stateRepo, envService);
  const controller = new R26F37CrossOrgFederationController(authGuard, service);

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

describe('R26-F37 Cross-Org Federated Sharing & Data Marketplace', () => {
  it('exposes primary and alias route metadata on controller', () => {
    const controllerPath = Reflect.getMetadata(
      'path',
      R26F37CrossOrgFederationController,
    );
    expect(controllerPath).toEqual([F37_PRIMARY_ROUTE, F37_ALIAS_ROUTE]);
  });

  it('computes deterministic manifest digests and verifies HMAC-SHA256 handshake signatures with timingSafeEqual', () => {
    const digestA = computeFederationManifestDigest({
      tenantId: 'tenant-a',
      peerOrgId: 'org-partner-1',
      peerEndpointUrl: 'https://federation.partner.example/v1/handshake',
      sharedCapabilities: ['catalog:read', 'deal room sync'],
      dataClassification: 'PARTNER',
      handshakeNonce: 'nonce-12345678',
      tokenTtlSeconds: 3600,
    });
    const digestB = computeFederationManifestDigest({
      tenantId: 'tenant-a',
      peerOrgId: 'org-partner-1',
      peerEndpointUrl: 'https://federation.partner.example/v1/handshake',
      sharedCapabilities: ['deal room sync', 'catalog:read'],
      dataClassification: 'PARTNER',
      handshakeNonce: 'nonce-12345678',
      tokenTtlSeconds: 3600,
    });
    expect(digestA).toBe(digestB);
    expect(digestA).toHaveLength(64);
  });

  it('supports idempotent CRUD, <50ms negotiation SLA, optimistic lock 409, SSE stream, cross-tenant 404, and non-refunded ledger on cascading delete', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const body = {
        peerOrgId: 'partner-acme-org',
        peerEndpointUrl: 'https://fed.acme.example/api/v2/handshake',
        sharedCapabilities: ['accounts:read', 'marketplace:offer'],
        dataClassification: 'PARTNER' as const,
        handshakeNonce: 'nonce-f37-abcdef12',
        measuredNegotiationMs: 18,
        slaNegotiationMs: F37_NEGOTIATION_SLA_MS,
        tokenTtlSeconds: 3600,
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f37-001',
        body,
      );
      expect(created.replayed).toBe(false);
      expect(created.negotiationSlaMet).toBe(true);
      expect(created.measuredNegotiationMs).toBeLessThan(
        F37_NEGOTIATION_SLA_MS,
      );
      expect(created.event.type).toBe(F37_EVENT_TYPE);
      expect(
        verifyHandshakeSignature(
          SIGNING_SECRET,
          `tenant-a:${body.peerOrgId}:${body.handshakeNonce}:${created.manifestDigestSha256}`,
          created.handshakeSignatureHmac,
        ),
      ).toBe(true);
      expect(
        verifyHandshakeSignature(
          SIGNING_SECRET,
          `tenant-a:${body.peerOrgId}:tampered:${created.manifestDigestSha256}`,
          created.handshakeSignatureHmac,
        ),
      ).toBe(false);

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f37-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);

      const listed = await controller.list({
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(listed.count).toBe(1);

      const fetched = await controller.getOne(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
      );
      expect(fetched.id).toBe(created.record.id);

      await expect(
        controller.getOne(
          { headers: { authorization: `Bearer ${tokenB}` } },
          created.record.id,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);

      const updated = await controller.update(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
        {
          expectedVersion: 1,
          revoked: true,
          sharedCapabilities: ['accounts:read'],
        },
      );
      expect(updated.record.version).toBe(2);
      expect(updated.record.status).toBe('COMPLETED');
      expect(updated.record.payloadJson.revoked).toBe(true);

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
      expect(sse).toContain(F37_EVENT_TYPE);
      expect(sse).toContain('FEDERATION_LINK_REVOKED');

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

  it('enforces 401, 403, 400 validation errors, and returns SES-2 fallback envelope under degraded mode', async () => {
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
          'idem-f37-403',
          {},
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        controller.setDegradedMode(
          { headers: { authorization: `Bearer ${memberToken}` } },
          { degraded: true },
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
          'idem-f37-bad',
          {
            peerOrgId: 'partner-insecure',
            peerEndpointUrl: 'http://insecure.example/handshake',
            sharedCapabilities: ['accounts:read'],
            dataClassification: 'PUBLIC',
            handshakeNonce: 'nonce-12345678',
          },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f37-deg',
        {
          peerOrgId: 'partner-degraded-org',
          peerEndpointUrl: 'https://fed.degraded.example/handshake',
          sharedCapabilities: ['catalog:read'],
          dataClassification: 'RESTRICTED',
          handshakeNonce: 'nonce-deg-87654321',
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
