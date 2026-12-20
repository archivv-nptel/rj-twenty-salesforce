import { performance } from 'node:perf_hooks';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  computeSha256AuditChecksum,
  formatSseStream,
  R26TenantResilienceGuard,
  verifyHmacSha256,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F73_EVENT_TYPE,
  F73_FEATURE_CODE,
  F73_LATENCY_SLA_MS,
  F73_MAX_AGENT_ROWS_PER_CALL,
  type CreateRevenueMcpCallInput,
  type McpScope,
  type McpToolName,
  type UpdateRevenueMcpCallInput,
} from 'src/engine/core-modules/r26-prod/batch15/f73-revenue-mcp-server/f73-revenue-mcp-server.schema';
import { TypeOrmR26Batch15StateRepository } from 'src/engine/core-modules/r26-prod/batch15/repositories/r26-batch15-state.repository';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export type RevenueMcpToolDefinition = {
  name: McpToolName;
  mode: 'READ' | 'WRITE';
  description: string;
  requiredScopes: McpScope[];
  maxRowsWithoutApproval: number | null;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
  };
};

export type McpJsonRpcToolDefinition = {
  name:
    | 'crm_read_pipeline'
    | 'crm_update_deal_stage'
    | 'crm_log_call_note'
    | 'crm_search_accounts';
  mode: 'READ' | 'WRITE';
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
  };
};

export const MCP_JSONRPC_TOOLS: readonly McpJsonRpcToolDefinition[] = [
  {
    name: 'crm_read_pipeline',
    mode: 'READ',
    description:
      'Read tenant-isolated revenue pipeline summary and stage rollups.',
    inputSchema: {
      type: 'object',
      properties: {
        stage: { type: 'string' },
        ownerId: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: [],
    },
  },
  {
    name: 'crm_update_deal_stage',
    mode: 'WRITE',
    description:
      'Update CRM deal stage for up to 10 rows per agent tool call under R22 scope enforcement.',
    inputSchema: {
      type: 'object',
      properties: {
        dealIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
        stage: { type: 'string' },
        affectedRows: { type: 'integer', minimum: 0 },
      },
      required: ['stage'],
    },
  },
  {
    name: 'crm_log_call_note',
    mode: 'WRITE',
    description:
      'Log structured call notes on CRM opportunities (max 10 rows per agent tool call).',
    inputSchema: {
      type: 'object',
      properties: {
        recordIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
        note: { type: 'string', minLength: 1 },
        affectedRows: { type: 'integer', minimum: 0 },
      },
      required: ['note'],
    },
  },
  {
    name: 'crm_search_accounts',
    mode: 'READ',
    description: 'Search CRM accounts within the authenticated tenant scope.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        territoryPath: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: [],
    },
  },
];

const MCP_JSONRPC_TOOL_MAP = new Map<string, McpJsonRpcToolDefinition>(
  MCP_JSONRPC_TOOLS.map((tool) => [tool.name, tool]),
);

const WRITE_CAPABLE_ROLES = new Set<string>(['member', 'operator', 'admin']);

export type McpJsonRpcRequestBody = {
  jsonrpc: '2.0';
  id: string | number | null;
  method: string;
  params?: Record<string, unknown>;
};

export type McpJsonRpcResponse =
  | {
      jsonrpc: '2.0';
      id: string | number | null;
      result: Record<string, unknown>;
    }
  | {
      jsonrpc: '2.0';
      id: string | number | null;
      error: {
        code: number;
        message: string;
      };
    };

export const REVENUE_MCP_TOOL_CATALOG: readonly RevenueMcpToolDefinition[] = [
  {
    name: 'crm.deal.search',
    mode: 'READ',
    description:
      'Search CRM deals with tenant-isolated ReBAC filtering for P3 Kestrel agents.',
    requiredScopes: ['crm:read'],
    maxRowsWithoutApproval: null,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        stage: { type: 'string' },
        limit: { type: 'integer', maximum: 100 },
      },
      required: [],
    },
  },
  {
    name: 'crm.account.read',
    mode: 'READ',
    description:
      'Read canonical account profile and renewal posture for R08/R11 agents.',
    requiredScopes: ['crm:read'],
    maxRowsWithoutApproval: null,
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string' },
      },
      required: ['accountId'],
    },
  },
  {
    name: 'crm.deal.update_stage',
    mode: 'WRITE',
    description:
      'Update CRM deal stage for up to 10 rows without human approval token.',
    requiredScopes: ['crm:write', 'crm:deal:write'],
    maxRowsWithoutApproval: F73_MAX_AGENT_ROWS_PER_CALL,
    inputSchema: {
      type: 'object',
      properties: {
        targetRows: { type: 'array', minItems: 1 },
        stage: { type: 'string' },
      },
      required: ['targetRows'],
    },
  },
  {
    name: 'crm.contact.upsert',
    mode: 'WRITE',
    description:
      'Upsert CRM contact records under R22 scope enforcement and 10-row cap.',
    requiredScopes: ['crm:write'],
    maxRowsWithoutApproval: F73_MAX_AGENT_ROWS_PER_CALL,
    inputSchema: {
      type: 'object',
      properties: {
        targetRows: { type: 'array', minItems: 1 },
      },
      required: ['targetRows'],
    },
  },
  {
    name: 'crm.record.bulk_delete',
    mode: 'WRITE',
    description:
      'Soft-delete CRM records; >10 rows requires a signed R22 human approval token.',
    requiredScopes: ['crm:write'],
    maxRowsWithoutApproval: F73_MAX_AGENT_ROWS_PER_CALL,
    inputSchema: {
      type: 'object',
      properties: {
        targetRows: { type: 'array', minItems: 1 },
        r22WriteApprovalId: { type: 'string' },
        r22WriteApprovalSignature: { type: 'string' },
      },
      required: ['targetRows'],
    },
  },
];

const WRITE_TOOLS = new Set<McpToolName>([
  'crm.deal.update_stage',
  'crm.contact.upsert',
  'crm.record.bulk_delete',
]);

export function isMcpWriteTool(toolName: McpToolName): boolean {
  return WRITE_TOOLS.has(toolName);
}

export function signR22ApprovalToken(
  signingSecret: string,
  tenantId: string,
  r22WriteApprovalId: string,
  rowCount: number,
): string {
  return computeHmacSha256(
    signingSecret,
    `${F73_FEATURE_CODE}:APPROVAL:${tenantId}:${r22WriteApprovalId}:${rowCount}`,
  );
}

export function verifyR22ApprovalToken(
  signingSecret: string,
  tenantId: string,
  r22WriteApprovalId: string,
  signature: string,
  rowCount: number,
): boolean {
  return verifyHmacSha256(
    signingSecret,
    `${F73_FEATURE_CODE}:APPROVAL:${tenantId}:${r22WriteApprovalId}:${rowCount}`,
    signature,
  );
}

export type McpAuditAttestation = {
  auditDigestSha256: string;
  hmacSignatureSha256: string;
  callerAgent: string;
  toolName: McpToolName;
  rowCount: number;
  approvalUsed: boolean;
  r22WriteApprovalId: string | null;
};

export function computeMcpAuditAttestation(
  signingSecret: string,
  params: {
    tenantId: string;
    actorId: string;
    callerAgent: string;
    method: string;
    toolName: McpToolName;
    rowCount: number;
    approvalUsed: boolean;
    r22WriteApprovalId: string | null;
  },
): McpAuditAttestation {
  const auditDigestSha256 = computeSha256AuditChecksum({
    feature: F73_FEATURE_CODE,
    ...params,
  });
  const hmacSignatureSha256 = computeHmacSha256(
    signingSecret,
    `${F73_FEATURE_CODE}:${params.tenantId}:${auditDigestSha256}`,
  );
  return {
    auditDigestSha256,
    hmacSignatureSha256,
    callerAgent: params.callerAgent,
    toolName: params.toolName,
    rowCount: params.rowCount,
    approvalUsed: params.approvalUsed,
    r22WriteApprovalId: params.r22WriteApprovalId,
  };
}

function assertR22Scope(
  toolName: McpToolName,
  scopes: readonly McpScope[],
): void {
  const scopeSet = new Set<McpScope>(scopes);
  if (isMcpWriteTool(toolName)) {
    const allowed =
      scopeSet.has('crm:write') ||
      (toolName === 'crm.deal.update_stage' &&
        scopeSet.has('crm:deal:write')) ||
      scopeSet.has('crm:admin');
    if (!allowed) {
      throw new ForbiddenException({
        code: 'R22_SCOPE_DENIED',
        message: `Tool '${toolName}' requires 'crm:write' or 'crm:deal:write' scope`,
        toolName,
        providedScopes: scopes,
      });
    }
    return;
  }

  const readAllowed =
    scopeSet.has('crm:read') ||
    scopeSet.has('crm:write') ||
    scopeSet.has('crm:deal:write') ||
    scopeSet.has('crm:admin');
  if (!readAllowed) {
    throw new ForbiddenException({
      code: 'R22_SCOPE_DENIED',
      message: `Tool '${toolName}' requires 'crm:read' scope`,
      toolName,
      providedScopes: scopes,
    });
  }
}

@Injectable()
export class R26F73RevenueMcpServerService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch15StateRepository)
    private readonly store: TypeOrmR26Batch15StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
    @Optional()
    private readonly cloudEventBus?: R26CloudEventBusService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F73_FEATURE_CODE,
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public recordFailure(tenantId: string): void {
    this.resilience.recordFailure(tenantId);
  }

  public listTools() {
    return {
      feature: F73_FEATURE_CODE,
      jsonrpc: '2.0' as const,
      result: {
        tools: REVENUE_MCP_TOOL_CATALOG,
        maxRowsPerAgentCall: F73_MAX_AGENT_ROWS_PER_CALL,
        latencySlaMs: F73_LATENCY_SLA_MS,
      },
    };
  }

  public async handleJsonRpc(
    tenantId: string,
    actorId: string,
    rpcBody: McpJsonRpcRequestBody,
    actorRoles?: readonly string[],
  ): Promise<McpJsonRpcResponse> {
    this.resilience.assertRateLimit(tenantId);
    const { id, method, params } = rpcBody;

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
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
      };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: MCP_JSONRPC_TOOLS,
        },
      };
    }

    if (method === 'tools/call') {
      const toolName = typeof params?.name === 'string' ? params.name : '';
      const tool = MCP_JSONRPC_TOOL_MAP.get(toolName);
      if (!tool) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32602,
            message: `Invalid params: unknown tool '${toolName}'`,
          },
        };
      }

      if (
        tool.mode === 'WRITE' &&
        actorRoles &&
        actorRoles.length > 0 &&
        !actorRoles.some((role) => WRITE_CAPABLE_ROLES.has(role))
      ) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32003,
            message: `R22_SCOPE_DENIED: tool '${tool.name}' requires member, operator, or admin role`,
          },
        };
      }

      const rawArgs =
        params?.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, unknown>)
          : {};
      const affectedRows =
        typeof rawArgs.affectedRows === 'number' &&
        Number.isFinite(rawArgs.affectedRows)
          ? rawArgs.affectedRows
          : Array.isArray(rawArgs.dealIds)
            ? rawArgs.dealIds.length
            : Array.isArray(rawArgs.recordIds)
              ? rawArgs.recordIds.length
              : Array.isArray(rawArgs.targetRows)
                ? rawArgs.targetRows.length
                : tool.mode === 'WRITE'
                  ? 1
                  : 0;

      if (tool.mode === 'WRITE' && affectedRows > F73_MAX_AGENT_ROWS_PER_CALL) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32001,
            message:
              'MCP_MUTATION_CAP_EXCEEDED: max 10 rows per agent tool call',
          },
        };
      }

      const signingSecret = this.envService.getValidatedConfig().signingSecret;
      const auditDigestSha256 = computeSha256AuditChecksum({
        feature: F73_FEATURE_CODE,
        tenantId,
        actorId,
        method,
        toolName: tool.name,
        affectedRows,
        arguments: rawArgs,
      });
      const auditSignatureSha256 = computeHmacSha256(
        signingSecret,
        `${F73_FEATURE_CODE}:${tenantId}:${auditDigestSha256}`,
      );

      const idempotencyKey =
        typeof params?.idempotencyKey === 'string' &&
        params.idempotencyKey.trim().length >= 4
          ? params.idempotencyKey.trim()
          : undefined;

      if (idempotencyKey) {
        await this.store.createIdempotent(F73_FEATURE_CODE, {
          tenantId,
          idempotencyKey,
          actorId,
          status: 'COMPLETED',
          payloadJson: {
            jsonrpc: '2.0',
            rpcId: id,
            method,
            toolName: tool.name,
            affectedRows,
            arguments: rawArgs,
            auditDigestSha256,
            auditSignatureSha256,
          },
          stage:
            tool.mode === 'WRITE'
              ? `RPC_WRITE_${affectedRows}_ROWS`
              : 'RPC_READ_EXECUTED',
          unitsConsumed: Math.max(1, affectedRows),
        });
      }

      const cloudEvent = buildCloudEvent({
        eventType: F73_EVENT_TYPE,
        source: '/api/v2/r26/f73/revenue-mcp-server/rpc',
        subject: tool.name,
        data: {
          tenantId,
          actorId,
          method,
          toolName: tool.name,
          affectedRows,
          auditDigestSha256,
          auditSignatureSha256,
        },
      });
      this.cloudEventBus?.publish(F73_FEATURE_CODE, cloudEvent);

      const toolPayload = {
        tool: tool.name,
        mode: tool.mode,
        tenantId,
        actorId,
        affectedRows,
        status: 'OK',
        auditDigestSha256,
      };

      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(toolPayload),
            },
          ],
          isError: false,
          auditSignatureSha256,
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: 'Method not found',
      },
    };
  }

  public async executeMcpCall(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateRevenueMcpCallInput,
  ): Promise<{
    feature: typeof F73_FEATURE_CODE;
    jsonrpc: '2.0';
    id: string | number;
    replayed: boolean;
    record: R26StateRow;
    result: Record<string, unknown>;
    audit: McpAuditAttestation;
    cloudEvent: ReturnType<typeof buildCloudEvent>;
    measuredLatencyMs: number;
    slaWithin120ms: boolean;
    fallback?: R26Ses2FallbackEnvelope;
  }> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const isWrite =
      input.method === 'tools/call' && isMcpWriteTool(input.toolName);
    const rowCount = input.targetRows.length;
    let approvalUsed = false;

    if (input.method === 'tools/call') {
      assertR22Scope(input.toolName, input.scopes);

      if (isWrite && rowCount > F73_MAX_AGENT_ROWS_PER_CALL) {
        if (
          !input.r22WriteApprovalId ||
          !input.r22WriteApprovalSignature ||
          !verifyR22ApprovalToken(
            signingSecret,
            tenantId,
            input.r22WriteApprovalId,
            input.r22WriteApprovalSignature,
            rowCount,
          )
        ) {
          throw new BadRequestException({
            code: 'MCP_AGENT_ROW_CAP_EXCEEDED',
            message: `Agent mutation of ${rowCount} rows exceeds maxRowsPerCall (${F73_MAX_AGENT_ROWS_PER_CALL}) without a valid signed R22 human approval token`,
            maxRowsPerCall: F73_MAX_AGENT_ROWS_PER_CALL,
            requestedRows: rowCount,
            toolName: input.toolName,
          });
        }
        approvalUsed = true;
      }
    }

    const audit = computeMcpAuditAttestation(signingSecret, {
      tenantId,
      actorId,
      callerAgent: input.callerAgent,
      method: input.method,
      toolName: input.toolName,
      rowCount,
      approvalUsed,
      r22WriteApprovalId: approvalUsed
        ? (input.r22WriteApprovalId ?? null)
        : null,
    });

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'COMPLETED';

    const rpcResult: Record<string, unknown> =
      input.method === 'tools/list'
        ? {
            tools: REVENUE_MCP_TOOL_CATALOG,
            maxRowsPerAgentCall: F73_MAX_AGENT_ROWS_PER_CALL,
          }
        : {
            toolName: input.toolName,
            mode: isWrite ? 'WRITE' : 'READ',
            appliedRows: isWrite ? rowCount : 0,
            maxRowsPerCall: F73_MAX_AGENT_ROWS_PER_CALL,
            approvalUsed,
            r22WriteApprovalId: approvalUsed
              ? (input.r22WriteApprovalId ?? null)
              : null,
            affectedRecordIds: input.targetRows.map((r) => r.recordId),
            degradedFallbackUsed: isDegraded,
          };

    const payloadJson: Record<string, unknown> = {
      ...input,
      result: rpcResult,
      audit,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(F73_FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_MCP_LOCAL'
          : input.method === 'tools/list'
            ? 'TOOLS_LISTED'
            : isWrite
              ? `WRITE_${rowCount}_ROWS`
              : 'READ_EXECUTED',
        unitsConsumed: Math.max(1, rowCount),
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const { record, replayed } = idempotentResult;
    const measuredLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const slaWithin120ms = measuredLatencyMs <= F73_LATENCY_SLA_MS;

    const cloudEvent = buildCloudEvent({
      eventType: F73_EVENT_TYPE,
      source: '/api/v2/r26/f73/revenue-mcp-server',
      subject: record.id,
      data: {
        tenantId,
        callerAgent: input.callerAgent,
        method: input.method,
        toolName: input.toolName,
        rowCount,
        approvalUsed,
        auditDigestSha256: audit.auditDigestSha256,
        hmacSignatureSha256: audit.hmacSignatureSha256,
        replayed,
      },
    });
    this.cloudEventBus?.publish(F73_FEATURE_CODE, cloudEvent);

    if (isDegraded) {
      return {
        feature: F73_FEATURE_CODE,
        jsonrpc: '2.0',
        id: input.rpcId,
        replayed,
        record,
        result: rpcResult,
        audit,
        cloudEvent,
        measuredLatencyMs,
        slaWithin120ms,
        fallback: buildSes2FallbackEnvelope(
          'Revenue MCP upstream pool degraded; executed deterministic local guard path',
          startMs,
        ),
      };
    }

    return {
      feature: F73_FEATURE_CODE,
      jsonrpc: '2.0',
      id: input.rpcId,
      replayed,
      record,
      result: rpcResult,
      audit,
      cloudEvent,
      measuredLatencyMs,
      slaWithin120ms,
    };
  }

  public async listCalls(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.store.listByTenant(F73_FEATURE_CODE, tenantId);
    return {
      feature: F73_FEATURE_CODE,
      tenantId,
      count: items.length,
      items,
    };
  }

  public async getCall(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F73_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Revenue MCP call '${id}' not found`);
    }
    return { feature: F73_FEATURE_CODE, record };
  }

  public async streamCall(tenantId: string, id: string): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F73_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Revenue MCP call '${id}' not found`);
    }
    const checkpoints = await this.store.listCheckpoints(
      F73_FEATURE_CODE,
      tenantId,
      id,
    );
    const frames = checkpoints.map((cp) => ({
      id: cp.id,
      event: cp.stage,
      data: {
        feature: F73_FEATURE_CODE,
        stateId: id,
        digestSha256: cp.digestSha256,
        createdAt: cp.createdAt.toISOString(),
      },
    }));
    return formatSseStream(frames);
  }

  public async updateCall(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateRevenueMcpCallInput,
  ) {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.store.findById(F73_FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException(`Revenue MCP call '${id}' not found`);
    }

    const prevPayload = existing.payloadJson as Record<string, unknown>;
    const updatedPayload: Record<string, unknown> = {
      ...prevPayload,
      notes: input.notes ?? prevPayload.notes,
      approvalRevoked: input.revokeApproval
        ? true
        : Boolean(prevPayload.approvalRevoked),
      degradedFallbackUsed: this.resilience.isTenantDegraded(tenantId),
    };

    let updated: R26StateRow;
    try {
      updated = await this.store.updateOptimistic(F73_FEATURE_CODE, {
        tenantId,
        id,
        expectedVersion: input.expectedVersion,
        status: input.status ?? existing.status,
        payloadJson: updatedPayload,
        stage: input.revokeApproval ? 'APPROVAL_REVOKED' : 'UPDATED',
        actorId,
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const measuredLatencyMs = Number((performance.now() - startMs).toFixed(3));
    return {
      feature: F73_FEATURE_CODE,
      record: updated,
      measuredLatencyMs,
      slaWithin120ms: measuredLatencyMs <= F73_LATENCY_SLA_MS,
    };
  }

  public async deleteCall(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.store.deleteCascading(
      F73_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
    return {
      feature: F73_FEATURE_CODE,
      ...result,
    };
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.store.getUsageSummary(
      F73_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F73_FEATURE_CODE,
      tenantId,
      ...summary,
    };
  }
}
