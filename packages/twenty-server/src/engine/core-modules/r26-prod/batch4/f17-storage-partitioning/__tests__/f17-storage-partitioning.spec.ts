import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  type R26Batch4CheckpointEntity,
  type R26Batch4UsageLedgerEntity,
  type R26F16ApiKeyGrantStateEntity,
  type R26F17StoragePartitionCatalogStateEntity,
  type R26F18SecurityAuditLedgerStateEntity,
  type R26F19OnboardingProgressStateEntity,
  type R26F20BillingEntitlementStateEntity,
} from 'src/engine/core-modules/r26-prod/batch4/entities/r26-batch4.entities';
import { R26F17StoragePartitioningController } from 'src/engine/core-modules/r26-prod/batch4/f17-storage-partitioning/f17-storage-partitioning.controller';
import {
  F17_INDEXED_READ_P95_SLA_MS,
  R26F17StoragePartitioningService,
} from 'src/engine/core-modules/r26-prod/batch4/f17-storage-partitioning/f17-storage-partitioning.service';
import { TypeOrmR26Batch4StateRepository } from 'src/engine/core-modules/r26-prod/batch4/repositories/r26-batch4-state.repository';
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

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

describe('R26-F17 Postgres/Object-Store Partitioning & Backup (Production 4-Layer Suite)', () => {
  const secret = 'r26-f17-test-signing-secret-at-least-32-chars-017';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let store: TypeOrmR26Batch4StateRepository;
  let service: R26F17StoragePartitioningService;
  let controller: R26F17StoragePartitioningController;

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

  const makeValidBackupPayload = (overrides: Record<string, unknown> = {}) => ({
    schemaName: 'core',
    tableName: 'crm_activity_events',
    hashModulus: 16,
    rangePartitionKey: '2026-12',
    objectStoreBucket: 'meridian-prod-pg-backups',
    walLsn: '0/4A12F80',
    encryptionMode: 'AES-256-GCM',
    snapshotAgeDays: 2,
    actualRpoMinutes: 5,
    objects: [
      {
        objectKey: 'base/segment-001.tar.zst',
        sizeBytes: 1048576,
        sha256Hex: sha256Hex('segment-001-payload'),
        compression: 'zstd',
      },
      {
        objectKey: 'wal/00000001000000000000004A.zst',
        sizeBytes: 16384,
        sha256Hex: sha256Hex('wal-00000001000000000000004A'),
        compression: 'zstd',
      },
    ],
    retentionPolicy: {
      hotDays: 7,
      warmDays: 30,
      coldDays: 90,
      archiveRetentionDays: 365,
      targetRpoMinutes: 15,
      targetRtoSeconds: 300,
    },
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

    const f16Repo = createMockTypeOrmRepo<R26F16ApiKeyGrantStateEntity>();
    const f17Repo =
      createMockTypeOrmRepo<R26F17StoragePartitionCatalogStateEntity>();
    const f18Repo =
      createMockTypeOrmRepo<R26F18SecurityAuditLedgerStateEntity>();
    const f19Repo =
      createMockTypeOrmRepo<R26F19OnboardingProgressStateEntity>();
    const f20Repo =
      createMockTypeOrmRepo<R26F20BillingEntitlementStateEntity>();
    const ledgerRepo = createMockTypeOrmRepo<R26Batch4UsageLedgerEntity>();
    const ckptRepo = createMockTypeOrmRepo<R26Batch4CheckpointEntity>();

    store = new TypeOrmR26Batch4StateRepository(
      f16Repo as unknown as Repository<R26F16ApiKeyGrantStateEntity>,
      f17Repo as unknown as Repository<R26F17StoragePartitionCatalogStateEntity>,
      f18Repo as unknown as Repository<R26F18SecurityAuditLedgerStateEntity>,
      f19Repo as unknown as Repository<R26F19OnboardingProgressStateEntity>,
      f20Repo as unknown as Repository<R26F20BillingEntitlementStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch4UsageLedgerEntity>,
      ckptRepo as unknown as Repository<R26Batch4CheckpointEntity>,
    );
    service = new R26F17StoragePartitioningService(store);
    controller = new R26F17StoragePartitioningController(authGuard, service);
  });

  it('computes deterministic SHA-256 tenant-hash partition buckets, YYYY-MM range bounds (including year rollover), and PostgreSQL DDL descriptors', () => {
    const first = service.computePartitionBucket('ws-alpha', 16);
    const second = service.computePartitionBucket('ws-alpha', 16);

    expect(first).toEqual(second);
    expect(first.bucket).toBeGreaterThanOrEqual(0);
    expect(first.bucket).toBeLessThan(16);
    expect(first.tenantHashSha256).toMatch(/^[a-f0-9]{64}$/);

    const descriptor = service.buildPartitionDescriptor({
      tenantId: 'ws-alpha',
      schemaName: 'core',
      tableName: 'crm_activity_events',
      hashModulus: 16,
      rangePartitionKey: '2026-12',
      objectStoreBucket: 'meridian-prod-pg-backups',
    });

    expect(descriptor.bucket).toBe(first.bucket);
    expect(descriptor.rangeStartIso).toBe('2026-12-01T00:00:00Z');
    expect(descriptor.rangeEndIso).toBe('2027-01-01T00:00:00Z');
    expect(descriptor.hashPartitionDdl).toContain(
      `FOR VALUES WITH (MODULUS 16, REMAINDER ${first.bucket})`,
    );
    expect(descriptor.rangeSubpartitionDdl).toContain(
      "FOR VALUES FROM ('2026-12-01T00:00:00Z') TO ('2027-01-01T00:00:00Z')",
    );
    expect(descriptor.objectStorePrefix).toBe(
      `s3://meridian-prod-pg-backups/ws-alpha/p${String(first.bucket).padStart(3, '0')}/2026-12/`,
    );
  });

  it('creates partition backup catalog with SHA-256 manifest verification, CloudEvent 1.0, idempotency replay, and < 90ms P95 indexed read SLA', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const basePayload = makeValidBackupPayload();

    const expectedPartition = service.buildPartitionDescriptor({
      tenantId: 'ws-alpha',
      schemaName: 'core',
      tableName: 'crm_activity_events',
      hashModulus: 16,
      rangePartitionKey: '2026-12',
      objectStoreBucket: 'meridian-prod-pg-backups',
    });
    const precomputed = service.buildAndVerifyBackupManifest({
      tenantId: 'ws-alpha',
      partition: expectedPartition,
      walLsn: basePayload.walLsn,
      encryptionMode: 'AES-256-GCM',
      objects: basePayload.objects.map((o) => ({
        ...o,
        compression: 'zstd' as const,
      })),
    });

    const created = await controller.create(
      req,
      makeValidBackupPayload({
        objects: [...basePayload.objects].reverse(),
        expectedManifestChecksum: precomputed.manifestChecksumSha256,
      }),
      'idem-f17-001',
    );

    expect(created.feature).toBe('R26-F17');
    expect(created.replayed).toBe(false);
    expect(created.record.status).toBe('ACTIVE');
    expect(created.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(created.backupManifest.verified).toBe(true);
    expect(created.backupManifest.expectedChecksumProvided).toBe(true);
    expect(created.backupManifest.manifestChecksumSha256).toBe(
      precomputed.manifestChecksumSha256,
    );
    expect(created.backupManifest.totalSizeBytes).toBe(1048576 + 16384);
    expect(created.retention.tier).toBe('HOT');
    expect(created.retention.rpoCompliant).toBe(true);
    expect(created.retention.rtoCompliant).toBe(true);
    expect(created.retention.restorePointReady).toBe(true);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.postgres_object_store_partitioning_backup.v1',
    );
    expect(created.latencyMs).toBeGreaterThan(0);
    expect(created.indexedReadP95SlaMs).toBe(F17_INDEXED_READ_P95_SLA_MS);
    expect(created.indexedReadWithinSla).toBe(true);

    // Idempotency replay returns exact same record without creating duplicate
    const replayed = await controller.create(
      req,
      makeValidBackupPayload({
        objects: [...basePayload.objects].reverse(),
        expectedManifestChecksum: precomputed.manifestChecksumSha256,
      }),
      'idem-f17-001',
    );
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);

    const listed = await controller.list(req);
    expect(listed.count).toBe(1);
    expect(listed.records[0].id).toBe(created.record.id);
    expect(listed.indexedReadP95SlaMs).toBe(90);
    expect(listed.indexedReadWithinSla).toBe(true);

    const fetched = await controller.getOne(req, created.record.id);
    expect(fetched.record.id).toBe(created.record.id);
    expect(fetched.indexedReadWithinSla).toBe(true);
  });

  it('rejects tampered backup manifest checksums with 400 BACKUP_INTEGRITY_MISMATCH on create and update', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const tamperedChecksum = 'f'.repeat(64);

    let createError: BadRequestException | null = null;
    try {
      await controller.create(
        req,
        makeValidBackupPayload({
          expectedManifestChecksum: tamperedChecksum,
        }),
        'idem-f17-tampered',
      );
    } catch (error) {
      createError = error as BadRequestException;
    }
    expect(createError).toBeInstanceOf(BadRequestException);
    expect((createError?.getResponse() as { code?: string })?.code).toBe(
      'BACKUP_INTEGRITY_MISMATCH',
    );

    const created = await controller.create(
      req,
      makeValidBackupPayload(),
      'idem-f17-valid-then-tampered-patch',
    );

    let updateError: BadRequestException | null = null;
    try {
      await controller.update(req, created.record.id, {
        expectedVersion: 1,
        expectedManifestChecksum: tamperedChecksum,
      });
    } catch (error) {
      updateError = error as BadRequestException;
    }
    expect(updateError).toBeInstanceOf(BadRequestException);
    expect((updateError?.getResponse() as { code?: string })?.code).toBe(
      'BACKUP_INTEGRITY_MISMATCH',
    );
  });

  it('evaluates HOT | WARM | COLD | ARCHIVED retention tiering, RPO/RTO readiness, optimistic locking 409, SSE stream, and cascading DELETE with immutable ledger', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');

    // HOT tier (2 days) -> ACTIVE
    const created = await controller.create(
      req,
      makeValidBackupPayload({ snapshotAgeDays: 2, actualRpoMinutes: 5 }),
      'idem-f17-tiering',
    );
    expect(created.retention.tier).toBe('HOT');
    expect(created.retention.restorePointReady).toBe(true);
    expect(created.record.status).toBe('ACTIVE');

    // Update to WARM tier (18 days)
    const warm = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      snapshotAgeDays: 18,
      actualRpoMinutes: 10,
      note: 'Promoted to WARM object-store tier',
    });
    expect(warm.record.version).toBe(2);
    expect(warm.retention.tier).toBe('WARM');
    expect(warm.retention.rpoCompliant).toBe(true);
    expect(warm.retention.rtoCompliant).toBe(true);
    expect(warm.retention.restorePointReady).toBe(true);

    // Stale expectedVersion -> 409 ConflictException
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        snapshotAgeDays: 45,
      }),
    ).rejects.toThrow(ConflictException);

    // Update to COLD tier (60 days) -> default RTO 600s exceeds targetRtoSeconds 300s
    const cold = await controller.update(req, created.record.id, {
      expectedVersion: 2,
      snapshotAgeDays: 60,
      actualRpoMinutes: 20,
    });
    expect(cold.record.version).toBe(3);
    expect(cold.retention.tier).toBe('COLD');
    expect(cold.retention.rpoCompliant).toBe(false);
    expect(cold.retention.rtoCompliant).toBe(false);
    expect(cold.retention.restorePointReady).toBe(false);

    // Update to ARCHIVED tier (120 days) -> COMPLETED
    const archived = await controller.update(req, created.record.id, {
      expectedVersion: 3,
      snapshotAgeDays: 120,
      actualRpoMinutes: 5,
    });
    expect(archived.record.version).toBe(4);
    expect(archived.retention.tier).toBe('ARCHIVED');
    expect(archived.retention.expired).toBe(false);
    expect(archived.record.status).toBe('COMPLETED');

    // Update past archiveRetentionDays (400 days) -> FAILED & expired
    const expired = await controller.update(req, created.record.id, {
      expectedVersion: 4,
      snapshotAgeDays: 400,
    });
    expect(expired.record.version).toBe(5);
    expect(expired.retention.tier).toBe('ARCHIVED');
    expect(expired.retention.expired).toBe(true);
    expect(expired.retention.restorePointReady).toBe(false);
    expect(expired.record.status).toBe('FAILED');

    // SSE stream returns all 5 checkpoints + final state frame
    const sse = await controller.stream(req, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('PARTITION_BACKUP_VERIFIED');
    expect(sse).toContain('RETENTION_TIER_WARM');
    expect(sse).toContain('RETENTION_TIER_COLD');
    expect(sse).toContain('RETENTION_TIER_ARCHIVED');
    expect(sse).toContain('BACKUP_RETENTION_EXPIRED');
    expect(sse).toContain('event: state');

    // Cascading delete removes checkpoints while usage ledger retains consumed units
    const deleted = await controller.remove(req, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(5);

    const usage = await controller.usage(req);
    expect(usage.totalUnits).toBe(5);
    expect(usage.totalEvents).toBe(6);
  });

  it('enforces fail-closed auth (401), RBAC (403), validation (400), cross-tenant isolation (404), per-tenant [SES-2] degraded fallback, and 429 rate limiting', async () => {
    // Unauthenticated spoofed headers -> 401
    await expect(
      controller.list({
        headers: { 'x-tenant-id': 'ws-alpha', 'x-actor-id': 'attacker' },
      }),
    ).rejects.toThrow(UnauthorizedException);

    // Viewer cannot create (403)
    const viewerReq = makeAuthReq('ws-alpha', 'user-viewer-1', ['viewer']);
    await expect(
      controller.create(viewerReq, makeValidBackupPayload(), 'idem-viewer'),
    ).rejects.toThrow(ForbiddenException);

    // Invalid payload (bad YYYY-MM rangePartitionKey & empty objects) -> 400 VALIDATION_ERROR
    const alphaReq = makeAuthReq('ws-alpha', 'user-op-1');
    let validationErr: BadRequestException | null = null;
    try {
      await controller.create(
        alphaReq,
        makeValidBackupPayload({
          rangePartitionKey: '2026-13',
          objects: [],
        }),
        'idem-invalid-zod',
      );
    } catch (error) {
      validationErr = error as BadRequestException;
    }
    expect(validationErr).toBeInstanceOf(BadRequestException);
    expect((validationErr?.getResponse() as { code?: string })?.code).toBe(
      'VALIDATION_ERROR',
    );

    // Per-tenant degraded mode affects ONLY ws-alpha, not ws-beta
    const betaReq = makeAuthReq('ws-beta', 'user-op-2');
    await controller.setDegradedMode(alphaReq, { degraded: true });

    const degradedRes = await controller.create(
      alphaReq,
      makeValidBackupPayload(),
      'idem-f17-degraded',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');
    expect(degradedRes.fallback?.degraded_fallback_used).toBe(true);
    expect(degradedRes.fallback?.code).toBe('OWN16_PROVIDER_UNAVAILABLE');

    // Cross-tenant read & stream from ws-beta -> 404 NotFoundException
    await expect(
      controller.getOne(betaReq, degradedRes.record.id),
    ).rejects.toThrow(NotFoundException);
    await expect(
      controller.stream(betaReq, degradedRes.record.id),
    ).rejects.toThrow(NotFoundException);

    // ws-beta is NOT degraded
    const betaRes = await controller.create(
      betaReq,
      makeValidBackupPayload(),
      'idem-f17-beta',
    );
    expect((betaRes.record as R26StateRow).status).toBe('ACTIVE');
    expect(betaRes.fallback).toBeUndefined();

    // Exhaust 120-token per-tenant bucket synchronously (no setTimeout)
    for (let i = 0; i < 120; i += 1) {
      await service.listPartitionBackups('ws-burst', 10);
    }
    await expect(service.listPartitionBackups('ws-burst', 10)).rejects.toThrow(
      HttpException,
    );
  });
});
