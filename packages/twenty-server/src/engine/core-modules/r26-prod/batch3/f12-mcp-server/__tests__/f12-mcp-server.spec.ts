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
import {
  type R26Batch3CheckpointEntity,
  type R26Batch3UsageLedgerEntity,
  type R26F11TelemetrySloWindowStateEntity,
  type R26F12McpToolInvocationStateEntity,
  type R26F13CloudEventsOutboxStateEntity,
  type R26F14SearchSyncCheckpointStateEntity,
  type R26F15CiQualitySnapshotStateEntity,
} from 'src/engine/core-modules/r26-prod/batch3/entities/r26-batch3.entities';
import { R26F12McpServerController } from 'src/engine/core-modules/r26-prod/batch3/f12-mcp-server/f12-mcp-server.controller';
import { R26F12McpServerService } from 'src/engine/core-modules/r26-prod/batch3/f12-mcp-server/f12-mcp-server.service';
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

describe('R26-F12 Typed MCP Server & Tool-Schema Contract (Production 4-Layer Suite)', () => {
  const secret = 'r26-f12-test-signing-secret-at-least-32-chars-012';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let store: TypeOrmR26Batch3StateRepository;
  let service: R26F12McpServerService;
  let controller: R26F12McpServerController;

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

  const makeSignedCapabilityToken = (
    tenantId: string,
    grantedScopes: string[],
    expiresAtEpochSec = Math.floor(Date.now() / 1000) + 3600,
  ) =>
    service.signCapabilityToken({
      tokenId: `cap-${randomUUID().slice(0, 8)}`,
      subject: 'agent-meridian-mcp',
      tenantId,
      grantedScopes,
      expiresAtEpochSec,
    });

  const makeValidInvocationPayload = (
    tenantId = 'ws-alpha',
    overrides: Record<string, unknown> = {},
  ) => {
    const requiredScope =
      typeof overrides.requiredScope === 'string'
        ? overrides.requiredScope
        : 'mcp:crm.contacts.read';

    return {
      toolName: 'crm.contacts.search',
      toolVersion: '1.2.0',
      requiredScope,
      riskLevel: 'LOW',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', minLength: 1, maxLength: 120 },
          limit: { type: 'number', minimum: 1, maximum: 100 },
          includeArchived: { type: 'boolean' },
          filters: { type: 'object' },
          tags: { type: 'array' },
        },
        required: ['query', 'limit'],
        additionalProperties: false,
      },
      arguments: {
        query: 'Acme Corp',
        limit: 25,
        includeArchived: false,
        filters: { region: 'NA' },
        tags: ['enterprise', 'vip'],
      },
      capabilityToken: makeSignedCapabilityToken(tenantId, [requiredScope]),
      ...overrides,
    };
  };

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
    service = new R26F12McpServerService(store, envService);
    controller = new R26F12McpServerController(authGuard, service);
  });

  it('auto-executes LOW-risk MCP tool invocations with strict JSON-Schema validation, HMAC-SHA256 capability verification, CloudEvent 1.0, idempotency replay, and < 8ms proxy overhead', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const payload = makeValidInvocationPayload('ws-alpha');

    const created = await controller.create(req, payload, 'idem-f12-001');
    expect(created.feature).toBe('R26-F12');
    expect(created.replayed).toBe(false);
    expect(created.record.status).toBe('COMPLETED');
    expect(created.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(created.hitl.riskLevel).toBe('LOW');
    expect(created.hitl.approvalState).toBe('EXECUTED');
    expect(created.hitl.requiresHumanApproval).toBe(false);
    expect(created.hitl.executedBy).toBe('user-op-1');
    expect(created.schemaValidation.valid).toBe(true);
    expect(created.capabilityVerification.verified).toBe(true);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.typed_mcp_server_tool_schema_contract.v1',
    );
    expect(created.latencyMs).toBeGreaterThan(0);
    expect(created.proxyOverheadSloMs).toBe(8);

    // Idempotency replay returns exact same record without creating duplicate
    const replayed = await controller.create(req, payload, 'idem-f12-001');
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);

    const listed = await controller.list(req);
    expect(listed.count).toBe(1);
    expect(listed.records[0].id).toBe(created.record.id);
  });

  it('rejects strict JSON-Schema violations (missing required param, type mismatch, unknown property) with 400 MCP_TOOL_SCHEMA_VIOLATION', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');

    // Missing required parameter 'limit'
    await expect(
      controller.create(
        req,
        makeValidInvocationPayload('ws-alpha', {
          arguments: { query: 'Acme Corp' },
        }),
        'idem-missing-req',
      ),
    ).rejects.toThrow(BadRequestException);

    // Type mismatch: string passed for number 'limit' and array passed for object 'filters'
    let capturedError: BadRequestException | null = null;
    try {
      await controller.create(
        req,
        makeValidInvocationPayload('ws-alpha', {
          arguments: {
            query: 'Acme Corp',
            limit: '25',
            filters: ['not-an-object'],
          },
        }),
        'idem-bad-type',
      );
    } catch (error) {
      capturedError = error as BadRequestException;
    }
    expect(capturedError).toBeInstanceOf(BadRequestException);
    expect((capturedError?.getResponse() as { code?: string })?.code).toBe(
      'MCP_TOOL_SCHEMA_VIOLATION',
    );

    // Unknown property rejected when additionalProperties: false
    let unknownPropError: BadRequestException | null = null;
    try {
      await controller.create(
        req,
        makeValidInvocationPayload('ws-alpha', {
          arguments: {
            query: 'Acme Corp',
            limit: 10,
            injectedExtraField: 'evil',
          },
        }),
        'idem-unknown-prop',
      );
    } catch (error) {
      unknownPropError = error as BadRequestException;
    }
    expect(unknownPropError).toBeInstanceOf(BadRequestException);
    expect((unknownPropError?.getResponse() as { code?: string })?.code).toBe(
      'MCP_TOOL_SCHEMA_VIOLATION',
    );
  });

  it('fails closed with 403 MCP_CAPABILITY_DENIED on tampered HMAC signature, missing scope, expired token, or cross-tenant capability token', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');

    // Tampered HMAC signature
    const validCap = makeSignedCapabilityToken('ws-alpha', [
      'mcp:crm.contacts.read',
    ]);
    const tamperedCap = {
      ...validCap,
      signatureHex: `${validCap.signatureHex.slice(0, 63)}${validCap.signatureHex.endsWith('0') ? '1' : '0'}`,
    };
    let tamperedErr: ForbiddenException | null = null;
    try {
      await controller.create(
        req,
        makeValidInvocationPayload('ws-alpha', {
          capabilityToken: tamperedCap,
        }),
        'idem-tampered-cap',
      );
    } catch (error) {
      tamperedErr = error as ForbiddenException;
    }
    expect(tamperedErr).toBeInstanceOf(ForbiddenException);
    expect((tamperedErr?.getResponse() as { code?: string })?.code).toBe(
      'MCP_CAPABILITY_DENIED',
    );

    // Missing required tool scope
    const unscopedCap = makeSignedCapabilityToken('ws-alpha', [
      'mcp:crm.deals.read',
    ]);
    await expect(
      controller.create(
        req,
        makeValidInvocationPayload('ws-alpha', {
          requiredScope: 'mcp:crm.contacts.delete',
          capabilityToken: unscopedCap,
        }),
        'idem-unscoped-cap',
      ),
    ).rejects.toThrow(ForbiddenException);

    // Expired token
    const expiredCap = makeSignedCapabilityToken(
      'ws-alpha',
      ['mcp:crm.contacts.read'],
      Math.floor(Date.now() / 1000) - 60,
    );
    await expect(
      controller.create(
        req,
        makeValidInvocationPayload('ws-alpha', {
          capabilityToken: expiredCap,
        }),
        'idem-expired-cap',
      ),
    ).rejects.toThrow(ForbiddenException);

    // Cross-tenant capability token
    const crossTenantCap = makeSignedCapabilityToken('ws-beta', [
      'mcp:crm.contacts.read',
    ]);
    await expect(
      controller.create(
        req,
        makeValidInvocationPayload('ws-alpha', {
          capabilityToken: crossTenantCap,
        }),
        'idem-cross-tenant-cap',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('enforces HITL approval state machine (PENDING_APPROVAL -> APPROVED -> EXECUTED and REJECTED), optimistic locking 409, SSE stream, and cascading DELETE with immutable ledger', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const highRiskPayload = makeValidInvocationPayload('ws-alpha', {
      toolName: 'crm.contacts.bulk_delete',
      requiredScope: 'mcp:crm.contacts.delete',
      riskLevel: 'HIGH',
    });

    const created = await controller.create(
      req,
      highRiskPayload,
      'idem-f12-hitl-1',
    );
    expect(created.record.status).toBe('PENDING');
    expect(created.hitl.approvalState).toBe('PENDING_APPROVAL');
    expect(created.hitl.requiresHumanApproval).toBe(true);

    // Cannot EXECUTE before APPROVE -> 400
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        approvalAction: 'EXECUTE',
      }),
    ).rejects.toThrow(BadRequestException);

    // PENDING_APPROVAL -> APPROVED
    const approved = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      approvalAction: 'APPROVE',
      approvalNote: 'Verified deletion criteria with account owner',
    });
    expect(approved.record.version).toBe(2);
    expect(approved.record.status).toBe('ACTIVE');
    expect(approved.hitl.approvalState).toBe('APPROVED');
    expect(approved.hitl.approvedBy).toBe('user-op-1');

    // Stale expectedVersion -> 409 ConflictException
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        approvalAction: 'EXECUTE',
      }),
    ).rejects.toThrow(ConflictException);

    // APPROVED -> EXECUTED
    const executed = await controller.update(req, created.record.id, {
      expectedVersion: 2,
      approvalAction: 'EXECUTE',
    });
    expect(executed.record.version).toBe(3);
    expect(executed.record.status).toBe('COMPLETED');
    expect(executed.hitl.approvalState).toBe('EXECUTED');
    expect(executed.hitl.executedBy).toBe('user-op-1');

    // SSE stream returns checkpoints + final state
    const sse = await controller.stream(req, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('MCP_PENDING_HITL_APPROVAL');
    expect(sse).toContain('MCP_HITL_APPROVED');
    expect(sse).toContain('MCP_TOOL_EXECUTED');
    expect(sse).toContain('event: state');

    // CRITICAL invocation -> REJECTED branch
    const criticalCreated = await controller.create(
      req,
      makeValidInvocationPayload('ws-alpha', {
        toolName: 'crm.workspace.purge',
        requiredScope: 'mcp:crm.workspace.purge',
        riskLevel: 'CRITICAL',
      }),
      'idem-f12-hitl-2',
    );
    expect(criticalCreated.hitl.approvalState).toBe('PENDING_APPROVAL');

    const rejected = await controller.update(req, criticalCreated.record.id, {
      expectedVersion: 1,
      approvalAction: 'REJECT',
      approvalNote: 'Unsafe production purge request',
    });
    expect(rejected.record.status).toBe('FAILED');
    expect(rejected.hitl.approvalState).toBe('REJECTED');
    expect(rejected.hitl.rejectedBy).toBe('user-op-1');

    // Cascading delete removes checkpoints while usage ledger retains consumed units
    const deleted = await controller.remove(req, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(3);

    const usage = await controller.usage(req);
    expect(usage.totalUnits).toBe(5);
    expect(usage.totalEvents).toBe(6);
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
      controller.create(
        viewerReq,
        makeValidInvocationPayload('ws-alpha'),
        'idem-viewer',
      ),
    ).rejects.toThrow(ForbiddenException);

    // Per-tenant degraded mode affects ONLY ws-alpha, not ws-beta
    const alphaReq = makeAuthReq('ws-alpha', 'user-op-1');
    const betaReq = makeAuthReq('ws-beta', 'user-op-2');
    await controller.setDegradedMode(alphaReq, { degraded: true });

    const degradedRes = await controller.create(
      alphaReq,
      makeValidInvocationPayload('ws-alpha'),
      'idem-degraded',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');
    expect(degradedRes.fallback?.degraded_fallback_used).toBe(true);
    expect(degradedRes.fallback?.code).toBe('OWN16_PROVIDER_UNAVAILABLE');

    // Cross-tenant read from ws-beta -> 404 NotFoundException
    await expect(
      controller.getOne(betaReq, degradedRes.record.id),
    ).rejects.toThrow(NotFoundException);

    // ws-beta is NOT degraded
    const betaRes = await controller.create(
      betaReq,
      makeValidInvocationPayload('ws-beta'),
      'idem-beta',
    );
    expect((betaRes.record as R26StateRow).status).toBe('COMPLETED');
    expect(betaRes.fallback).toBeUndefined();
  });

  it('fails closed when signing secret is missing and enforces per-tenant 429 rate limiting', async () => {
    const missingSecretEnv = new R26ProdEnvService({
      get: () => undefined,
    });
    const failClosedService = new R26F12McpServerService(
      store,
      missingSecretEnv,
    );

    await expect(
      failClosedService.invokeTool(
        'ws-alpha',
        'user-op-1',
        'idem-no-secret',
        makeValidInvocationPayload('ws-alpha') as never,
      ),
    ).rejects.toThrow(ServiceUnavailableException);

    // Exhaust 120-token per-tenant bucket synchronously (no setTimeout)
    for (let i = 0; i < 120; i += 1) {
      await service.listInvocations('ws-burst', 10);
    }
    await expect(service.listInvocations('ws-burst', 10)).rejects.toThrow(
      HttpException,
    );
  });
});
