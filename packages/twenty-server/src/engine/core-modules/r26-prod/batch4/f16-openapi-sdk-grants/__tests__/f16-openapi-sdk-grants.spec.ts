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
  type R26Batch4CheckpointEntity,
  type R26Batch4UsageLedgerEntity,
  type R26F16ApiKeyGrantStateEntity,
  type R26F17StoragePartitionCatalogStateEntity,
  type R26F18SecurityAuditLedgerStateEntity,
  type R26F19OnboardingProgressStateEntity,
  type R26F20BillingEntitlementStateEntity,
} from 'src/engine/core-modules/r26-prod/batch4/entities/r26-batch4.entities';
import { R26F16OpenApiSdkGrantsController } from 'src/engine/core-modules/r26-prod/batch4/f16-openapi-sdk-grants/f16-openapi-sdk-grants.controller';
import {
  evaluateContractCompatibility,
  R26F16OpenApiSdkGrantsService,
} from 'src/engine/core-modules/r26-prod/batch4/f16-openapi-sdk-grants/f16-openapi-sdk-grants.service';
import { TypeOrmR26Batch4StateRepository } from 'src/engine/core-modules/r26-prod/batch4/repositories/r26-batch4-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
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
      async (
        criteria: Record<string, unknown>,
        partial: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          const match = Object.entries(criteria).every(
            ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
          );
          if (match) {
            rows[i] = { ...rows[i], ...partial, updatedAt: new Date() } as T;
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const match = Object.entries(criteria).every(
          ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
        );
        if (match) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
  return repo as unknown as Repository<T> & {
    save: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
}

describe('R26-F16 Frozen v1.0 OpenAPI/gRPC & Typed Client SDKs (4-Layer Production)', () => {
  const SECRET = 'f16-openapi-sdk-grants-test-signing-secret-32c!!';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let f16Repo: ReturnType<
    typeof createMockTypeOrmRepo<R26F16ApiKeyGrantStateEntity>
  >;
  let ledgerRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch4UsageLedgerEntity>
  >;
  let ckptRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch4CheckpointEntity>
  >;
  let service: R26F16OpenApiSdkGrantsService;
  let controller: R26F16OpenApiSdkGrantsController;

  const makeReq = (
    workspaceId: string,
    sub: string,
    roles: ('viewer' | 'member' | 'operator' | 'admin')[],
  ): R26AuthRequestLike => ({
    headers: {
      authorization: `Bearer ${signR26Token(
        {
          sub,
          workspaceId,
          roles,
          iss: 'rj-twenty-salesforce',
          aud: 'meridian-r26-api',
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        SECRET,
      )}`,
    },
  });

  beforeEach(() => {
    process.env.R26_SIGNING_SECRET = SECRET;
    process.env.R26_ENCRYPTION_KEY = 'f16-encryption-secret-must-be-32-chars!!';
    envService = new R26ProdEnvService();
    authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(async (userId, workspaceId) => ({
          userId,
          workspaceId,
          active: true,
          roles: (userId.startsWith('op-')
            ? ['operator', 'member', 'viewer']
            : userId.startsWith('viewer-')
              ? ['viewer']
              : ['member', 'viewer']) as R26Role[],
        })),
      },
    );

    f16Repo = createMockTypeOrmRepo<R26F16ApiKeyGrantStateEntity>();
    ledgerRepo = createMockTypeOrmRepo<R26Batch4UsageLedgerEntity>();
    ckptRepo = createMockTypeOrmRepo<R26Batch4CheckpointEntity>();

    const stateRepo = new TypeOrmR26Batch4StateRepository(
      f16Repo,
      createMockTypeOrmRepo<R26F17StoragePartitionCatalogStateEntity>(),
      createMockTypeOrmRepo<R26F18SecurityAuditLedgerStateEntity>(),
      createMockTypeOrmRepo<R26F19OnboardingProgressStateEntity>(),
      createMockTypeOrmRepo<R26F20BillingEntitlementStateEntity>(),
      ledgerRepo,
      ckptRepo,
    );

    service = new R26F16OpenApiSdkGrantsService(stateRepo, envService);
    controller = new R26F16OpenApiSdkGrantsController(authGuard, service);
  });

  it('evaluates SemVer compatibility and rejects breaking removals or major bumps', () => {
    expect(
      evaluateContractCompatibility(
        '1.0.0',
        '1.2.0',
        ['id', 'tenantId'],
        ['id', 'tenantId', 'cursor'],
      ),
    ).toMatchObject({
      compatible: true,
      removedRequiredFields: [],
      addedFields: ['cursor'],
    });

    expect(
      evaluateContractCompatibility('1.0.0', '2.0.0', ['id'], ['id']),
    ).toMatchObject({ compatible: false });

    expect(
      evaluateContractCompatibility(
        '1.0.0',
        '1.1.0',
        ['id', 'tenantId'],
        ['id'],
      ),
    ).toMatchObject({ compatible: false, removedRequiredFields: ['tenantId'] });
  });

  it('mints hashed API key grant, deduplicates replay, rotates secret, streams SSE, and keeps immutable ledger on delete', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const opReq = makeReq('tenant-a', 'op-1', ['operator']);

    const created = await controller.create(
      memberReq,
      {
        clientName: 'Acme TS SDK',
        protocol: 'OPENAPI_3_1',
        sdkLanguage: 'TYPESCRIPT',
        requestedVersion: '1.0.0',
        baselineVersion: '1.0.0',
        requiredFields: ['id', 'tenantId'],
        candidateFields: ['id', 'tenantId', 'etag'],
        scopes: ['crm:read', 'crm:write'],
      },
      'idem-f16-001',
    );

    expect(created.replayed).toBe(false);
    expect(created.issuedApiKey).toMatch(/^r26_sdk_/);
    expect(JSON.stringify(created.record.payloadJson)).not.toContain(
      created.issuedApiKey ?? '',
    );
    expect(created.record.payloadJson.apiKeyHashSha256).toHaveLength(64);
    expect(f16Repo.save).toHaveBeenCalled();

    const replay = await controller.create(
      memberReq,
      {
        clientName: 'Acme TS SDK',
        protocol: 'OPENAPI_3_1',
        sdkLanguage: 'TYPESCRIPT',
        requestedVersion: '1.0.0',
        baselineVersion: '1.0.0',
        requiredFields: ['id', 'tenantId'],
        candidateFields: ['id', 'tenantId', 'etag'],
        scopes: ['crm:read', 'crm:write'],
      },
      'idem-f16-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.issuedApiKey).toBeNull();

    const rotated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      rotateSecret: true,
    });
    expect(rotated.record.version).toBe(2);
    expect(rotated.rotatedApiKey).toMatch(/^r26_sdk_/);
    expect(rotated.record.payloadJson.grantStatus).toBe('ROTATED');

    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 1,
        rateLimitPerMinute: 500,
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('SECRET_ROTATED');

    const usageBefore = await controller.usage(memberReq);
    const deleted = await controller.remove(opReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    const usageAfter = await controller.usage(memberReq);
    expect(usageAfter.totalUnits).toBe(usageBefore.totalUnits);
  });

  it('rejects breaking contract changes, unauthorized/forbidden access, cross-tenant lookups, and handles degraded mode', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const viewerReq = makeReq('tenant-a', 'viewer-1', ['viewer']);
    const opReq = makeReq('tenant-a', 'op-1', ['operator']);
    const otherTenantReq = makeReq('tenant-b', 'member-2', ['member']);

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(viewerReq, {
        clientName: 'Viewer Try',
        requiredFields: ['id'],
        candidateFields: ['id'],
        scopes: ['crm:read'],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.create(memberReq, {
        clientName: 'Breaking SDK',
        baselineVersion: '1.0.0',
        requestedVersion: '2.0.0',
        requiredFields: ['id', 'tenantId'],
        candidateFields: ['id'],
        scopes: ['crm:read'],
      }),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(opReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      {
        clientName: 'Degraded SDK',
        requiredFields: ['id'],
        candidateFields: ['id'],
        scopes: ['crm:read'],
      },
      'idem-f16-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.degradedFallback?.degraded_fallback_used).toBe(true);

    await expect(
      controller.getOne(otherTenantReq, degraded.record.id),
    ).rejects.toThrow(NotFoundException);
  });
});
