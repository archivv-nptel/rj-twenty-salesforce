import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type Repository } from 'typeorm';

import {
  type R26Batch1CheckpointEntity,
  type R26Batch1UsageLedgerEntity,
  type R26F01TerritoryRebacStateEntity,
  type R26F02DealToCashStateEntity,
  type R26F03AccountResearchStateEntity,
  type R26F04EmailEdgeSyncStateEntity,
  type R26F05RevenueForecastStateEntity,
  type R26StateRow,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import { R26F04EmailEdgeSyncController } from 'src/engine/core-modules/r26-prod/batch1/f04-email-edge-sync/f04-email-edge-sync.controller';
import {
  R26F04EmailEdgeSyncService,
  buildEmailWebhookSigningPayload,
  type EmailEdgeSyncPersistedPayload,
} from 'src/engine/core-modules/r26-prod/batch1/f04-email-edge-sync/f04-email-edge-sync.service';
import { TypeOrmR26Batch1StateRepository } from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import {
  R26TenantResilienceGuard,
  computeHmacSha256,
  decryptAes256Gcm,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthenticatedPrincipal,
  type R26AuthRequestLike,
  type R26MembershipLookupPort,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import {
  R26ProdEnvService,
  type R26ConfigSource,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

type FilterRecord = Record<string, unknown>;

function matchesWhere(row: object, where: FilterRecord): boolean {
  const record = row as Record<string, unknown>;
  return Object.entries(where).every(([key, value]) => record[key] === value);
}

function createFakeTypeOrmRepo<T extends object>(): Repository<T> {
  const rows: T[] = [];

  const repo = {
    create(input: Partial<T>): T {
      const now = new Date();
      return {
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
        recordedAt: now,
        ...input,
      } as unknown as T;
    },
    async save(entity: T): Promise<T> {
      const candidate = entity as Record<string, unknown>;
      const id =
        typeof candidate.id === 'string' && candidate.id.length > 0
          ? candidate.id
          : randomUUID();
      const stored = {
        ...entity,
        id,
        updatedAt: new Date(),
      } as T;
      const idx = rows.findIndex(
        (r) => (r as Record<string, unknown>).id === id,
      );
      if (idx >= 0) {
        rows[idx] = stored;
      } else {
        rows.push(stored);
      }
      return stored;
    },
    async findOne(options: { where: FilterRecord }): Promise<T | null> {
      const found = rows.find((r) => matchesWhere(r, options.where));
      return found ? ({ ...found } as T) : null;
    },
    async find(options?: {
      where?: FilterRecord;
      order?: Record<string, 'ASC' | 'DESC'>;
      take?: number;
    }): Promise<T[]> {
      let result = options?.where
        ? rows.filter((r) => matchesWhere(r, options.where as FilterRecord))
        : [...rows];

      if (options?.order) {
        const entries = Object.entries(options.order);
        result.sort((a, b) => {
          for (const [field, dir] of entries) {
            const av = (a as Record<string, unknown>)[field];
            const bv = (b as Record<string, unknown>)[field];
            const aNum = av instanceof Date ? av.getTime() : Number(av ?? 0);
            const bNum = bv instanceof Date ? bv.getTime() : Number(bv ?? 0);
            if (aNum !== bNum) {
              return dir === 'ASC' ? aNum - bNum : bNum - aNum;
            }
          }
          return 0;
        });
      }

      if (typeof options?.take === 'number') {
        result = result.slice(0, options.take);
      }
      return result.map((r) => ({ ...r }) as T);
    },
    async update(
      criteria: FilterRecord,
      partial: Partial<T>,
    ): Promise<{ affected: number }> {
      let affected = 0;
      for (let i = 0; i < rows.length; i += 1) {
        if (matchesWhere(rows[i], criteria)) {
          rows[i] = {
            ...rows[i],
            ...partial,
            updatedAt: new Date(),
          } as T;
          affected += 1;
        }
      }
      return { affected };
    },
    async delete(criteria: FilterRecord): Promise<{ affected: number }> {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matchesWhere(rows[i], criteria)) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    },
  };

  return repo as unknown as Repository<T>;
}

const TEST_SIGNING_SECRET =
  'test-r26-f04-signing-secret-material-at-least-32-chars-001';
const TEST_ENCRYPTION_SECRET =
  'test-r26-f04-encryption-secret-material-at-least-32-chars-002';

function createTestHarness(resilienceGuard?: R26TenantResilienceGuard): {
  service: R26F04EmailEdgeSyncService;
  controller: R26F04EmailEdgeSyncController;
  envService: R26ProdEnvService;
  authGuard: R26ProdAuthGuard;
} {
  const configSource: R26ConfigSource = {
    get: (key: string): string | undefined => {
      const map: Record<string, string> = {
        R26_SIGNING_SECRET: TEST_SIGNING_SECRET,
        R26_ENCRYPTION_KEY: TEST_ENCRYPTION_SECRET,
        R26_AUTH_ISSUER: 'rj-twenty-salesforce',
        R26_AUTH_AUDIENCE: 'meridian-r26-api',
      };
      return map[key];
    },
  };

  const envService = new R26ProdEnvService(configSource);
  const stateRepo = new TypeOrmR26Batch1StateRepository(
    createFakeTypeOrmRepo<R26F01TerritoryRebacStateEntity>(),
    createFakeTypeOrmRepo<R26F02DealToCashStateEntity>(),
    createFakeTypeOrmRepo<R26F03AccountResearchStateEntity>(),
    createFakeTypeOrmRepo<R26F04EmailEdgeSyncStateEntity>(),
    createFakeTypeOrmRepo<R26F05RevenueForecastStateEntity>(),
    createFakeTypeOrmRepo<R26Batch1UsageLedgerEntity>(),
    createFakeTypeOrmRepo<R26Batch1CheckpointEntity>(),
  );

  const membershipLookup: R26MembershipLookupPort = {
    findActiveMembership: async (userId: string, workspaceId: string) => ({
      userId,
      workspaceId,
      roles: ['operator'],
      active: true,
    }),
  };

  const authGuard = new R26ProdAuthGuard(
    envService,
    undefined,
    membershipLookup,
  );
  const service = new R26F04EmailEdgeSyncService(
    stateRepo,
    envService,
    resilienceGuard,
  );
  const controller = new R26F04EmailEdgeSyncController(service, authGuard);

  return { service, controller, envService, authGuard };
}

function makePrincipal(
  tenantId: string,
  actorId: string,
): R26AuthenticatedPrincipal {
  return {
    tenantId,
    actorId,
    roles: ['operator'],
    authMethod: 'bearer_token',
  };
}

function makeSignedAuthRequest(
  tenantId: string,
  actorId: string,
  extraHeaders?: Record<string, string>,
): R26AuthRequestLike {
  const token = signR26Token(
    {
      sub: actorId,
      workspaceId: tenantId,
      roles: ['operator'],
      iss: 'rj-twenty-salesforce',
      aud: 'meridian-r26-api',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    TEST_SIGNING_SECRET,
  );

  return {
    headers: {
      authorization: `Bearer ${token}`,
      ...extraHeaders,
    },
  };
}

describe('R26-F04 Omnichannel Email Edge Sync', () => {
  const tenantAlpha = makePrincipal('tenant-alpha', 'user-alpha-1');
  const tenantBeta = makePrincipal('tenant-beta', 'user-beta-1');

  it('encrypts bodyText with AES-256-GCM without storing plaintext and extracts calibrated entities with verifiable sourceSpans', async () => {
    const { service } = createTestHarness();
    const subject = 'Enterprise renewal pricing for Q4 ($125,000)';
    const bodyText =
      'Hi team, please send the proposal and review the MSA before end of quarter. Confidential account note: project-zephyr-secret-991.';

    const result = await service.ingestEmailSync(tenantAlpha, {
      channel: 'GMAIL_SYNC',
      messageId: 'msg-gmail-001',
      senderEmail: 'buyer@acme.example',
      recipients: ['ae@meridian.example'],
      subject,
      bodyText,
    });

    expect(result.replayed).toBe(false);
    expect(result.checkpointId).toBeTruthy();
    expect(result.degradedFallbackUsed).toBe(false);
    expect(result.latencyMs).toBeGreaterThan(0);
    expect(result.event.specversion).toBe('1.0');
    expect(result.event.type).toBe(
      'com.meridian.r26.r25_omnichannel_email_edge_sync.v1',
    );

    const serializedPayload = JSON.stringify(result.record.payloadJson);
    expect(serializedPayload).not.toContain('project-zephyr-secret-991');
    expect(serializedPayload).not.toContain(bodyText);

    const payload = result.record
      .payloadJson as unknown as EmailEdgeSyncPersistedPayload;
    expect(payload.encryptedBody.algorithm).toBe('aes-256-gcm');
    expect(
      decryptAes256Gcm(TEST_ENCRYPTION_SECRET, payload.encryptedBody),
    ).toBe(bodyText);
    expect(service.decryptBodyEnvelope(payload.encryptedBody)).toBe(bodyText);

    expect(payload.extractedEntities.intent).toBe('RENEWAL_SIGNAL');
    expect(payload.extractedEntities.confidence).toBeGreaterThan(0.6);
    expect(payload.extractedEntities.confidence).toBeLessThanOrEqual(0.97);
    expect(payload.extractedEntities.dealSignals.length).toBeGreaterThan(0);
    expect(payload.extractedEntities.actionItems.length).toBeGreaterThan(0);
    expect(payload.extractedEntities.sourceSpans.length).toBeGreaterThan(0);

    for (const span of payload.extractedEntities.sourceSpans) {
      const sourceText = span.field === 'subject' ? subject : bodyText;
      expect(sourceText.slice(span.start, span.end)).toBe(span.text);
    }
  });

  it('accepts valid HMAC-SHA256 webhook signature for WEBHOOK_INBOUND channel', async () => {
    const { service } = createTestHarness();
    const webhookInput = {
      channel: 'WEBHOOK_INBOUND' as const,
      messageId: 'msg-wh-001',
      senderEmail: 'vp@contoso.example',
      recipients: ['deals@meridian.example'],
      subject: 'Contract signature ready for $250,000 annual plan',
      bodyText:
        'Please share the SOW so legal can sign the contract this week.',
    };

    const signingPayload = buildEmailWebhookSigningPayload(webhookInput);
    const validSignature = computeHmacSha256(
      TEST_SIGNING_SECRET,
      signingPayload,
    );

    const result = await service.ingestEmailSync(tenantAlpha, {
      ...webhookInput,
      webhookSignatureHex: validSignature,
    });

    const payload = result.record
      .payloadJson as unknown as EmailEdgeSyncPersistedPayload;
    expect(payload.webhookVerified).toBe(true);
    expect(result.record.status).toBe('ACTIVE');
  });

  it('replays idempotent ingest without duplicating state or consuming extra units', async () => {
    const { service } = createTestHarness();
    const input = {
      channel: 'IMAP_EDGE' as const,
      messageId: 'msg-imap-001',
      senderEmail: 'ops@globex.example',
      recipients: ['revops@meridian.example'],
      subject: 'Budget approval update',
      bodyText: 'Please prepare the quote for $50,000.',
      idempotencyKey: 'idem-key-imap-001',
    };

    const first = await service.ingestEmailSync(tenantAlpha, input);
    const second = await service.ingestEmailSync(tenantAlpha, input);

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.record.id).toBe(first.record.id);

    const usage = await service.getUsageSummary(tenantAlpha);
    expect(usage.totalUnits).toBe(2);
    expect(usage.totalEvents).toBe(1);
  });

  it('supports optimistic PATCH update, SSE progress streaming, and cascading DELETE preserving immutable usage ledger', async () => {
    const { service } = createTestHarness();
    const created = await service.ingestEmailSync(tenantAlpha, {
      channel: 'OUTLOOK_GRAPH',
      messageId: 'msg-outlook-001',
      senderEmail: 'cfo@initech.example',
      recipients: ['sales@meridian.example'],
      subject: 'Schedule a demo for enterprise license',
      bodyText: 'Can we schedule the demo and review pricing by Friday?',
    });

    const updated = await service.updateSync(tenantAlpha, created.record.id, {
      expectedVersion: 1,
      status: 'COMPLETED',
      reviewDisposition: 'APPROVED',
      extractedEntities: {
        actionItems: ['Send enterprise pricing sheet'],
      },
    });

    expect(updated.record.version).toBe(2);
    expect(updated.record.status).toBe('COMPLETED');
    const updatedPayload = updated.record
      .payloadJson as unknown as EmailEdgeSyncPersistedPayload;
    expect(updatedPayload.reviewDisposition).toBe('APPROVED');
    expect(updatedPayload.extractedEntities.actionItems).toEqual([
      'Send enterprise pricing sheet',
    ]);
    expect(updatedPayload.encryptedBody.algorithm).toBe('aes-256-gcm');

    const sse = await service.streamProgressSse(tenantAlpha, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('event: sync.status');
    expect(sse).toContain(created.record.id);

    const usageBeforeDelete = await service.getUsageSummary(tenantAlpha);
    expect(usageBeforeDelete.totalUnits).toBe(3);

    const deleted = await service.deleteSync(tenantAlpha, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    await expect(
      service.getSyncById(tenantAlpha, created.record.id),
    ).rejects.toThrow(NotFoundException);

    const usageAfterDelete = await service.getUsageSummary(tenantAlpha);
    expect(usageAfterDelete.totalUnits).toBe(3);
    expect(usageAfterDelete.totalEvents).toBe(3);
  });

  it('executes [SES-2] deterministic heuristic fallback when tenant degraded mode is enabled without affecting other tenants', async () => {
    const { service } = createTestHarness();

    const toggle = service.setTenantDegraded(tenantAlpha, { degraded: true });
    expect(toggle.degraded).toBe(true);

    const degradedResult = await service.ingestEmailSync(tenantAlpha, {
      channel: 'GMAIL_SYNC',
      messageId: 'msg-degraded-001',
      senderEmail: 'lead@acme.example',
      recipients: ['ae@meridian.example'],
      subject: 'Urgent pricing proposal for $90,000',
      bodyText: 'Need full review of contract terms.',
    });

    expect(degradedResult.degradedFallbackUsed).toBe(true);
    expect(degradedResult.record.status).toBe('DEGRADED');
    expect(degradedResult.fallbackEnvelope?.code).toBe(
      'OWN16_PROVIDER_UNAVAILABLE',
    );
    expect(degradedResult.fallbackEnvelope?.degraded_fallback_used).toBe(true);

    const normalOtherTenant = await service.ingestEmailSync(tenantBeta, {
      channel: 'GMAIL_SYNC',
      messageId: 'msg-normal-001',
      senderEmail: 'lead@other.example',
      recipients: ['ae@meridian.example'],
      subject: 'Urgent pricing proposal for $90,000',
      bodyText: 'Need full review of contract terms.',
    });
    expect(normalOtherTenant.degradedFallbackUsed).toBe(false);
    expect(normalOtherTenant.record.status).toBe('ACTIVE');
  });

  it('authenticates controller requests via R26ProdAuthGuard and rejects spoofed x-tenant-id headers', async () => {
    const { controller } = createTestHarness();
    const validReq = makeSignedAuthRequest('tenant-alpha', 'user-alpha-1');

    const created = await controller.ingestEmailSync(
      validReq,
      {
        channel: 'GMAIL_SYNC',
        messageId: 'msg-ctrl-001',
        senderEmail: 'buyer@acme.example',
        recipients: ['ae@meridian.example'],
        subject: 'Proposal follow up',
        bodyText: 'Please review the proposal.',
      },
      'idem-f04-ctrl-001',
    );
    expect(created.record.tenantId).toBe('tenant-alpha');
    expect(created.record.createdBy).toBe('user-alpha-1');

    const listed = await controller.listSyncs(validReq, { limit: '10' });
    expect(listed.count).toBe(1);

    const spoofedReq = makeSignedAuthRequest('tenant-alpha', 'user-alpha-1', {
      'x-tenant-id': 'tenant-beta',
    });
    await expect(controller.listSyncs(spoofedReq, {})).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('rejects missing or short Idempotency-Key header on POST with 400 BadRequestException', async () => {
    const { controller } = createTestHarness();
    const validReq = makeSignedAuthRequest('tenant-alpha', 'user-alpha-1');
    const body = {
      channel: 'GMAIL_SYNC',
      messageId: 'msg-ctrl-idem-missing',
      senderEmail: 'buyer@acme.example',
      recipients: ['ae@meridian.example'],
      subject: 'Proposal follow up',
      bodyText: 'Please review the proposal.',
    };

    await expect(controller.ingestEmailSync(validReq, body)).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      controller.ingestEmailSync(validReq, body, 'ab'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.ingestEmailSync(validReq, body, '   '),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects tampered or missing HMAC-SHA256 webhook signatures with 401 UnauthorizedException', async () => {
    const { service } = createTestHarness();
    const baseWebhookInput = {
      channel: 'WEBHOOK_INBOUND' as const,
      messageId: 'msg-wh-bad-001',
      senderEmail: 'attacker@spoof.example',
      recipients: ['deals@meridian.example'],
      subject: 'Wire transfer request',
      bodyText: 'Tampered payload body.',
    };

    await expect(
      service.ingestEmailSync(tenantAlpha, {
        ...baseWebhookInput,
        webhookSignatureHex: 'a'.repeat(64),
      }),
    ).rejects.toThrow(UnauthorizedException);

    await expect(
      service.ingestEmailSync(tenantAlpha, baseWebhookInput),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects invalid email and malformed Zod payloads with 400 BadRequestException', async () => {
    const { service } = createTestHarness();

    await expect(
      service.ingestEmailSync(tenantAlpha, {
        channel: 'GMAIL_SYNC',
        messageId: 'msg-invalid-001',
        senderEmail: 'not-an-email',
        recipients: [],
        subject: '',
        bodyText: 'hello',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects stale expectedVersion updates with 409 ConflictException', async () => {
    const { service } = createTestHarness();
    const created = await service.ingestEmailSync(tenantAlpha, {
      channel: 'GMAIL_SYNC',
      messageId: 'msg-conflict-001',
      senderEmail: 'buyer@acme.example',
      recipients: ['ae@meridian.example'],
      subject: 'Contract review',
      bodyText: 'Please review the contract.',
    });

    await service.updateSync(tenantAlpha, created.record.id, {
      expectedVersion: 1,
      reviewDisposition: 'FLAGGED',
    });

    await expect(
      service.updateSync(tenantAlpha, created.record.id, {
        expectedVersion: 1,
        reviewDisposition: 'APPROVED',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces cross-tenant isolation by returning 404 NotFoundException on read, update, stream, and delete', async () => {
    const { service } = createTestHarness();
    const created = await service.ingestEmailSync(tenantAlpha, {
      channel: 'IMAP_EDGE',
      messageId: 'msg-iso-001',
      senderEmail: 'buyer@acme.example',
      recipients: ['ae@meridian.example'],
      subject: 'Private deal terms',
      bodyText: 'Confidential pricing details.',
    });

    const recordId = (created.record as R26StateRow).id;

    await expect(service.getSyncById(tenantBeta, recordId)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      service.updateSync(tenantBeta, recordId, {
        expectedVersion: 1,
        reviewDisposition: 'ARCHIVED',
      }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.streamProgressSse(tenantBeta, recordId),
    ).rejects.toThrow(NotFoundException);
    await expect(service.deleteSync(tenantBeta, recordId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('enforces per-tenant rate-limit exhaustion with 429 Too Many Requests', async () => {
    const tightGuard = new R26TenantResilienceGuard(5, 30_000, 2, 0.001);
    const { service } = createTestHarness(tightGuard);

    await service.listSyncs(tenantAlpha);
    await service.listSyncs(tenantAlpha);

    let caughtError: unknown = null;
    try {
      await service.listSyncs(tenantAlpha);
    } catch (error: unknown) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(HttpException);
    expect((caughtError as HttpException).getStatus()).toBe(
      HttpStatus.TOO_MANY_REQUESTS,
    );
  });
});
