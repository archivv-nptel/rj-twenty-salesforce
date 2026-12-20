import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import { verifyHmacSha256 } from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type R26Batch15CheckpointEntity,
  type R26Batch15UsageLedgerEntity,
  type R26F71SfdcHubspotMigratorStateEntity,
  type R26F72R22RebacRowFieldSecurityStateEntity,
  type R26F73RevenueMcpServerStateEntity,
  type R26F74GraphqlSqlReadReplicaStateEntity,
  type R26F75SovereignResidencyShardsStateEntity,
} from 'src/engine/core-modules/r26-prod/batch15/entities/r26-batch15.entities';
import { R26F73RevenueMcpServerController } from 'src/engine/core-modules/r26-prod/batch15/f73-revenue-mcp-server/f73-revenue-mcp-server.controller';
import {
  F73_ALIAS_ROUTE,
  F73_EVENT_TYPE,
  F73_FEATURE_CODE,
  F73_MAX_AGENT_ROWS_PER_CALL,
  F73_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch15/f73-revenue-mcp-server/f73-revenue-mcp-server.schema';
import {
  R26F73RevenueMcpServerService,
  signR22ApprovalToken,
} from 'src/engine/core-modules/r26-prod/batch15/f73-revenue-mcp-server/f73-revenue-mcp-server.service';
import { TypeOrmR26Batch15StateRepository } from 'src/engine/core-modules/r26-prod/batch15/repositories/r26-batch15-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { type R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  let seq = 1;
  return {
    rows,
    create: jest.fn((data: Partial<T>) => ({
      id: `id-${seq++}`,
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entity: T) => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = entity;
      } else {
        rows.push(entity);
      }
      return entity;
    }),
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      return (
        rows.find((row) =>
          Object.entries(opts.where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      if (!opts?.where) {
        return [...rows];
      }
      return rows.filter((row) =>
        Object.entries(opts.where ?? {}).every(
          ([k, v]) => (row as Record<string, unknown>)[k] === v,
        ),
      );
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        const target = rows.find((row) =>
          Object.entries(criteria).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        );
        if (!target) {
          return { affected: 0 };
        }
        Object.assign(target, patch);
        return { affected: 1 };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i] as Record<string, unknown>;
        if (Object.entries(criteria).every(([k, v]) => row[k] === v)) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
}

function makeRows(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    recordId: `deal-${idx + 1}`,
    fields: { stage: 'QUALIFIED' },
  }));
}

describe('R26-F73 Production Revenue MCP Server for P3 Kestrel Agents', () => {
  const signingSecret = 'r26-test-signing-secret-f73-32bytes!!';

  function buildHarness(cloudEventBus?: R26CloudEventBusService) {
    process.env.R26_SIGNING_SECRET = signingSecret;
    process.env.R26_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const f71Repo = createMockRepo<R26F71SfdcHubspotMigratorStateEntity>();
    const f72Repo = createMockRepo<R26F72R22RebacRowFieldSecurityStateEntity>();
    const f73Repo = createMockRepo<R26F73RevenueMcpServerStateEntity>();
    const f74Repo = createMockRepo<R26F74GraphqlSqlReadReplicaStateEntity>();
    const f75Repo = createMockRepo<R26F75SovereignResidencyShardsStateEntity>();
    const ledgerRepo = createMockRepo<R26Batch15UsageLedgerEntity>();
    const cpRepo = createMockRepo<R26Batch15CheckpointEntity>();

    const stateRepo = new TypeOrmR26Batch15StateRepository(
      f71Repo as unknown as Repository<R26F71SfdcHubspotMigratorStateEntity>,
      f72Repo as unknown as Repository<R26F72R22RebacRowFieldSecurityStateEntity>,
      f73Repo as unknown as Repository<R26F73RevenueMcpServerStateEntity>,
      f74Repo as unknown as Repository<R26F74GraphqlSqlReadReplicaStateEntity>,
      f75Repo as unknown as Repository<R26F75SovereignResidencyShardsStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch15UsageLedgerEntity>,
      cpRepo as unknown as Repository<R26Batch15CheckpointEntity>,
    );

    const envService = new R26ProdEnvService();
    const resolveRoles = (userId: string): R26Role[] =>
      userId.includes('viewer')
        ? ['viewer']
        : userId.includes('operator')
          ? ['operator']
          : ['member'];

    const authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles: resolveRoles(userId),
          }),
        ),
      },
    );

    const service = new R26F73RevenueMcpServerService(
      stateRepo,
      envService,
      cloudEventBus,
    );
    const controller = new R26F73RevenueMcpServerController(authGuard, service);

    const makeReq = (
      userId: string,
      workspaceId: string,
    ): R26AuthRequestLike => ({
      headers: {
        authorization: `Bearer ${signR26Token(
          {
            sub: userId,
            workspaceId,
            roles: resolveRoles(userId),
            iss: 'rj-twenty-salesforce',
            aud: 'meridian-r26-api',
            exp: Math.floor(Date.now() / 1000) + 3600,
          },
          signingSecret,
        )}`,
      },
    });

    return { controller, service, f73Repo, cpRepo, ledgerRepo, makeReq };
  }

  it('registers primary and alias routes with exact contract parity', () => {
    const controllerPaths = Reflect.getMetadata(
      'path',
      R26F73RevenueMcpServerController,
    ) as string[];
    expect(controllerPaths).toEqual([F73_PRIMARY_ROUTE, F73_ALIAS_ROUTE]);
  });

  it('executes typed MCP tools/list and tools/call within 120ms SLA with HMAC audit attestation, idempotency, 409 conflicts, SSE, and immutable usage ledger', async () => {
    const { controller, f73Repo, cpRepo, ledgerRepo, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    const toolsResp = await controller.listTools(memberReq);
    expect(toolsResp.jsonrpc).toBe('2.0');
    expect(toolsResp.result.maxRowsPerAgentCall).toBe(
      F73_MAX_AGENT_ROWS_PER_CALL,
    );
    expect(toolsResp.result.tools.length).toBeGreaterThanOrEqual(5);

    const validWritePayload = {
      jsonrpc: '2.0' as const,
      rpcId: 'rpc-101',
      method: 'tools/call' as const,
      callerAgent: 'P3_KESTREL' as const,
      scopes: ['crm:deal:write'] as const,
      toolName: 'crm.deal.update_stage' as const,
      targetRows: makeRows(10),
    };

    const created = await controller.create(
      memberReq,
      validWritePayload,
      'idem-f73-001',
    );
    expect(created.replayed).toBe(false);
    expect(created.jsonrpc).toBe('2.0');
    expect(created.result.appliedRows).toBe(10);
    expect(created.result.approvalUsed).toBe(false);
    expect(created.slaWithin120ms).toBe(true);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(F73_EVENT_TYPE);
    expect(created.audit.auditDigestSha256).toHaveLength(64);
    expect(
      verifyHmacSha256(
        signingSecret,
        `${F73_FEATURE_CODE}:ws-alpha:${created.audit.auditDigestSha256}`,
        created.audit.hmacSignatureSha256,
      ),
    ).toBe(true);
    expect(f73Repo.save).toHaveBeenCalled();

    // Idempotent replay
    const replay = await controller.create(
      memberReq,
      validWritePayload,
      'idem-f73-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    // 409 idempotency payload conflict
    await expect(
      controller.create(
        memberReq,
        { ...validWritePayload, targetRows: makeRows(3) },
        'idem-f73-001',
      ),
    ).rejects.toThrow(ConflictException);

    // Tenant isolation
    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    // Update via optimistic locking
    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      notes: 'Verified by R08',
    });
    expect(updated.record.version).toBe(2);

    // 409 optimistic lock version conflict
    await expect(
      controller.update(memberReq, created.record.id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    // SSE stream contains created and updated checkpoints
    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: WRITE_10_ROWS');
    expect(sse).toContain('event: UPDATED');

    // Cascading delete removes checkpoints but preserves immutable usage ledger
    const deleted = await controller.remove(operatorReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);
    expect(cpRepo.rows).toHaveLength(0);

    const usage = await controller.usage(memberReq);
    expect(usage.totalUnits).toBe(11);
    expect(ledgerRepo.rows).toHaveLength(3);
  });

  it('enforces hard 10-row agent cap, signed R22 approval override, and R22 write-scope denial (403)', async () => {
    const { controller, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');

    // Missing write scope -> 403 ForbiddenException
    await expect(
      controller.create(
        memberReq,
        {
          jsonrpc: '2.0',
          rpcId: 'rpc-scope-deny',
          method: 'tools/call',
          callerAgent: 'P3_KESTREL',
          scopes: ['crm:read'],
          toolName: 'crm.deal.update_stage',
          targetRows: makeRows(2),
        },
        'idem-f73-scope-deny',
      ),
    ).rejects.toThrow(ForbiddenException);

    // >10 rows without approval token -> 400 BadRequestException (MCP_AGENT_ROW_CAP_EXCEEDED)
    let capError: unknown;
    try {
      await controller.create(
        memberReq,
        {
          jsonrpc: '2.0',
          rpcId: 'rpc-cap-11',
          method: 'tools/call',
          callerAgent: 'R11_PIPELINE_COPILOT',
          scopes: ['crm:write'],
          toolName: 'crm.record.bulk_delete',
          targetRows: makeRows(11),
        },
        'idem-f73-cap-11',
      );
    } catch (error) {
      capError = error;
    }
    expect(capError).toBeInstanceOf(BadRequestException);
    const capResp = (capError as BadRequestException).getResponse() as Record<
      string,
      unknown
    >;
    expect(capResp.code).toBe('MCP_AGENT_ROW_CAP_EXCEEDED');
    expect(capResp.maxRowsPerCall).toBe(10);

    // >10 rows with invalid approval signature -> 400 BadRequestException
    await expect(
      controller.create(
        memberReq,
        {
          jsonrpc: '2.0',
          rpcId: 'rpc-cap-bad-sig',
          method: 'tools/call',
          callerAgent: 'R08_DEAL_DESK',
          scopes: ['crm:write'],
          toolName: 'crm.contact.upsert',
          targetRows: makeRows(12),
          r22WriteApprovalId: 'appr-001',
          r22WriteApprovalSignature: 'a'.repeat(64),
        },
        'idem-f73-cap-bad-sig',
      ),
    ).rejects.toThrow(BadRequestException);

    // >10 rows with valid signed R22 approval token -> succeeds
    const approvalId = 'appr-valid-015';
    const approvalSig = signR22ApprovalToken(
      signingSecret,
      'ws-alpha',
      approvalId,
      15,
    );
    const approved = await controller.create(
      memberReq,
      {
        jsonrpc: '2.0',
        rpcId: 'rpc-cap-ok',
        method: 'tools/call',
        callerAgent: 'R08_DEAL_DESK',
        scopes: ['crm:write'],
        toolName: 'crm.contact.upsert',
        targetRows: makeRows(15),
        r22WriteApprovalId: approvalId,
        r22WriteApprovalSignature: approvalSig,
      },
      'idem-f73-cap-ok',
    );
    expect(approved.result.appliedRows).toBe(15);
    expect(approved.result.approvalUsed).toBe(true);
    expect(approved.audit.r22WriteApprovalId).toBe(approvalId);
  });

  it('enforces fail-closed auth guard (401/403), isolates degraded mode per tenant, and trips circuit breaker on non-4xx failures', async () => {
    const { controller, f73Repo, makeReq } = buildHarness();
    const viewerReq = makeReq('viewer-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const memberReq = makeReq('member-1', 'ws-alpha');
    const betaMemberReq = makeReq('member-2', 'ws-beta');

    const readPayload = {
      jsonrpc: '2.0' as const,
      rpcId: 'rpc-read',
      method: 'tools/call' as const,
      callerAgent: 'P3_KESTREL' as const,
      scopes: ['crm:read'] as const,
      toolName: 'crm.deal.search' as const,
      targetRows: [],
    };

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.create(viewerReq, readPayload, 'idem-f73-viewer'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.setDegradedMode(memberReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);

    // Tenant-scoped degraded mode only affects ws-alpha
    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      readPayload,
      'idem-f73-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.fallback?.degraded_fallback_used).toBe(true);

    const betaHealthy = await controller.create(
      betaMemberReq,
      readPayload,
      'idem-f73-beta-ok',
    );
    expect(betaHealthy.record.status).toBe('COMPLETED');

    await controller.setDegradedMode(operatorReq, { degraded: false });

    // Circuit breaker opens after 5 consecutive non-4xx failures
    const originalSave = f73Repo.save.getMockImplementation();
    f73Repo.save.mockRejectedValue(new Error('DB_CONNECTION_LOST'));
    for (let i = 0; i < 5; i += 1) {
      await expect(
        controller.create(memberReq, readPayload, `idem-f73-cb-${i}`),
      ).rejects.toThrow('DB_CONNECTION_LOST');
    }
    if (originalSave) {
      f73Repo.save.mockImplementation(originalSave);
    }
    const circuitOpenResult = await controller.create(
      memberReq,
      readPayload,
      'idem-f73-cb-open',
    );
    expect(circuitOpenResult.record.status).toBe('DEGRADED');
    expect(circuitOpenResult.fallback?.degraded_fallback_used).toBe(true);
  });

  it('handles JSON-RPC 2.0 initialize, tools/list, tools/call (<=10 rows with HMAC attestation, >10 rows -32001), unknown method -32601, and POST rpc controller wiring', async () => {
    const publishMock = jest.fn();
    const mockBus = {
      publish: publishMock,
    } as unknown as R26CloudEventBusService;
    const { controller, f73Repo, makeReq } = buildHarness(mockBus);
    const memberReq = makeReq('member-1', 'ws-alpha');
    const viewerReq = makeReq('viewer-1', 'ws-alpha');

    // initialize
    const initResp = await controller.handleRpc(memberReq, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
    });
    expect(initResp).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2024-11-05',
        serverInfo: {
          name: 'twenty-revenue-mcp-server',
          version: '1.0.0',
        },
        capabilities: {
          tools: {
            listChanged: false,
          },
        },
      },
    });

    // tools/list
    const listResp = await controller.handleRpc(memberReq, {
      jsonrpc: '2.0',
      id: 'list-1',
      method: 'tools/list',
    });
    expect('result' in listResp).toBe(true);
    if ('result' in listResp) {
      const tools = listResp.result.tools as Array<{ name: string }>;
      expect(tools.map((t) => t.name)).toEqual([
        'crm_read_pipeline',
        'crm_update_deal_stage',
        'crm_log_call_note',
        'crm_search_accounts',
      ]);
    }

    // tools/call <= 10 rows succeeds with HMAC attestation, audit persistence, and CloudEvent publish
    const okCallResp = await controller.handleRpc(memberReq, {
      jsonrpc: '2.0',
      id: 'call-ok-1',
      method: 'tools/call',
      params: {
        name: 'crm_update_deal_stage',
        idempotencyKey: 'idem-rpc-ok-1',
        arguments: {
          stage: 'CLOSED_WON',
          affectedRows: 5,
        },
      },
    });
    expect('result' in okCallResp).toBe(true);
    if ('result' in okCallResp) {
      expect(okCallResp.result.isError).toBe(false);
      expect(okCallResp.result.auditSignatureSha256).toMatch(/^[a-f0-9]{64}$/);
      const content = okCallResp.result.content as Array<{
        type: string;
        text: string;
      }>;
      const parsedPayload = JSON.parse(content[0].text) as Record<
        string,
        unknown
      >;
      expect(parsedPayload.tool).toBe('crm_update_deal_stage');
      expect(parsedPayload.affectedRows).toBe(5);
    }
    expect(f73Repo.save).toHaveBeenCalled();
    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(publishMock).toHaveBeenCalledWith(
      F73_FEATURE_CODE,
      expect.objectContaining({ type: F73_EVENT_TYPE }),
    );

    // tools/call > 10 rows rejected with -32001
    const capResp = await controller.handleRpc(memberReq, {
      jsonrpc: '2.0',
      id: 'call-cap-1',
      method: 'tools/call',
      params: {
        name: 'crm_update_deal_stage',
        arguments: {
          stage: 'LOST',
          affectedRows: 11,
        },
      },
    });
    expect(capResp).toEqual({
      jsonrpc: '2.0',
      id: 'call-cap-1',
      error: {
        code: -32001,
        message: 'MCP_MUTATION_CAP_EXCEEDED: max 10 rows per agent tool call',
      },
    });

    // Viewer calling write tool denied with R22 scope error
    const viewerWriteResp = await controller.handleRpc(viewerReq, {
      jsonrpc: '2.0',
      id: 'call-viewer-deny',
      method: 'tools/call',
      params: {
        name: 'crm_log_call_note',
        arguments: { note: 'Unauthorized write' },
      },
    });
    expect('error' in viewerWriteResp).toBe(true);
    if ('error' in viewerWriteResp) {
      expect(viewerWriteResp.error.code).toBe(-32003);
    }

    // Unknown method -> -32601
    const unknownResp = await controller.handleRpc(memberReq, {
      jsonrpc: '2.0',
      id: null,
      method: 'unknown/method',
    });
    expect(unknownResp).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32601,
        message: 'Method not found',
      },
    });

    // Invalid JSON-RPC body rejected by Zod validation
    await expect(
      controller.handleRpc(memberReq, {
        jsonrpc: '1.0',
        id: 1,
        method: 'initialize',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
