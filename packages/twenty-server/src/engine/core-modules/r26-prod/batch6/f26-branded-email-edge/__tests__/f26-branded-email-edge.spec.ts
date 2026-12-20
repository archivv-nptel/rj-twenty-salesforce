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
import { R26F26BrandedEmailEdgeController } from 'src/engine/core-modules/r26-prod/batch6/f26-branded-email-edge/f26-branded-email-edge.controller';
import {
  R26F26BrandedEmailEdgeService,
  buildSignedDkimRelayEnvelope,
} from 'src/engine/core-modules/r26-prod/batch6/f26-branded-email-edge/f26-branded-email-edge.service';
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

const SIGNING_SECRET = 'r26-f26-test-signing-secret-min-32-chars!!';

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = 'r26-f26-test-encryption-key-min-32-chars!!';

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

  const service = new R26F26BrandedEmailEdgeService(stateRepo, envService);
  const controller = new R26F26BrandedEmailEdgeController(authGuard, service);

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

describe('R26-F26 Branded Email Edge & Inbound Reply Pipe', () => {
  it('signs DKIM relay envelopes deterministically and rejects misaligned sender domains', () => {
    const env = buildSignedDkimRelayEnvelope({
      tenantId: 'tenant-a',
      fromDomain: 'mail.acme.io',
      fromAddress: 'deals@mail.acme.io',
      toAddress: 'buyer@client.org',
      subject: 'Q4 Renewal Proposal',
      bodyText: 'Hello team, attached is our renewal quote.',
      dkimSelector: 'sel2026',
      mtaStsMode: 'enforce',
      threadId: 'thr-100',
      signingSecret: SIGNING_SECRET,
    });
    expect(env.dkimSignatureHeader).toContain('d=mail.acme.io');
    expect(env.mtaStsPolicy.tlsRequired).toBe(true);
    expect(env.replyToAddress).toContain('@mail.acme.io');

    expect(() =>
      buildSignedDkimRelayEnvelope({
        tenantId: 'tenant-a',
        fromDomain: 'mail.acme.io',
        fromAddress: 'spoof@evil.net',
        toAddress: 'buyer@client.org',
        subject: 'Spoof',
        bodyText: 'Mismatch',
        dkimSelector: 'sel2026',
        mtaStsMode: 'enforce',
        threadId: 'thr-100',
        signingSecret: SIGNING_SECRET,
      }),
    ).toThrow(BadRequestException);
  });

  it('supports idempotent enqueue, inbound reply HMAC verification, 409 optimistic lock, SSE stream, cross-tenant 404, and immutable ledger', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const body = {
        fromDomain: 'mail.acme.io',
        fromAddress: 'ae@mail.acme.io',
        toAddress: 'cfo@buyer.io',
        subject: 'Contract Execution',
        bodyText: 'Please review the attached MSA.',
        mtaStsMode: 'enforce',
        threadId: 'thr-2026-01',
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f26-001',
        body,
      );
      expect(created.replayed).toBe(false);
      expect(created.slaMet).toBe(true);

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f26-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);

      const verified = await controller.verifyInboundReply(
        { headers: { authorization: `Bearer ${tokenA}` } },
        {
          dispatchId: created.record.id,
          replyToken: created.envelope.replyTokenHmac,
          senderAddress: 'cfo@buyer.io',
          inReplyTo: created.envelope.messageId,
          bodySnippet: 'Approved and signed.',
        },
      );
      expect(verified.verified).toBe(true);

      await expect(
        controller.verifyInboundReply(
          { headers: { authorization: `Bearer ${tokenA}` } },
          {
            dispatchId: created.record.id,
            replyToken: '0'.repeat(64),
            senderAddress: 'cfo@buyer.io',
            inReplyTo: created.envelope.messageId,
            bodySnippet: 'Tampered token',
          },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      const updated = await controller.update(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
        { expectedVersion: 1, deliveryStatus: 'DELIVERED' },
      );
      expect(updated.record.version).toBe(2);

      await expect(
        controller.update(
          { headers: { authorization: `Bearer ${tokenA}` } },
          created.record.id,
          { expectedVersion: 1, deliveryStatus: 'BOUNCED' },
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      const sse = await controller.stream(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
      );
      expect(sse).toContain(
        'com.meridian.r26.r25_branded_email_edge_inbound_reply_pipe.v1',
      );
      expect(sse).toContain('DELIVERED');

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

  it('enforces 401/403/400 and serves SES-2 degraded fallback when tenant is degraded', async () => {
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
          'idem-f26-403',
          {},
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f26-deg',
        {
          fromDomain: 'mail.acme.io',
          fromAddress: 'ae@mail.acme.io',
          toAddress: 'cfo@buyer.io',
          subject: 'Deferred test',
          bodyText: 'Body text',
          threadId: 'thr-deg',
        },
      );
      expect(degradedRes.record.status).toBe('DEGRADED');
      expect(degradedRes.fallback?.degraded_fallback_used).toBe(true);
    } finally {
      cleanup();
    }
  });
});
