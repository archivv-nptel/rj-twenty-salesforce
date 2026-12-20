import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import { verifyHmacSha256 } from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type R26Batch2CheckpointEntity,
  type R26Batch2UsageLedgerEntity,
  type R26F06HybridSearchStateEntity,
  type R26F07WebRtcDialerStateEntity,
  type R26F08CrmMigratorStateEntity,
  type R26F09RebacIsolationStateEntity,
  type R26F10AiRouterDlpStateEntity,
} from 'src/engine/core-modules/r26-prod/batch2/entities/r26-batch2.entities';
import { R26F07WebRtcDialerController } from 'src/engine/core-modules/r26-prod/batch2/f07-webrtc-dialer/f07-webrtc-dialer.controller';
import { R26F07WebRtcDialerService } from 'src/engine/core-modules/r26-prod/batch2/f07-webrtc-dialer/f07-webrtc-dialer.service';
import { TypeOrmR26Batch2StateRepository } from 'src/engine/core-modules/r26-prod/batch2/repositories/r26-batch2-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockTypeOrmRepo<T extends { id: string }>() {
  const rows: T[] = [];
  const matchesWhere = (row: T, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(
      ([k, v]) => (row as Record<string, unknown>)[k] === v,
    );

  return {
    rows,
    create: jest.fn((data: Partial<T>) => ({
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      recordedAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entity: T) => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = { ...entity };
      } else {
        rows.push({ ...entity });
      }
      return entity;
    }),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return rows.find((r) => matchesWhere(r, where)) ?? null;
    }),
    find: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return rows.filter((r) => matchesWhere(r, where));
    }),
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        patch: Partial<T>,
      ): Promise<{ affected: number }> => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          if (matchesWhere(rows[i], where)) {
            rows[i] = { ...rows[i], ...patch, updatedAt: new Date() };
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(
      async (where: Record<string, unknown>): Promise<{ affected: number }> => {
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (matchesWhere(rows[i], where)) {
            rows.splice(i, 1);
          }
        }
        return { affected: before - rows.length };
      },
    ),
  };
}

describe('R26-F07 R27 Embedded WebRTC Sales Dialer (Production 4-Layer Suite)', () => {
  const secret = 'r26-f07-test-signing-secret-at-least-32-chars-007';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let store: TypeOrmR26Batch2StateRepository;
  let service: R26F07WebRtcDialerService;
  let controller: R26F07WebRtcDialerController;

  const makeAuthReq = (
    workspaceId: string,
    userId: string,
    roles: ('viewer' | 'member' | 'operator' | 'admin')[] = ['operator'],
  ) => {
    const token = signR26Token(
      {
        sub: userId,
        workspaceId,
        roles,
        iss: 'twenty-r26-prod',
        aud: 'twenty-r26-api',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      secret,
    );
    return {
      headers: {
        authorization: `Bearer ${token}`,
      },
    };
  };

  const makeValidSessionPayload = (
    overrides: Record<string, unknown> = {},
  ) => ({
    sessionLabel: 'Enterprise Discovery Call',
    direction: 'OUTBOUND',
    callerNumber: '+14155550101',
    calleeNumber: '+14155550199',
    sipTargetUri: 'sips:sales-edge@sip.meridian.example.com',
    iceServers: [
      { urls: 'stun:stun.meridian.example.com:3478' },
      {
        urls: 'turns:turn.meridian.example.com:5349',
        username: 'r27-turn-user',
        credentialType: 'password',
      },
    ],
    recordingConsent: {
      granted: true,
      dualPartyRequired: true,
      jurisdiction: 'US-CA',
    },
    webhookTarget: {
      url: 'https://crm.meridian.example.com/webhooks/webrtc',
      maxAttempts: 4,
      baseDelayMs: 500,
      maxJitterMs: 200,
      consecutiveFailures: 0,
    },
    crmContactId: 'contact-acme-001',
    ...overrides,
  });

  beforeEach(() => {
    envService = new R26ProdEnvService({
      get: (k: string) =>
        (
          ({
            APP_SECRET: secret,
            R26_AUTH_ISSUER: 'twenty-r26-prod',
            R26_AUTH_AUDIENCE: 'twenty-r26-api',
          }) as Record<string, string>
        )[k],
    });
    authGuard = new R26ProdAuthGuard(envService, undefined, {
      findActiveMembership: async (userId, workspaceId) => ({
        userId,
        workspaceId,
        roles: userId.includes('viewer') ? ['viewer'] : ['operator'],
        active: true,
      }),
    });

    const f06Repo = createMockTypeOrmRepo<R26F06HybridSearchStateEntity>();
    const f07Repo = createMockTypeOrmRepo<R26F07WebRtcDialerStateEntity>();
    const f08Repo = createMockTypeOrmRepo<R26F08CrmMigratorStateEntity>();
    const f09Repo = createMockTypeOrmRepo<R26F09RebacIsolationStateEntity>();
    const f10Repo = createMockTypeOrmRepo<R26F10AiRouterDlpStateEntity>();
    const ledgerRepo = createMockTypeOrmRepo<R26Batch2UsageLedgerEntity>();
    const ckptRepo = createMockTypeOrmRepo<R26Batch2CheckpointEntity>();

    store = new TypeOrmR26Batch2StateRepository(
      f06Repo as unknown as Repository<R26F06HybridSearchStateEntity>,
      f07Repo as unknown as Repository<R26F07WebRtcDialerStateEntity>,
      f08Repo as unknown as Repository<R26F08CrmMigratorStateEntity>,
      f09Repo as unknown as Repository<R26F09RebacIsolationStateEntity>,
      f10Repo as unknown as Repository<R26F10AiRouterDlpStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch2UsageLedgerEntity>,
      ckptRepo as unknown as Repository<R26Batch2CheckpointEntity>,
    );
    service = new R26F07WebRtcDialerService(store, envService);
    controller = new R26F07WebRtcDialerController(authGuard, service);
  });

  it('creates a WebRTC dialer session with idempotency replay, CloudEvent 1.0, HMAC-SHA256 webhook signature verification, and deterministic exponential backoff', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const payload = makeValidSessionPayload();

    const created = await controller.create(req, payload, 'idem-f07-001');
    expect(created.feature).toBe('R26-F07');
    expect(created.replayed).toBe(false);
    expect(created.record.status).toBe('ACTIVE');
    expect(created.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.r27_embedded_webrtc_sales_dialer.v1',
    );
    expect(created.latencyMs).toBeGreaterThan(0);

    // Verify real HMAC-SHA256 signature against secret
    expect(created.webhookDispatch.signatureHeader).toBe(
      'x-r26-signature-sha256',
    );
    expect(
      verifyHmacSha256(
        secret,
        created.webhookDispatch.signedPayload,
        created.webhookDispatch.signatureHex,
      ),
    ).toBe(true);
    expect(
      service.verifyWebhookSignature(
        created.webhookDispatch.signedPayload,
        created.webhookDispatch.signatureHex,
      ),
    ).toBe(true);
    expect(
      verifyHmacSha256(
        secret,
        `${created.webhookDispatch.signedPayload}tampered`,
        created.webhookDispatch.signatureHex,
      ),
    ).toBe(false);

    // Verify deterministic exponential backoff schedule with bounded jitter
    const schedule = created.webhookDispatch.backoffSchedule;
    expect(schedule).toHaveLength(4);
    expect(schedule.map((s) => s.exponentialDelayMs)).toEqual([
      500, 1000, 2000, 4000,
    ]);
    for (const item of schedule) {
      expect(item.deterministicJitterMs).toBeGreaterThanOrEqual(0);
      expect(item.deterministicJitterMs).toBeLessThanOrEqual(200);
      expect(item.totalDelayMs).toBe(
        item.exponentialDelayMs + item.deterministicJitterMs,
      );
    }
    const repeatedSchedule = service.computeBackoffSchedule(
      'https://crm.meridian.example.com/webhooks/webrtc',
      4,
      500,
      200,
    );
    expect(repeatedSchedule).toEqual(schedule);

    // Idempotency replay returns exact same record without creating duplicate
    const replayed = await controller.create(req, payload, 'idem-f07-001');
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);

    const listed = await controller.list(req);
    expect(listed.count).toBe(1);
    expect(listed.records[0].id).toBe(created.record.id);
  });

  it('supports optimistic locking PATCH, per-target circuit breaker OPEN after 5 failures, SSE stream, and cascading DELETE with non-refunded ledger', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(
      req,
      makeValidSessionPayload({
        webhookTarget: {
          url: 'https://crm.meridian.example.com/webhooks/flaky',
          maxAttempts: 3,
          baseDelayMs: 250,
          maxJitterMs: 50,
          consecutiveFailures: 4,
        },
      }),
      'idem-f07-002',
    );
    expect(created.webhookDispatch.circuitState).toBe('CLOSED');
    expect(created.webhookDispatch.dispatchAllowed).toBe(true);

    // 5th consecutive failure opens the per-target circuit breaker
    const updated = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      callState: 'CONNECTED',
      durationSeconds: 185,
      simulateDeliveryFailure: true,
    });
    expect(updated.record.version).toBe(2);
    expect(updated.webhookDispatch.consecutiveFailures).toBe(5);
    expect(updated.webhookDispatch.circuitState).toBe('OPEN');
    expect(updated.webhookDispatch.dispatchAllowed).toBe(false);

    // Stale expectedVersion -> 409 ConflictException
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        callState: 'COMPLETED',
      }),
    ).rejects.toThrow(ConflictException);

    // SSE stream returns valid text/event-stream frames
    const sse = await controller.stream(req, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('WEBHOOK_TARGET_CIRCUIT_OPEN');
    expect(sse).toContain('event: state');

    // Cascading delete removes checkpoints while usage ledger retains consumed units
    const deleted = await controller.remove(req, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usage = await controller.usage(req);
    expect(usage.totalUnits).toBe(2);
    expect(usage.totalEvents).toBe(3);
  });

  it('rejects invalid E.164 numbers, non-HTTPS webhooks, missing dual-party consent, and self-dialing with 400 BadRequestException', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');

    // Invalid E.164 phone number
    await expect(
      controller.create(
        req,
        makeValidSessionPayload({ calleeNumber: '415-555-0199' }),
        'idem-bad-e164',
      ),
    ).rejects.toThrow(BadRequestException);

    // Non-HTTPS webhook callback URL
    await expect(
      controller.create(
        req,
        makeValidSessionPayload({
          webhookTarget: {
            url: 'http://insecure.example.com/hook',
            maxAttempts: 3,
            baseDelayMs: 500,
            maxJitterMs: 100,
            consecutiveFailures: 0,
          },
        }),
        'idem-bad-webhook',
      ),
    ).rejects.toThrow(BadRequestException);

    // Dual-party recording consent required but not granted
    await expect(
      controller.create(
        req,
        makeValidSessionPayload({
          recordingConsent: {
            granted: false,
            dualPartyRequired: true,
            jurisdiction: 'US-CA',
          },
        }),
        'idem-no-consent',
      ),
    ).rejects.toThrow(BadRequestException);

    // Self-dialing rejected
    await expect(
      controller.create(
        req,
        makeValidSessionPayload({
          callerNumber: '+14155550101',
          calleeNumber: '+14155550101',
        }),
        'idem-self-dial',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('enforces fail-closed auth (401), RBAC (403), cross-tenant isolation (404), and per-tenant [SES-2] degraded fallback', async () => {
    // Unauthenticated spoofed headers -> 401
    await expect(
      controller.list({
        headers: { 'x-tenant-id': 'ws-alpha', 'x-actor-id': 'attacker' },
      }),
    ).rejects.toThrow(UnauthorizedException);

    // Viewer cannot create (403)
    const viewerReq = makeAuthReq('ws-alpha', 'user-viewer-1', ['viewer']);
    await expect(
      controller.create(viewerReq, makeValidSessionPayload(), 'idem-viewer'),
    ).rejects.toThrow(ForbiddenException);

    // Per-tenant degraded mode affects ONLY ws-alpha, not ws-beta
    const alphaReq = makeAuthReq('ws-alpha', 'user-op-1');
    const betaReq = makeAuthReq('ws-beta', 'user-op-2');
    await controller.setDegradedMode(alphaReq, { degraded: true });

    const degradedRes = await controller.create(
      alphaReq,
      makeValidSessionPayload(),
      'idem-degraded',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');
    expect(degradedRes.webhookDispatch.dispatchAllowed).toBe(false);
    expect(degradedRes.fallback?.degraded_fallback_used).toBe(true);
    expect(degradedRes.fallback?.code).toBe('OWN16_PROVIDER_UNAVAILABLE');

    // Cross-tenant read from ws-beta -> 404 NotFoundException
    await expect(
      controller.getOne(betaReq, degradedRes.record.id),
    ).rejects.toThrow(NotFoundException);

    // ws-beta is NOT degraded
    const betaRes = await controller.create(
      betaReq,
      makeValidSessionPayload(),
      'idem-beta',
    );
    expect((betaRes.record as R26StateRow).status).toBe('ACTIVE');
    expect(betaRes.webhookDispatch.dispatchAllowed).toBe(true);
    expect(betaRes.fallback).toBeUndefined();
  });

  it('fails closed when signing secret is missing and enforces per-tenant 429 rate limiting', async () => {
    const missingSecretEnv = new R26ProdEnvService({
      get: () => undefined,
    });
    const failClosedService = new R26F07WebRtcDialerService(
      store,
      missingSecretEnv,
    );

    await expect(
      failClosedService.createSession(
        'ws-alpha',
        'user-op-1',
        'idem-no-secret',
        makeValidSessionPayload() as never,
      ),
    ).rejects.toThrow(ServiceUnavailableException);

    // Exhaust 120-token per-tenant bucket synchronously (no setTimeout)
    for (let i = 0; i < 120; i += 1) {
      await service.listSessions('ws-burst', 10);
    }
    await expect(service.listSessions('ws-burst', 10)).rejects.toThrow(
      HttpException,
    );
  });
});
