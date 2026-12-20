import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  type R26Batch16CheckpointEntity,
  type R26Batch16UsageLedgerEntity,
  type R26F76MobileFieldSalesCompanionStateEntity,
} from 'src/engine/core-modules/r26-prod/batch16/entities/r26-batch16.entities';
import { R26F76MobileFieldSalesCompanionController } from 'src/engine/core-modules/r26-prod/batch16/f76-mobile-field-sales-companion/f76-mobile-field-sales-companion.controller';
import {
  F76_ALIAS_ROUTE,
  F76_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch16/f76-mobile-field-sales-companion/f76-mobile-field-sales-companion.schema';
import {
  R26F76MobileFieldSalesCompanionService,
  resolveFieldLevelLww,
} from 'src/engine/core-modules/r26-prod/batch16/f76-mobile-field-sales-companion/f76-mobile-field-sales-companion.service';
import { TypeOrmR26Batch16StateRepository } from 'src/engine/core-modules/r26-prod/batch16/repositories/r26-batch16-state.repository';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
import { createHmac } from 'node:crypto';
import { type Repository } from 'typeorm';

function createMockRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  let seq = 0;
  return {
    rows,
    create: jest.fn((partial: Partial<T>) => ({ ...partial }) as T),
    save: jest.fn(async (entity: T) => {
      const next = {
        ...entity,
        id:
          entity.id ??
          `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
        version: (entity as { version?: number }).version ?? 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(next);
      return next;
    }),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return (
        rows.find((row) =>
          Object.entries(where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return rows.filter((row) =>
        Object.entries(where).every(
          ([k, v]) => (row as Record<string, unknown>)[k] === v,
        ),
      );
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        partial: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (const row of rows) {
          const matches = Object.entries(criteria).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          );
          if (matches) {
            Object.assign(row, partial, { updatedAt: new Date() });
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const matches = Object.entries(criteria).every(
          ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
        );
        if (matches) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };
}

function buildSignedJwt(
  payload: Record<string, unknown>,
  secret: string,
): string {
  const header = Buffer.from(
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
  ).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

describe('R26-F76 Mobile Offline-First Field-Sales Companion & Voice Log', () => {
  const secret = 'r26-batch16-f76-test-signing-secret-32-chars-minimum!';
  const encSecret = 'r26-batch16-f76-test-encryption-secret-32-chars-min!';

  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let stateRepo: TypeOrmR26Batch16StateRepository;
  let emittedEvents: Array<{ channel: string; event: unknown }>;
  let service: R26F76MobileFieldSalesCompanionService;
  let controller: R26F76MobileFieldSalesCompanionController;

  const makeAuthReq = (
    tenantId: string,
    actorId: string,
    role: 'viewer' | 'member' | 'operator' | 'admin',
  ): R26AuthRequestLike => ({
    headers: {
      authorization: `Bearer ${buildSignedJwt(
        {
          sub: actorId,
          workspaceId: tenantId,
          roles: [role],
          iss: envService.getValidatedConfig().issuer,
          aud: envService.getValidatedConfig().audience,
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        envService.getValidatedConfig().signingSecret,
      )}`,
    },
  });

  beforeEach(() => {
    process.env.R26_SIGNING_SECRET = secret;
    process.env.R26_ENCRYPTION_KEY = encSecret;
    envService = new R26ProdEnvService();
    authGuard = new R26ProdAuthGuard(
      envService,
      { findBySha256Hash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles: userId.startsWith('viewer')
              ? ['viewer']
              : ['operator', 'member', 'viewer'],
          }),
        ),
      },
    );

    const f76Mock =
      createMockRepo<R26F76MobileFieldSalesCompanionStateEntity>();
    const ledgerMock = createMockRepo<R26Batch16UsageLedgerEntity>();
    const ckptMock = createMockRepo<R26Batch16CheckpointEntity>();
    const unusedMock = createMockRepo<{ id?: string }>();

    stateRepo = new TypeOrmR26Batch16StateRepository(
      f76Mock as unknown as Repository<R26F76MobileFieldSalesCompanionStateEntity>,
      unusedMock as unknown as never,
      unusedMock as unknown as never,
      unusedMock as unknown as never,
      unusedMock as unknown as never,
      ledgerMock as unknown as Repository<R26Batch16UsageLedgerEntity>,
      ckptMock as unknown as Repository<R26Batch16CheckpointEntity>,
    );

    emittedEvents = [];
    const cloudEventBus = new R26CloudEventBusService({
      emit: (channel: string, event: unknown) => {
        emittedEvents.push({ channel, event });
        return true;
      },
    } as never);

    service = new R26F76MobileFieldSalesCompanionService(
      stateRepo,
      envService,
      cloudEventBus,
    );
    controller = new R26F76MobileFieldSalesCompanionController(
      authGuard,
      service,
    );
  });

  const validBody = {
    deviceId: 'iphone-16-pro-field-rep-01',
    platform: 'IOS_REACT_NATIVE' as const,
    opportunityId: 'opp-acme-q4-expansion',
    biometricAttested: true,
    localSqliteEncryptionEnabled: true,
    voiceTranscript:
      'Met CFO onsite at Acme; confirmed $240k Q4 expansion and next Tuesday legal review.',
    voiceCaptureLatencyMs: 1240,
    extractedCrmFields: [
      {
        fieldName: 'nextStep',
        localValue: 'Legal review Tuesday 10am',
        localTimestampMs: 1766000005000,
        serverValue: 'Send draft order form',
        serverTimestampMs: 1766000001000,
        clientDeviceClockId: 'ios-device-01',
      },
      {
        fieldName: 'stage',
        localValue: 'PROPOSAL',
        localTimestampMs: 1766000002000,
        serverValue: 'NEGOTIATION',
        serverTimestampMs: 1766000009000,
        clientDeviceClockId: 'ios-device-01',
      },
    ],
    offlineQueueDepth: 3,
  };

  it('registers exact primary and alias routes', () => {
    expect(F76_PRIMARY_ROUTE).toBe(
      'api/v2/rj_twenty_salesforce/mobile-offline-first-field-sales-companion-voice-log',
    );
    expect(F76_ALIAS_ROUTE).toBe('api/v2/r26/f76/mobile-field-sales-companion');
  });

  it('resolves field-level LWW conflicts deterministically', () => {
    const result = resolveFieldLevelLww(validBody.extractedCrmFields);
    expect(result.conflictCount).toBe(2);
    expect(result.resolvedFields[0].winningSource).toBe('LOCAL_MOBILE');
    expect(result.resolvedFields[0].resolvedValue).toBe(
      'Legal review Tuesday 10am',
    );
    expect(result.resolvedFields[1].winningSource).toBe('SERVER_CRM');
    expect(result.resolvedFields[1].resolvedValue).toBe('NEGOTIATION');
  });

  it('creates encrypted mobile voice sync (<3s SLA), strips plaintext transcript, emits CloudEvent, and supports idempotent replay + 409 conflict', async () => {
    const req = makeAuthReq('tenant-alpha', 'rep-1', 'member');
    const created = (await controller.create(
      req,
      validBody,
      'idem-f76-sync-001',
    )) as {
      record: R26F76MobileFieldSalesCompanionStateEntity;
      replayed: boolean;
      syncPlan: {
        meetsThreeSecondVoiceSla: boolean;
        conflictCount: number;
        encryptedVoiceEnvelope: { algorithm: string; ciphertextHex: string };
      };
    };

    expect(created.replayed).toBe(false);
    expect(created.syncPlan.meetsThreeSecondVoiceSla).toBe(true);
    expect(created.syncPlan.conflictCount).toBe(2);
    expect(created.syncPlan.encryptedVoiceEnvelope.algorithm).toBe(
      'aes-256-gcm',
    );
    expect(JSON.stringify(created.record.payloadJson)).not.toContain(
      'Met CFO onsite',
    );
    expect(
      emittedEvents.some((e) => e.channel === 'r26.cloudevent.r26-f76'),
    ).toBe(true);

    const replay = (await controller.create(
      req,
      validBody,
      'idem-f76-sync-001',
    )) as { replayed: boolean; record: { id: string } };
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    await expect(
      controller.create(
        req,
        { ...validBody, offlineQueueDepth: 99 },
        'idem-f76-sync-001',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects unattested biometric or unencrypted SQLite payloads with 400', async () => {
    const req = makeAuthReq('tenant-alpha', 'rep-1', 'member');
    await expect(
      controller.create(
        req,
        { ...validBody, biometricAttested: false },
        'idem-f76-nobiometric',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.create(
        req,
        { ...validBody, localSqliteEncryptionEnabled: false },
        'idem-f76-noencrypt',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('enforces optimistic locking (409), tenant isolation (404), SSE streaming, cascading delete, and immutable usage ledger', async () => {
    const reqA = makeAuthReq('tenant-alpha', 'op-1', 'operator');
    const reqB = makeAuthReq('tenant-beta', 'op-2', 'operator');

    const created = (await controller.create(
      reqA,
      validBody,
      'idem-f76-lifecycle',
    )) as { record: { id: string; version: number } };

    await expect(controller.getOne(reqB, created.record.id)).rejects.toThrow(
      NotFoundException,
    );

    await expect(
      controller.update(reqA, created.record.id, {
        expectedVersion: 99,
        offlineQueueDepth: 0,
      }),
    ).rejects.toThrow(ConflictException);

    const updated = await controller.update(reqA, created.record.id, {
      expectedVersion: 1,
      offlineQueueDepth: 0,
      status: 'COMPLETED',
    });
    expect(updated.record.version).toBe(2);

    const sse = await controller.stream(reqA, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('event: state');

    const usageBefore = await controller.usage(reqA);
    expect(usageBefore.totalUnits).toBeGreaterThanOrEqual(3);

    const deleted = await controller.remove(reqA, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBeGreaterThanOrEqual(2);

    const usageAfter = await controller.usage(reqA);
    expect(usageAfter.totalUnits).toBe(usageBefore.totalUnits);
  });

  it('enforces fail-closed auth (401/403) and tenant-scoped degraded mode', async () => {
    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );

    const viewerReq = makeAuthReq('tenant-alpha', 'viewer-1', 'viewer');
    await expect(
      controller.setDegradedMode(viewerReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);

    const opReq = makeAuthReq('tenant-alpha', 'op-1', 'operator');
    const deg = await controller.setDegradedMode(opReq, { degraded: true });
    expect(deg.degradedMode).toBe(true);

    const fallback = (await controller.create(
      opReq,
      validBody,
      'idem-f76-degraded',
    )) as { degraded_fallback_used: boolean; code: string };
    expect(fallback.degraded_fallback_used).toBe(true);
    expect(fallback.code).toBe('OWN16_PROVIDER_UNAVAILABLE');
  });
});
