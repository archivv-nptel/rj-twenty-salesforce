import {
  BadRequestException,
  ConflictException,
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

import { compileFormulaGraph, evaluateFormulaGraph } from './formula-plan';
export interface F42CompiledFormulaDagPayload {
  sourceRecordId?: string;
  sourceVersion?: number;
  values: ReturnType<typeof evaluateFormulaGraph>;
  plan: ReturnType<typeof compileFormulaGraph>['plan'];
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

export function validateFormulaDependencyDag(
  fields: readonly FormulaDagField[],
): FormulaDagValidationResult {
  return compileFormulaGraph(fields);
}
@Injectable()
export class R26F42VisualFormulaDagService {
  constructor(
    @Inject(R26TenantResilienceGuard)
    private readonly resilience: R26TenantResilienceGuard,
    @Inject(TypeOrmR26Batch9StateRepository)
    private readonly repo: TypeOrmR26Batch9StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
  ) {}

  private async compilePayload(params: {
    sourceRecordId?: string;
    tenantId: string;
    objectApiName: string;
    fields: FormulaDagField[];
    sampleBindings: Record<string, number>;
  }): Promise<F42CompiledFormulaDagPayload> {
    const source = params.sourceRecordId
      ? await this.repo.formulaSource(
          params.tenantId,
          params.objectApiName,
          params.sourceRecordId,
        )
      : undefined;
    const provenance = source
      ? { sourceRecordId: params.sourceRecordId, sourceVersion: source.version }
      : {};
    const bindings = source?.bindings ?? params.sampleBindings;
    const dag = compileFormulaGraph(params.fields);
    const start = performance.now();
    const values = evaluateFormulaGraph(dag.plan, bindings);
    const measuredEvalMs = performance.now() - start;
    const compiledGraphDigest = computeSha256AuditChecksum({
      featureCode: F42_FEATURE_CODE,
      tenantId: params.tenantId,
      objectApiName: params.objectApiName,
      fields: params.fields,
      values,
      plan: dag.plan,
      bindings,
      ...provenance,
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
      sampleBindings: bindings,
      ...provenance,
      values,
      plan: dag.plan,
      topologicalOrder: dag.topologicalOrder,
      edgeCount: dag.edgeCount,
      cycleCount: 0,
      compiledGraphDigest,
      attestationSignature,
      measuredEvalMs: measuredEvalMs,
      slaEvalMs: F42_EVAL_SLA_MS,
      slaBreached: measuredEvalMs >= F42_EVAL_SLA_MS,
    };
  }

  public async setDegradedMode(
    tenantId: string,
    rawBody: unknown,
  ): Promise<{
    featureCode: typeof F42_FEATURE_CODE;
    tenantId: string;
    degraded: boolean;
  }> {
    const parsed = F42DegradedModeSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DEGRADED_MODE_PAYLOAD',
        message: 'Invalid degraded-mode request payload',
        issues: parsed.error.issues,
      });
    }
    await this.resilience.setTenantDegraded(tenantId, parsed.data.degraded);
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
    await this.resilience.assertRateLimit(tenantId);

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
    if (await this.resilience.isTenantDegraded(tenantId)) {
      return {
        featureCode: F42_FEATURE_CODE,
        degraded: true,
        fallback: buildSes2FallbackEnvelope(
          'Tenant degraded mode active for R26-F42 formula DAG compilation',
          startMs,
        ),
        cachedOrder: validateFormulaDependencyDag(input.fields)
          .topologicalOrder,
      };
    }

    const compiled = await this.compilePayload({
      sourceRecordId: input.sourceRecordId,
      tenantId,
      objectApiName: input.objectApiName,
      fields: input.fields,
      sampleBindings: input.sampleBindings,
    });

    const status: R26StateStatus = 'ACTIVE';
    let result: Awaited<ReturnType<typeof this.repo.createIdempotent>>;
    try {
      result = await this.repo.createIdempotent(F42_FEATURE_CODE, {
        requestPayload: { ...input },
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
        await this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const saved = result.record.payloadJson;
    const cloudEvent = buildCloudEvent({
      eventType: F42_EVENT_TYPE,
      source: `/${F42_PRIMARY_ROUTE}`,
      subject: result.record.id,
      data: {
        featureCode: F42_FEATURE_CODE,
        tenantId,
        replayed: result.replayed,
        objectApiName: saved.objectApiName,
        topologicalOrder: saved.topologicalOrder,
        compiledGraphDigest: saved.compiledGraphDigest,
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
    await this.resilience.assertRateLimit(tenantId);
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
    await this.resilience.assertRateLimit(tenantId);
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
    await this.resilience.assertRateLimit(tenantId);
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
    await this.resilience.assertRateLimit(tenantId);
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
    await this.resilience.assertRateLimit(tenantId);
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
    if (prev.sourceRecordId && input.sourceRecordId === '') {
      throw new BadRequestException(
        'A live formula cannot silently fall back to sample inputs',
      );
    }
    const nextFields = input.fields ?? prev.fields ?? [];
    const nextBindings = input.sampleBindings ?? prev.sampleBindings ?? {};
    const objectApiName = prev.objectApiName ?? 'Record';

    const compiled = await this.compilePayload({
      sourceRecordId: input.sourceRecordId ?? prev.sourceRecordId,
      tenantId,
      objectApiName,
      fields: nextFields,
      sampleBindings: nextBindings,
    });

    if (
      input.expectedSourceVersion !== undefined &&
      compiled.sourceVersion !== input.expectedSourceVersion
    ) {
      throw new ConflictException(
        'Formula source changed. Reload the saved record before applying changes.',
      );
    }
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
    await this.resilience.assertRateLimit(tenantId);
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
