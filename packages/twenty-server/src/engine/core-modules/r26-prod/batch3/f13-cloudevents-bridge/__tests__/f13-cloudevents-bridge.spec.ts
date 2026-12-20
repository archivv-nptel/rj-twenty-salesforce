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
  type R26Batch3CheckpointEntity,
  type R26Batch3UsageLedgerEntity,
  type R26F11TelemetrySloWindowStateEntity,
  type R26F12McpToolInvocationStateEntity,
  type R26F13CloudEventsOutboxStateEntity,
  type R26F14SearchSyncCheckpointStateEntity,
  type R26F15CiQualitySnapshotStateEntity,
} from 'src/engine/core-modules/r26-prod/batch3/entities/r26-batch3.entities';
import { R26F13CloudEventsBridgeController } from 'src/engine/core-modules/r26-prod/batch3/f13-cloudevents-bridge/f13-cloudevents-bridge.controller';
import { R26F13CloudEventsBridgeService } from 'src/engine/core-modules/r26-prod/batch3/f13-cloudevents-bridge/f13-cloudevents-bridge.service';
import { TypeOrmR26Batch3StateRepository } from 'src/engine/core-modules/r26-prod/batch3/repositories/r26-batch3-state.repository';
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

describe('R26-F13 R03 CloudEvents & Durable Workflow Bridge (Production 4-Layer Suite)', () => {
  const secret = 'r26-f13-test-signing-secret-at-least-32-chars-013';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let store: TypeOrmR26Batch3StateRepository;
  let service: R26F13CloudEventsBridgeService;
  let controller: R26F13CloudEventsBridgeController;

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

  const makeValidBridgePayload = (overrides: Record<string, unknown> = {}) => ({
    workflowName: 'Deal Won -> n8n ERP Provisioning Bridge',
    eventSubject: 'opportunity/opp-9001/closed-won',
    workflowSteps: [
      { id: 'ingest', name: 'Ingest CloudEvent', adapter: 'internal' },
      { id: 'enrich', name: 'Enrich Account Data', adapter: 'n8n' },
      { id: 'invoice', name: 'Provision ERP Invoice', adapter: 'temporal' },
    ],
    workflowEdges: [
      { from: 'ingest', to: 'enrich' },
      { from: 'enrich', to: 'invoice' },
    ],
    dispatchTarget: {
      endpointUrl: 'https://n8n.meridian.example.com/webhooks/r03-bridge',
      maxAttempts: 3,
      baseDelayMs: 500,
      maxJitterMs: 200,
    },
    eventPayload: {
      opportunityId: 'opp-9001',
      amountCents: 2500000,
      currency: 'USD',
    },
    correlationId: 'corr-r03-9001',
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

    const f11Repo =
      createMockTypeOrmRepo<R26F11TelemetrySloWindowStateEntity>();
    const f12Repo = createMockTypeOrmRepo<R26F12McpToolInvocationStateEntity>();
    const f13Repo = createMockTypeOrmRepo<R26F13CloudEventsOutboxStateEntity>();
    const f14Repo =
      createMockTypeOrmRepo<R26F14SearchSyncCheckpointStateEntity>();
    const f15Repo = createMockTypeOrmRepo<R26F15CiQualitySnapshotStateEntity>();
    const ledgerRepo = createMockTypeOrmRepo<R26Batch3UsageLedgerEntity>();
    const ckptRepo = createMockTypeOrmRepo<R26Batch3CheckpointEntity>();

    store = new TypeOrmR26Batch3StateRepository(
      f11Repo as unknown as Repository<R26F11TelemetrySloWindowStateEntity>,
      f12Repo as unknown as Repository<R26F12McpToolInvocationStateEntity>,
      f13Repo as unknown as Repository<R26F13CloudEventsOutboxStateEntity>,
      f14Repo as unknown as Repository<R26F14SearchSyncCheckpointStateEntity>,
      f15Repo as unknown as Repository<R26F15CiQualitySnapshotStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch3UsageLedgerEntity>,
      ckptRepo as unknown as Repository<R26Batch3CheckpointEntity>,
    );
    service = new R26F13CloudEventsBridgeService(store, envService);
    controller = new R26F13CloudEventsBridgeController(authGuard, service);
  });

  it('enqueues a CloudEvents 1.0 outbox record with HMAC-SHA256 signature verification, DAG topological order, deterministic backoff, <50ms SLA, and idempotency replay', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const payload = makeValidBridgePayload();

    const created = await controller.create(req, payload, 'idem-f13-001');
    expect(created.feature).toBe('R26-F13');
    expect(created.replayed).toBe(false);
    expect(created.record.status).toBe('PENDING');
    expect(created.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.r03_cloudevents_durable_workflow_bridge.v1',
    );
    expect(created.topologicalOrder).toEqual(['ingest', 'enrich', 'invoice']);
    expect(created.outboxDispatch.dispatchState).toBe('PENDING');
    expect(created.outboxDispatch.outboxSequence).toBe(1);
    expect(created.outboxDispatch.nextPollAtIso).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
    expect(created.latencyMs).toBeGreaterThan(0);
    expect(created.enqueueSlaTargetMs).toBe(50);
    expect(created.enqueueSlaMet).toBe(true);

    // Real HMAC-SHA256 verification
    expect(created.outboxDispatch.signatureHeader).toBe(
      'x-r26-cloudevent-signature-sha256',
    );
    expect(
      verifyHmacSha256(
        secret,
        created.outboxDispatch.signedPayload,
        created.outboxDispatch.signatureHex,
      ),
    ).toBe(true);
    expect(
      service.verifyCloudEventSignature(
        created.outboxDispatch.signedPayload,
        created.outboxDispatch.signatureHex,
      ),
    ).toBe(true);
    expect(
      verifyHmacSha256(
        secret,
        `${created.outboxDispatch.signedPayload}tampered`,
        created.outboxDispatch.signatureHex,
      ),
    ).toBe(false);

    // Deterministic exponential backoff schedule
    const schedule = created.outboxDispatch.backoffSchedule;
    expect(schedule).toHaveLength(3);
    expect(schedule.map((s) => s.exponentialDelayMs)).toEqual([
      500, 1000, 2000,
    ]);
    for (const item of schedule) {
      expect(item.deterministicJitterMs).toBeGreaterThanOrEqual(0);
      expect(item.deterministicJitterMs).toBeLessThanOrEqual(200);
      expect(item.totalDelayMs).toBe(
        item.exponentialDelayMs + item.deterministicJitterMs,
      );
    }
    expect(
      service.computeBackoffSchedule(
        'https://n8n.meridian.example.com/webhooks/r03-bridge',
        3,
        500,
        200,
      ),
    ).toEqual(schedule);

    // Idempotency replay returns exact same record without creating duplicate
    const replayed = await controller.create(req, payload, 'idem-f13-001');
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);

    const listed = await controller.list(req);
    expect(listed.count).toBe(1);
    expect(listed.records[0].id).toBe(created.record.id);
  });

  it('transitions outbox state PENDING -> DISPATCHED -> ACKED, enforces 409 optimistic locking, streams SSE, and performs cascading DELETE with immutable ledger', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(
      req,
      makeValidBridgePayload(),
      'idem-f13-acked',
    );

    const dispatched = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      dispatchState: 'DISPATCHED',
    });
    expect(dispatched.record.version).toBe(2);
    expect(dispatched.record.status).toBe('ACTIVE');
    expect(dispatched.outboxDispatch.dispatchState).toBe('DISPATCHED');
    expect(dispatched.outboxDispatch.attemptCount).toBe(1);

    // Stale expectedVersion -> 409 ConflictException
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        dispatchState: 'ACKED',
      }),
    ).rejects.toThrow(ConflictException);

    const acked = await controller.update(req, created.record.id, {
      expectedVersion: 2,
      dispatchState: 'ACKED',
    });
    expect(acked.record.version).toBe(3);
    expect(acked.record.status).toBe('COMPLETED');
    expect(acked.outboxDispatch.dispatchState).toBe('ACKED');
    expect(acked.outboxDispatch.nextPollAtIso).toBeNull();
    expect(acked.outboxDispatch.dispatchAllowed).toBe(false);

    // Terminal ACKED cannot transition back to PENDING
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 3,
        dispatchState: 'PENDING',
      }),
    ).rejects.toThrow(BadRequestException);

    // SSE stream returns checkpoints and final state frame
    const sse = await controller.stream(req, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('OUTBOX_DISPATCHED');
    expect(sse).toContain('OUTBOX_ACKED');
    expect(sse).toContain('event: state');

    // Cascading delete removes checkpoints while usage ledger retains consumed units
    const deleted = await controller.remove(req, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(3);

    const usage = await controller.usage(req);
    expect(usage.totalUnits).toBe(3);
    expect(usage.totalEvents).toBe(4);
  });

  it('transitions outbox entry to DEAD_LETTER after exhausting maxAttempts delivery failures', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(
      req,
      makeValidBridgePayload({
        dispatchTarget: {
          endpointUrl: 'https://n8n.meridian.example.com/webhooks/flaky',
          maxAttempts: 2,
          baseDelayMs: 250,
          maxJitterMs: 50,
        },
      }),
      'idem-f13-dlq',
    );

    const fail1 = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      simulateDeliveryFailure: true,
      failureReason: '503 upstream n8n worker timeout',
    });
    expect(fail1.outboxDispatch.dispatchState).toBe('PENDING');
    expect(fail1.outboxDispatch.attemptCount).toBe(1);
    expect(fail1.outboxDispatch.nextPollAtIso).not.toBeNull();

    const fail2 = await controller.update(req, created.record.id, {
      expectedVersion: 2,
      simulateDeliveryFailure: true,
      failureReason: '503 upstream n8n worker timeout',
    });
    expect(fail2.record.status).toBe('FAILED');
    expect(fail2.outboxDispatch.dispatchState).toBe('DEAD_LETTER');
    expect(fail2.outboxDispatch.attemptCount).toBe(2);
    expect(fail2.outboxDispatch.nextPollAtIso).toBeNull();
    expect(fail2.outboxDispatch.dispatchAllowed).toBe(false);
  });

  it('rejects cyclic workflow graphs with 400 CYCLIC_WORKFLOW_GRAPH and rejects non-HTTPS targets or invalid payloads', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');

    // Cyclic n8n workflow DAG -> 400 CYCLIC_WORKFLOW_GRAPH
    let caughtError: unknown;
    try {
      await controller.create(
        req,
        makeValidBridgePayload({
          workflowEdges: [
            { from: 'ingest', to: 'enrich' },
            { from: 'enrich', to: 'invoice' },
            { from: 'invoice', to: 'ingest' },
          ],
        }),
        'idem-f13-cycle',
      );
    } catch (error) {
      caughtError = error;
    }
    expect(caughtError).toBeInstanceOf(BadRequestException);
    const response = (caughtError as BadRequestException).getResponse() as {
      code: string;
      cycleNodes: string[];
    };
    expect(response.code).toBe('CYCLIC_WORKFLOW_GRAPH');
    expect(response.cycleNodes).toEqual(['enrich', 'ingest', 'invoice']);

    // Non-HTTPS endpoint URL -> 400 VALIDATION_ERROR
    await expect(
      controller.create(
        req,
        makeValidBridgePayload({
          dispatchTarget: {
            endpointUrl: 'http://insecure.example.com/hook',
            maxAttempts: 3,
            baseDelayMs: 500,
            maxJitterMs: 100,
          },
        }),
        'idem-f13-insecure',
      ),
    ).rejects.toThrow(BadRequestException);

    // Invalid body -> 400 VALIDATION_ERROR
    await expect(
      controller.create(req, { workflowName: 'x' }, 'idem-f13-bad-body'),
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
      controller.create(viewerReq, makeValidBridgePayload(), 'idem-viewer'),
    ).rejects.toThrow(ForbiddenException);

    // Per-tenant degraded mode affects ONLY ws-alpha, not ws-beta
    const alphaReq = makeAuthReq('ws-alpha', 'user-op-1');
    const betaReq = makeAuthReq('ws-beta', 'user-op-2');
    await controller.setDegradedMode(alphaReq, { degraded: true });

    const degradedRes = await controller.create(
      alphaReq,
      makeValidBridgePayload(),
      'idem-f13-degraded',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');
    expect(degradedRes.outboxDispatch.dispatchAllowed).toBe(false);
    expect(degradedRes.fallback?.degraded_fallback_used).toBe(true);
    expect(degradedRes.fallback?.code).toBe('OWN16_PROVIDER_UNAVAILABLE');

    // Cross-tenant read from ws-beta -> 404 NotFoundException
    await expect(
      controller.getOne(betaReq, degradedRes.record.id),
    ).rejects.toThrow(NotFoundException);

    // ws-beta is NOT degraded
    const betaRes = await controller.create(
      betaReq,
      makeValidBridgePayload(),
      'idem-f13-beta',
    );
    expect((betaRes.record as R26StateRow).status).toBe('PENDING');
    expect(betaRes.outboxDispatch.dispatchAllowed).toBe(true);
    expect(betaRes.fallback).toBeUndefined();
  });

  it('fails closed when signing secret is missing and enforces per-tenant 429 rate limiting', async () => {
    const missingSecretEnv = new R26ProdEnvService({
      get: () => undefined,
    });
    const failClosedService = new R26F13CloudEventsBridgeService(
      store,
      missingSecretEnv,
    );

    await expect(
      failClosedService.enqueueWorkflowBridge(
        'ws-alpha',
        'user-op-1',
        'idem-no-secret',
        makeValidBridgePayload() as never,
      ),
    ).rejects.toThrow(ServiceUnavailableException);

    // Exhaust 120-token per-tenant bucket synchronously (no setTimeout)
    for (let i = 0; i < 120; i += 1) {
      await service.listOutboxEntries('ws-burst', 10);
    }
    await expect(service.listOutboxEntries('ws-burst', 10)).rejects.toThrow(
      HttpException,
    );
  });
});
