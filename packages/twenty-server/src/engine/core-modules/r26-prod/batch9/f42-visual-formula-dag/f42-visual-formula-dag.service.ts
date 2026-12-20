import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  HttpException,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  computeSha256AuditChecksum,
  formatSseStream,
  validateDagAcyclic,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import { TypeOrmR26Batch9StateRepository } from 'src/engine/core-modules/r26-prod/batch9/repositories/r26-batch9-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

import {
  CreateFormulaDagSchema,
  F42DegradedModeSchema,
  F42_EVAL_SLA_MS,
  F42_EVENT_TYPE,
  F42_FEATURE_CODE,
  F42_PRIMARY_ROUTE,
  UpdateFormulaDagSchema,
  type CreateFormulaDagInput,
  type FormulaDagField,
  type FormulaDagValidationResult,
  type UpdateFormulaDagInput,
} from './f42-visual-formula-dag.schema';

const DANGEROUS_EXPRESSION_TOKENS: readonly RegExp[] = [
  /\beval\b/i,
  /\bFunction\b/,
  /\bprocess\b/,
  /\brequire\b/,
  /__proto__/,
  /\bconstructor\b/,
  /\bprototype\b/,
  /\bglobalThis\b/,
  /\bwindow\b/,
  /\bdocument\b/,
  /\bchild_process\b/,
  /\bimport\s*\(/,
];

export interface F42CompiledFormulaDagPayload {
  objectApiName: string;
  fields: FormulaDagField[];
  sampleBindings: Record<string, number>;
  topologicalOrder: string[];
  edgeCount: number;
  cycleCount: 0;
  compiledGraphDigest: string;
  attestationSignature: string;
  measuredEvalMs: number;
  slaEvalMs: number;
  slaBreached: boolean;
}

export interface F42StandardResponse {
  featureCode: typeof F42_FEATURE_CODE;
  record: R26StateRow;
  replayed: boolean;
  checkpointId: string | null;
  cloudEvent: R26CloudEvent<Record<string, unknown>>;
}

export interface F42DegradedResponse {
  featureCode: typeof F42_FEATURE_CODE;
  degraded: true;
  fallback: R26Ses2FallbackEnvelope;
  cachedOrder: string[];
}

export type F42CreateResponse = F42StandardResponse | F42DegradedResponse;

/**
 * Pure safe expression check rejecting dangerous JavaScript/Node tokens.
 */
export function assertSafeFormulaExpression(
  fieldName: string,
  expression: string,
): void {
  for (const pattern of DANGEROUS_EXPRESSION_TOKENS) {
    if (pattern.test(expression)) {
      throw new BadRequestException({
        code: 'UNSAFE_FORMULA_EXPRESSION',
        message: `Field "${fieldName}" contains a disallowed expression token`,
        fieldName,
      });
    }
  }
}

/**
 * Kahn's algorithm DAG cycle validation rejecting self-cycles, duplicate field names,
 * and circular dependencies, returning a deterministic topological evaluation order.
 */
export function validateFormulaDependencyDag(
  fields: readonly FormulaDagField[],
): FormulaDagValidationResult {
  const seenFields = new Set<string>();
  const nodes: string[] = [];
  const edges: { from: string; to: string }[] = [];

  for (const field of fields) {
    if (seenFields.has(field.fieldName)) {
      throw new BadRequestException({
        code: 'DUPLICATE_FORMULA_FIELD',
        message: `Duplicate formula field "${field.fieldName}" in DAG definition`,
        fieldName: field.fieldName,
      });
    }
    seenFields.add(field.fieldName);
    nodes.push(field.fieldName);
    assertSafeFormulaExpression(field.fieldName, field.expression);
  }

  for (const field of fields) {
    for (const dep of field.dependencies) {
      if (dep === field.fieldName) {
        throw new BadRequestException({
          code: 'FORMULA_DAG_CYCLE_DETECTED',
          message: `Self-cycle detected on formula field "${field.fieldName}"`,
          cycleNodes: [field.fieldName],
        });
      }
      edges.push({ from: dep, to: field.fieldName });
    }
  }

  const dagResult = validateDagAcyclic(nodes, edges);
  if (!dagResult.valid) {
    throw new BadRequestException({
      code: 'FORMULA_DAG_CYCLE_DETECTED',
      message: `Circular dependency detected in formula DAG: ${dagResult.cycleNodes.join(', ')}`,
      cycleNodes: dagResult.cycleNodes,
    });
  }

  return {
    topologicalOrder: dagResult.topologicalOrder,
    edgeCount: edges.length,
    cycleCount: 0,
  };
}

@Injectable()
export class R26F42VisualFormulaDagService {
  private readonly resilience: R26TenantResilienceGuard;

  constructor(
    @Inject(TypeOrmR26Batch9StateRepository)
    private readonly repo: TypeOrmR26Batch9StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
  ) {
    this.resilience = new R26TenantResilienceGuard(5, 30_000, 120, 20);
  }

  private compilePayload(params: {
    tenantId: string;
    objectApiName: string;
    fields: FormulaDagField[];
    sampleBindings: Record<string, number>;
    measuredEvalMs: number;
    slaEvalMs: number;
  }): F42CompiledFormulaDagPayload {
    const dag = validateFormulaDependencyDag(params.fields);
    const compiledGraphDigest = computeSha256AuditChecksum({
      featureCode: F42_FEATURE_CODE,
      tenantId: params.tenantId,
      objectApiName: params.objectApiName,
      fields: params.fields,
      topologicalOrder: dag.topologicalOrder,
    });
    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const attestationSignature = computeHmacSha256(
      signingSecret,
      `${F42_FEATURE_CODE}|${params.tenantId}|${params.objectApiName}|${compiledGraphDigest}`,
    );

    return {
      objectApiName: params.objectApiName,
      fields: params.fields,
      sampleBindings: params.sampleBindings,
      topologicalOrder: dag.topologicalOrder,
      edgeCount: dag.edgeCount,
      cycleCount: 0,
      compiledGraphDigest,
      attestationSignature,
      measuredEvalMs: params.measuredEvalMs,
      slaEvalMs: params.slaEvalMs,
      slaBreached: params.measuredEvalMs >= params.slaEvalMs,
    };
  }

  public setDegradedMode(
    tenantId: string,
    rawBody: unknown,
  ): {
    featureCode: typeof F42_FEATURE_CODE;
    tenantId: string;
    degraded: boolean;
  } {
    const parsed = F42DegradedModeSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DEGRADED_MODE_PAYLOAD',
        message: 'Invalid degraded-mode request payload',
        issues: parsed.error.issues,
      });
    }
    this.resilience.setTenantDegraded(tenantId, parsed.data.degraded);
    return {
      featureCode: F42_FEATURE_CODE,
      tenantId,
      degraded: parsed.data.degraded,
    };
  }

  public async create(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    rawBody: unknown,
  ): Promise<F42CreateResponse> {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const trimmedKey = idempotencyKey.trim();
    if (trimmedKey.length < 4) {
      throw new BadRequestException({
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: 'Idempotency-Key header must be at least 4 characters',
      });
    }

    const parsed = CreateFormulaDagSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_FORMULA_DAG_PAYLOAD',
        message: 'Invalid formula DAG creation payload',
        issues: parsed.error.issues,
      });
    }

    const input: CreateFormulaDagInput = parsed.data;
    const compiled = this.compilePayload({
      tenantId,
      objectApiName: input.objectApiName,
      fields: input.fields,
      sampleBindings: input.sampleBindings,
      measuredEvalMs: input.measuredEvalMs,
      slaEvalMs: input.slaEvalMs,
    });

    if (this.resilience.isTenantDegraded(tenantId)) {
      return {
        featureCode: F42_FEATURE_CODE,
        degraded: true,
        fallback: buildSes2FallbackEnvelope(
          'Tenant degraded mode active for R26-F42 formula DAG compilation',
          startMs,
        ),
        cachedOrder: compiled.topologicalOrder,
      };
    }

    const status: R26StateStatus = compiled.slaBreached ? 'DEGRADED' : 'ACTIVE';
    let result: Awaited<ReturnType<typeof this.repo.createIdempotent>>;
    try {
      result = await this.repo.createIdempotent(F42_FEATURE_CODE, {
        tenantId,
        idempotencyKey: trimmedKey,
        actorId,
        status,
        payloadJson: compiled as unknown as Record<string, unknown>,
        stage: 'DAG_COMPILED',
        unitsConsumed: input.fields.length,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const cloudEvent = buildCloudEvent({
      eventType: F42_EVENT_TYPE,
      source: `/${F42_PRIMARY_ROUTE}`,
      subject: result.record.id,
      data: {
        featureCode: F42_FEATURE_CODE,
        tenantId,
        replayed: result.replayed,
        objectApiName: compiled.objectApiName,
        topologicalOrder: compiled.topologicalOrder,
        compiledGraphDigest: compiled.compiledGraphDigest,
        cycleCount: 0,
        slaEvalMs: F42_EVAL_SLA_MS,
      },
    });

    return {
      featureCode: F42_FEATURE_CODE,
      record: result.record,
      replayed: result.replayed,
      checkpointId: result.checkpointId,
      cloudEvent,
    };
  }

  public async list(
    tenantId: string,
    limit?: number,
  ): Promise<{ featureCode: typeof F42_FEATURE_CODE; items: R26StateRow[] }> {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repo.listByTenant(
      F42_FEATURE_CODE,
      tenantId,
      limit ?? 50,
    );
    return { featureCode: F42_FEATURE_CODE, items };
  }

  public async getUsage(tenantId: string): Promise<{
    featureCode: typeof F42_FEATURE_CODE;
    tenantId: string;
    totalUnits: number;
    totalEvents: number;
  }> {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.repo.getUsageSummary(F42_FEATURE_CODE, tenantId);
    return {
      featureCode: F42_FEATURE_CODE,
      tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
  }

  public async getById(
    tenantId: string,
    id: string,
  ): Promise<{ featureCode: typeof F42_FEATURE_CODE; record: R26StateRow }> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repo.findById(F42_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${F42_FEATURE_CODE} formula DAG ${id} not found for tenant`,
      });
    }
    return { featureCode: F42_FEATURE_CODE, record };
  }

  public async streamById(tenantId: string, id: string): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repo.findById(F42_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${F42_FEATURE_CODE} formula DAG ${id} not found for tenant`,
      });
    }
    const checkpoints = await this.repo.listCheckpoints(
      F42_FEATURE_CODE,
      tenantId,
      id,
    );

    const frames = checkpoints.map((ckpt) => ({
      id: ckpt.id,
      event: ckpt.stage,
      data: {
        sequenceNo: ckpt.sequenceNo,
        digestSha256: ckpt.digestSha256,
        metadata: ckpt.metadataJson,
      },
    }));

    frames.push({
      id: `${record.id}:v${record.version}`,
      event: 'state',
      data: {
        sequenceNo: record.version,
        digestSha256: record.auditChecksum,
        metadata: {
          status: record.status,
          featureCode: F42_FEATURE_CODE,
        },
      },
    });

    return formatSseStream(frames);
  }

  public async update(
    tenantId: string,
    actorId: string,
    id: string,
    rawBody: unknown,
  ): Promise<{
    featureCode: typeof F42_FEATURE_CODE;
    record: R26StateRow;
    cloudEvent: R26CloudEvent<Record<string, unknown>>;
  }> {
    this.resilience.assertRateLimit(tenantId);
    const parsed = UpdateFormulaDagSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_FORMULA_DAG_UPDATE',
        message: 'Invalid formula DAG update payload',
        issues: parsed.error.issues,
      });
    }

    const input: UpdateFormulaDagInput = parsed.data;
    const existing = await this.repo.findById(F42_FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${F42_FEATURE_CODE} formula DAG ${id} not found for tenant`,
      });
    }

    const prev = existing.payloadJson as Partial<F42CompiledFormulaDagPayload>;
    const nextFields = input.fields ?? prev.fields ?? [];
    const nextBindings = input.sampleBindings ?? prev.sampleBindings ?? {};
    const nextMeasuredEvalMs =
      input.measuredEvalMs ?? prev.measuredEvalMs ?? 4.5;
    const nextSlaEvalMs = prev.slaEvalMs ?? F42_EVAL_SLA_MS;
    const objectApiName = prev.objectApiName ?? 'Record';

    const compiled = this.compilePayload({
      tenantId,
      objectApiName,
      fields: nextFields,
      sampleBindings: nextBindings,
      measuredEvalMs: nextMeasuredEvalMs,
      slaEvalMs: nextSlaEvalMs,
    });

    const nextStatus: R26StateStatus =
      input.status ?? (compiled.slaBreached ? 'DEGRADED' : existing.status);

    const updated = await this.repo.updateOptimistic(F42_FEATURE_CODE, {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payloadJson: compiled as unknown as Record<string, unknown>,
      stage: 'DAG_RECOMPILED',
      unitsConsumed: input.fields ? input.fields.length : 1,
    });

    const cloudEvent = buildCloudEvent({
      eventType: F42_EVENT_TYPE,
      source: `/${F42_PRIMARY_ROUTE}`,
      subject: updated.id,
      data: {
        featureCode: F42_FEATURE_CODE,
        tenantId,
        version: updated.version,
        objectApiName: compiled.objectApiName,
        topologicalOrder: compiled.topologicalOrder,
        compiledGraphDigest: compiled.compiledGraphDigest,
        cycleCount: 0,
      },
    });

    return {
      featureCode: F42_FEATURE_CODE,
      record: updated,
      cloudEvent,
    };
  }

  public async remove(
    tenantId: string,
    actorId: string,
    id: string,
  ): Promise<{
    featureCode: typeof F42_FEATURE_CODE;
    deleted: true;
    id: string;
    checkpointsRemoved: number;
  }> {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.repo.deleteCascading(
      F42_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
    return {
      featureCode: F42_FEATURE_CODE,
      deleted: result.deleted,
      id: result.id,
      checkpointsRemoved: result.checkpointsRemoved,
    };
  }
}
