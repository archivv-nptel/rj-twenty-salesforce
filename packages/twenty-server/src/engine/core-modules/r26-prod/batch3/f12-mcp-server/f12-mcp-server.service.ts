import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  HttpException,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  canonicalJson,
  computeHmacSha256,
  formatSseStream,
  R26TenantResilienceGuard,
  verifyHmacSha256,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateMcpToolInvocationInput,
  type McpApprovalAction,
  type McpApprovalState,
  type McpCapabilityTokenInput,
  type McpJsonSchemaPropertyInput,
  type McpRiskLevel,
  type McpToolInputSchemaInput,
  type UpdateMcpToolInvocationInput,
} from 'src/engine/core-modules/r26-prod/batch3/f12-mcp-server/f12-mcp-server.schema';
import { TypeOrmR26Batch3StateRepository } from 'src/engine/core-modules/r26-prod/batch3/repositories/r26-batch3-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export interface F12SchemaValidationSummary {
  valid: true;
  validatedKeys: string[];
  additionalPropertiesAllowed: boolean;
}

export interface F12CapabilityVerificationSummary {
  verified: true;
  tokenId: string;
  subject: string;
  requiredScope: string;
  expiresAtEpochSec: number;
}

export interface F12HitlStateSummary {
  riskLevel: McpRiskLevel;
  approvalState: McpApprovalState;
  requiresHumanApproval: boolean;
  approvedBy: string | null;
  executedBy: string | null;
  rejectedBy: string | null;
}

export interface F12OperationResponse {
  feature: 'R26-F12';
  record: R26StateRow;
  replayed: boolean;
  cloudEvent: R26CloudEvent;
  schemaValidation: F12SchemaValidationSummary;
  capabilityVerification: F12CapabilityVerificationSummary;
  hitl: F12HitlStateSummary;
  latencyMs: number;
  proxyOverheadSloMs: number;
  proxyOverheadWithinSlo: boolean;
  fallback?: R26Ses2FallbackEnvelope;
}

const FEATURE_CODE = 'R26-F12' as const;
const EVENT_TYPE = 'com.meridian.r26.typed_mcp_server_tool_schema_contract.v1';
const EVENT_SOURCE =
  '/api/v2/rj_twenty_salesforce/typed-mcp-server-tool-schema-contract';
const PROXY_OVERHEAD_SLO_MS = 8;

@Injectable()
export class R26F12McpServerService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly store: TypeOrmR26Batch3StateRepository,
    @Optional() private readonly envService?: R26ProdEnvService,
  ) {}

  public setTenantDegraded(
    tenantId: string,
    degraded: boolean,
  ): {
    tenantId: string;
    degraded: boolean;
  } {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { tenantId, degraded };
  }

  public signCapabilityToken(
    claims: Omit<McpCapabilityTokenInput, 'signatureHex'>,
  ): McpCapabilityTokenInput {
    const signingSecret = this.resolveSigningSecret();
    const canonicalPayload = this.buildCapabilityTokenPayload(claims);
    const signatureHex = computeHmacSha256(signingSecret, canonicalPayload);
    return {
      ...claims,
      signatureHex,
    };
  }

  public verifyCapabilityToken(
    token: McpCapabilityTokenInput,
    expectedTenantId: string,
    requiredScope: string,
  ): F12CapabilityVerificationSummary {
    const signingSecret = this.resolveSigningSecret();

    if (token.tenantId !== expectedTenantId) {
      throw new ForbiddenException({
        code: 'MCP_CAPABILITY_DENIED',
        message: 'Capability token tenant does not match authenticated tenant',
      });
    }

    const nowEpochSec = Math.floor(Date.now() / 1000);
    if (token.expiresAtEpochSec <= nowEpochSec) {
      throw new ForbiddenException({
        code: 'MCP_CAPABILITY_DENIED',
        message: 'Capability token has expired',
      });
    }

    const canonicalPayload = this.buildCapabilityTokenPayload({
      tokenId: token.tokenId,
      subject: token.subject,
      tenantId: token.tenantId,
      grantedScopes: token.grantedScopes,
      expiresAtEpochSec: token.expiresAtEpochSec,
    });

    if (
      !verifyHmacSha256(signingSecret, canonicalPayload, token.signatureHex)
    ) {
      throw new ForbiddenException({
        code: 'MCP_CAPABILITY_DENIED',
        message: 'Capability token HMAC-SHA256 signature verification failed',
      });
    }

    if (!token.grantedScopes.includes(requiredScope)) {
      throw new ForbiddenException({
        code: 'MCP_CAPABILITY_DENIED',
        message: `Capability token lacks required scope '${requiredScope}'`,
      });
    }

    return {
      verified: true,
      tokenId: token.tokenId,
      subject: token.subject,
      requiredScope,
      expiresAtEpochSec: token.expiresAtEpochSec,
    };
  }

  public validateToolArguments(
    inputSchema: McpToolInputSchemaInput,
    args: Record<string, unknown>,
  ): F12SchemaValidationSummary {
    const violations: string[] = [];
    const argKeys = Object.keys(args);

    for (const requiredKey of inputSchema.required) {
      if (
        !Object.prototype.hasOwnProperty.call(args, requiredKey) ||
        args[requiredKey] === undefined
      ) {
        violations.push(`Missing required parameter '${requiredKey}'`);
      }
    }

    if (inputSchema.additionalProperties === false) {
      for (const key of argKeys) {
        if (
          !Object.prototype.hasOwnProperty.call(inputSchema.properties, key)
        ) {
          violations.push(
            `Unknown parameter '${key}' is not allowed when additionalProperties is false`,
          );
        }
      }
    }

    for (const [key, value] of Object.entries(args)) {
      const propSchema = inputSchema.properties[key];
      if (!propSchema) {
        continue;
      }
      this.validatePropertyValue(key, value, propSchema, violations);
    }

    if (violations.length > 0) {
      throw new BadRequestException({
        code: 'MCP_TOOL_SCHEMA_VIOLATION',
        message: `Tool arguments failed strict JSON-Schema validation: ${violations.join('; ')}`,
        violations,
      });
    }

    return {
      valid: true,
      validatedKeys: argKeys.sort(),
      additionalPropertiesAllowed: inputSchema.additionalProperties,
    };
  }

  public async invokeTool(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateMcpToolInvocationInput,
  ): Promise<F12OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const capabilityVerification = this.verifyCapabilityToken(
      input.capabilityToken,
      tenantId,
      input.requiredScope,
    );
    const schemaValidation = this.validateToolArguments(
      input.inputSchema,
      input.arguments,
    );

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const requiresHumanApproval =
      input.riskLevel === 'HIGH' || input.riskLevel === 'CRITICAL';
    const initialApprovalState: McpApprovalState = requiresHumanApproval
      ? 'PENDING_APPROVAL'
      : 'EXECUTED';

    const status: R26StateStatus = isDegraded
      ? 'DEGRADED'
      : requiresHumanApproval
        ? 'PENDING'
        : 'COMPLETED';

    const stage = isDegraded
      ? 'DEGRADED_MCP_QUEUE_QUEUED'
      : requiresHumanApproval
        ? 'MCP_PENDING_HITL_APPROVAL'
        : 'MCP_TOOL_EXECUTED';

    const hitl: F12HitlStateSummary = {
      riskLevel: input.riskLevel,
      approvalState: initialApprovalState,
      requiresHumanApproval,
      approvedBy: null,
      executedBy: requiresHumanApproval ? null : actorId,
      rejectedBy: null,
    };

    const payloadJson: Record<string, unknown> = {
      toolName: input.toolName,
      toolVersion: input.toolVersion,
      requiredScope: input.requiredScope,
      riskLevel: input.riskLevel,
      inputSchema: input.inputSchema,
      arguments: input.arguments,
      capabilityTokenId: input.capabilityToken.tokenId,
      capabilitySubject: input.capabilityToken.subject,
      capabilityExpiresAtEpochSec: input.capabilityToken.expiresAtEpochSec,
      schemaValidation,
      approvalState: initialApprovalState,
      requiresHumanApproval,
      approvedBy: hitl.approvedBy,
      executedBy: hitl.executedBy,
      rejectedBy: hitl.rejectedBy,
      approvalNote: null,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage,
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
    const { record, replayed } = idempotentResult;

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    const proxyOverheadWithinSlo = latencyMs < PROXY_OVERHEAD_SLO_MS;

    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${record.id}`,
      data: {
        id: record.id,
        status: record.status,
        replayed,
        toolName: input.toolName,
        toolVersion: input.toolVersion,
        riskLevel: input.riskLevel,
        approvalState: initialApprovalState,
        capabilityTokenId: input.capabilityToken.tokenId,
        proxyOverheadWithinSlo,
        auditChecksum: record.auditChecksum,
      },
    });

    return {
      feature: FEATURE_CODE,
      record,
      replayed,
      cloudEvent,
      schemaValidation,
      capabilityVerification,
      hitl,
      latencyMs,
      proxyOverheadSloMs: PROXY_OVERHEAD_SLO_MS,
      proxyOverheadWithinSlo,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F12 MCP server upstream proxy degraded; durable invocation fallback persisted',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async listInvocations(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getInvocationById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.findById(FEATURE_CODE, tenantId, id);
  }

  public async updateInvocation(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateMcpToolInvocationInput,
  ): Promise<F12OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const existing = await this.store.findById(FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} MCP invocation ${id} not found for tenant`,
      });
    }

    const existingPayload = (existing.payloadJson ?? {}) as Record<
      string,
      unknown
    >;
    const currentApprovalState = (existingPayload.approvalState ??
      'PENDING_APPROVAL') as McpApprovalState;
    const riskLevel = (existingPayload.riskLevel ?? 'HIGH') as McpRiskLevel;
    const requiresHumanApproval = Boolean(
      existingPayload.requiresHumanApproval ??
      (riskLevel === 'HIGH' || riskLevel === 'CRITICAL'),
    );

    const transition = this.resolveHitlTransition(
      currentApprovalState,
      input.approvalAction,
      actorId,
      existingPayload,
    );
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const nextStatus: R26StateStatus =
      input.status ?? (isDegraded ? 'DEGRADED' : transition.status);

    const updated = await this.store.updateOptimistic(FEATURE_CODE, {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payloadJson: {
        ...existingPayload,
        approvalState: transition.approvalState,
        approvedBy: transition.approvedBy,
        executedBy: transition.executedBy,
        rejectedBy: transition.rejectedBy,
        ...(input.approvalNote !== undefined
          ? { approvalNote: input.approvalNote }
          : {}),
        degradedFallbackUsed: isDegraded,
      },
      stage: isDegraded ? 'DEGRADED_MCP_UPDATE_QUEUED' : transition.stage,
      unitsConsumed: 1,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    const proxyOverheadWithinSlo = latencyMs < PROXY_OVERHEAD_SLO_MS;

    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${updated.id}`,
      data: {
        id: updated.id,
        version: updated.version,
        status: updated.status,
        toolName: String(existingPayload.toolName ?? 'unknown'),
        riskLevel,
        approvalState: transition.approvalState,
        proxyOverheadWithinSlo,
        auditChecksum: updated.auditChecksum,
      },
    });

    const schemaValidation = (existingPayload.schemaValidation as
      | F12SchemaValidationSummary
      | undefined) ?? {
      valid: true,
      validatedKeys: [],
      additionalPropertiesAllowed: false,
    };

    const capabilityVerification: F12CapabilityVerificationSummary = {
      verified: true,
      tokenId: String(existingPayload.capabilityTokenId ?? 'unknown'),
      subject: String(existingPayload.capabilitySubject ?? actorId),
      requiredScope: String(existingPayload.requiredScope ?? 'unknown'),
      expiresAtEpochSec: Number(
        existingPayload.capabilityExpiresAtEpochSec ?? 0,
      ),
    };

    return {
      feature: FEATURE_CODE,
      record: updated,
      replayed: false,
      cloudEvent,
      schemaValidation,
      capabilityVerification,
      hitl: {
        riskLevel,
        approvalState: transition.approvalState,
        requiresHumanApproval,
        approvedBy: transition.approvedBy,
        executedBy: transition.executedBy,
        rejectedBy: transition.rejectedBy,
      },
      latencyMs,
      proxyOverheadSloMs: PROXY_OVERHEAD_SLO_MS,
      proxyOverheadWithinSlo,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F12 MCP server upstream proxy degraded during HITL update',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async deleteInvocation(
    tenantId: string,
    actorId: string,
    id: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    const record = await this.store.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      return null;
    }
    const checkpoints = await this.store.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream([
      ...checkpoints.map((ckpt) => ({
        id: ckpt.id,
        event: 'checkpoint',
        data: {
          sequenceNo: ckpt.sequenceNo,
          stage: ckpt.stage,
          digestSha256: ckpt.digestSha256,
        },
      })),
      {
        id: `${record.id}:v${record.version}`,
        event: 'state',
        data: {
          id: record.id,
          status: record.status,
          version: record.version,
          approvalState: record.payloadJson.approvalState ?? null,
          auditChecksum: record.auditChecksum,
        },
      },
    ]);
  }

  public async getUsageSummary(
    tenantId: string,
  ): Promise<{ totalUnits: number; totalEvents: number }> {
    return this.store.getUsageSummary(FEATURE_CODE, tenantId);
  }

  private resolveSigningSecret(): string {
    const env = this.envService ?? new R26ProdEnvService();
    try {
      return env.getValidatedConfig().signingSecret;
    } catch (error) {
      throw new ServiceUnavailableException({
        code: 'SIGNING_SECRET_UNAVAILABLE',
        message:
          error instanceof Error
            ? error.message
            : 'R26 signing secret is not configured',
      });
    }
  }

  private buildCapabilityTokenPayload(
    claims: Omit<McpCapabilityTokenInput, 'signatureHex'>,
  ): string {
    return canonicalJson({
      tokenId: claims.tokenId,
      subject: claims.subject,
      tenantId: claims.tenantId,
      grantedScopes: [...claims.grantedScopes].sort(),
      expiresAtEpochSec: claims.expiresAtEpochSec,
    });
  }

  private validatePropertyValue(
    key: string,
    value: unknown,
    propSchema: McpJsonSchemaPropertyInput,
    violations: string[],
  ): void {
    switch (propSchema.type) {
      case 'string': {
        if (typeof value !== 'string') {
          violations.push(
            `Parameter '${key}' expected type 'string', received '${this.describeValueType(value)}'`,
          );
          return;
        }
        if (
          propSchema.minLength !== undefined &&
          value.length < propSchema.minLength
        ) {
          violations.push(
            `Parameter '${key}' length ${value.length} is below minLength ${propSchema.minLength}`,
          );
        }
        if (
          propSchema.maxLength !== undefined &&
          value.length > propSchema.maxLength
        ) {
          violations.push(
            `Parameter '${key}' length ${value.length} exceeds maxLength ${propSchema.maxLength}`,
          );
        }
        break;
      }
      case 'number': {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          violations.push(
            `Parameter '${key}' expected type 'number', received '${this.describeValueType(value)}'`,
          );
          return;
        }
        if (propSchema.minimum !== undefined && value < propSchema.minimum) {
          violations.push(
            `Parameter '${key}' value ${value} is below minimum ${propSchema.minimum}`,
          );
        }
        if (propSchema.maximum !== undefined && value > propSchema.maximum) {
          violations.push(
            `Parameter '${key}' value ${value} exceeds maximum ${propSchema.maximum}`,
          );
        }
        break;
      }
      case 'boolean': {
        if (typeof value !== 'boolean') {
          violations.push(
            `Parameter '${key}' expected type 'boolean', received '${this.describeValueType(value)}'`,
          );
          return;
        }
        break;
      }
      case 'array': {
        if (!Array.isArray(value)) {
          violations.push(
            `Parameter '${key}' expected type 'array', received '${this.describeValueType(value)}'`,
          );
          return;
        }
        break;
      }
      case 'object': {
        if (
          typeof value !== 'object' ||
          value === null ||
          Array.isArray(value)
        ) {
          violations.push(
            `Parameter '${key}' expected type 'object', received '${this.describeValueType(value)}'`,
          );
          return;
        }
        break;
      }
    }

    if (
      propSchema.enum &&
      !propSchema.enum.includes(value as string | number | boolean)
    ) {
      violations.push(
        `Parameter '${key}' must be one of [${propSchema.enum.join(', ')}]`,
      );
    }
  }

  private describeValueType(value: unknown): string {
    if (value === null) {
      return 'null';
    }
    if (Array.isArray(value)) {
      return 'array';
    }
    return typeof value;
  }

  private resolveHitlTransition(
    currentState: McpApprovalState,
    action: McpApprovalAction | undefined,
    actorId: string,
    existingPayload: Record<string, unknown>,
  ): {
    approvalState: McpApprovalState;
    status: R26StateStatus;
    stage: string;
    approvedBy: string | null;
    executedBy: string | null;
    rejectedBy: string | null;
  } {
    const approvedBy =
      typeof existingPayload.approvedBy === 'string'
        ? existingPayload.approvedBy
        : null;
    const executedBy =
      typeof existingPayload.executedBy === 'string'
        ? existingPayload.executedBy
        : null;
    const rejectedBy =
      typeof existingPayload.rejectedBy === 'string'
        ? existingPayload.rejectedBy
        : null;

    if (!action) {
      return {
        approvalState: currentState,
        status:
          currentState === 'EXECUTED'
            ? 'COMPLETED'
            : currentState === 'REJECTED'
              ? 'FAILED'
              : currentState === 'APPROVED'
                ? 'ACTIVE'
                : 'PENDING',
        stage: 'MCP_INVOCATION_UPDATED',
        approvedBy,
        executedBy,
        rejectedBy,
      };
    }

    if (action === 'APPROVE') {
      if (currentState !== 'PENDING_APPROVAL') {
        throw new BadRequestException({
          code: 'MCP_INVALID_APPROVAL_TRANSITION',
          message: `Cannot APPROVE invocation from state '${currentState}'; expected 'PENDING_APPROVAL'`,
        });
      }
      return {
        approvalState: 'APPROVED',
        status: 'ACTIVE',
        stage: 'MCP_HITL_APPROVED',
        approvedBy: actorId,
        executedBy,
        rejectedBy,
      };
    }

    if (action === 'EXECUTE') {
      if (currentState !== 'APPROVED') {
        throw new BadRequestException({
          code: 'MCP_INVALID_APPROVAL_TRANSITION',
          message: `Cannot EXECUTE invocation from state '${currentState}'; expected 'APPROVED'`,
        });
      }
      return {
        approvalState: 'EXECUTED',
        status: 'COMPLETED',
        stage: 'MCP_TOOL_EXECUTED',
        approvedBy,
        executedBy: actorId,
        rejectedBy,
      };
    }

    if (currentState !== 'PENDING_APPROVAL' && currentState !== 'APPROVED') {
      throw new BadRequestException({
        code: 'MCP_INVALID_APPROVAL_TRANSITION',
        message: `Cannot REJECT invocation from terminal state '${currentState}'`,
      });
    }
    return {
      approvalState: 'REJECTED',
      status: 'FAILED',
      stage: 'MCP_HITL_REJECTED',
      approvedBy,
      executedBy,
      rejectedBy: actorId,
    };
  }
}
