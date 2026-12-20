import {
  BadRequestException,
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
  R26TenantResilienceGuard,
  type R26Ses2FallbackEnvelope,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  computeSha256AuditChecksum,
  formatSseStream,
  validateDagAcyclic,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateNlExecutionPlanInput,
  F80_EVENT_TYPE,
  F80_FEATURE_CODE,
  type UpdateNlExecutionPlanInput,
} from 'src/engine/core-modules/r26-prod/batch16/f80-autonomous-nl-ai-execution/f80-autonomous-nl-ai-execution.schema';
import { TypeOrmR26Batch16StateRepository } from 'src/engine/core-modules/r26-prod/batch16/repositories/r26-batch16-state.repository';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export interface F80ExecutionPlanResult {
  readonly executionMode: CreateNlExecutionPlanInput['executionMode'];
  readonly topologicalStepOrder: readonly string[];
  readonly totalEstimatedAffectedRecords: number;
  readonly requiresHitlDiffPreview: boolean;
  readonly hitlTriggers: readonly string[];
  readonly diffPreviewSummary: readonly string[];
  readonly rollbackTokenSha256: string;
  readonly rolledBack: boolean;
  readonly immutableFieldHistoryEntryCount: number;
  readonly executionDigestSha256: string;
  readonly attestationHmacSha256: string;
}

export function evaluateAutonomousNlExecutionPlan(
  tenantId: string,
  actorId: string,
  input: CreateNlExecutionPlanInput,
  signingSecret: string,
  rolledBack = false,
): F80ExecutionPlanResult {
  // Enforce mandatory R38 guardrails
  if (
    !input.guardrails.schemaMigrationDryRun ||
    !input.guardrails.noBulkDeleteWithoutHitl ||
    !input.guardrails.auditActorRequired
  ) {
    throw new BadRequestException({
      code: 'R38_GUARDRAIL_DISABLED',
      message:
        'R38 guardrails (schemaMigrationDryRun, noBulkDeleteWithoutHitl, auditActorRequired) cannot be disabled.',
    });
  }

  if (!actorId || actorId.trim().length === 0) {
    throw new BadRequestException({
      code: 'AUDIT_ACTOR_REQUIRED',
      message:
        'Verified audit actor identity is required for autonomous execution.',
    });
  }

  // Kahn's DAG cycle validation across multi-step tool graph
  const nodeIds = input.steps.map((step) => step.stepId);
  const edges: Array<{ from: string; to: string }> = [];
  for (const step of input.steps) {
    for (const dep of step.dependsOn) {
      edges.push({ from: dep, to: step.stepId });
    }
  }
  const dag = validateDagAcyclic(nodeIds, edges);
  if (!dag.valid) {
    throw new BadRequestException({
      code: 'EXECUTION_PLAN_DAG_CYCLE',
      message: `Circular dependency detected across NL execution steps: ${dag.cycleNodes.join(', ')}`,
      cycleNodes: dag.cycleNodes,
    });
  }

  const totalEstimatedAffectedRecords = input.steps.reduce(
    (sum, step) => sum + step.estimatedAffectedRecords,
    0,
  );

  const hitlTriggers: string[] = [];
  for (const step of input.steps) {
    if (step.mutatesSchema || step.toolName === 'mutate_custom_object_schema') {
      hitlTriggers.push(`SCHEMA_MUTATION:${step.stepId}`);
    }
    if (step.estimatedAffectedRecords > 25) {
      hitlTriggers.push(`BULK_UPDATE_OVER_25:${step.stepId}`);
    }
    if (step.sendsCustomerEmail) {
      hitlTriggers.push(`CUSTOMER_EMAIL:${step.stepId}`);
    }
    if (step.isBulkDelete) {
      hitlTriggers.push(`BULK_DELETE:${step.stepId}`);
    }
  }

  const requiresHitlDiffPreview = hitlTriggers.length > 0;

  if (requiresHitlDiffPreview && input.executionMode === 'AUTONOMOUS_EXECUTE') {
    throw new BadRequestException({
      code: 'HITL_DIFF_PREVIEW_REQUIRED',
      message: `Autonomous execution blocked: high-impact actions (${hitlTriggers.join(', ')}) require mandatory diff preview and HITL approval.`,
      hitlTriggers,
    });
  }

  if (
    requiresHitlDiffPreview &&
    input.executionMode === 'HITL_APPROVED_EXECUTE' &&
    (!input.hitlApprovedBy || !input.diffPreviewAcknowledged)
  ) {
    throw new BadRequestException({
      code: 'HITL_APPROVAL_INCOMPLETE',
      message:
        'HITL_APPROVED_EXECUTE requires both hitlApprovedBy and diffPreviewAcknowledged=true.',
      hitlTriggers,
    });
  }

  const diffPreviewSummary = dag.topologicalOrder.map((stepId) => {
    const step = input.steps.find((s) => s.stepId === stepId)!;
    return `[${step.stepId}] ${step.toolName} on ${step.targetObject} (${step.estimatedAffectedRecords} records): ${step.parametersSummary}`;
  });

  const rollbackTokenSha256 = computeSha256AuditChecksum({
    tenantId,
    actorId,
    rollbackSnapshotEnabled: input.rollbackSnapshotEnabled,
    steps: dag.topologicalOrder,
    totalEstimatedAffectedRecords,
  });

  const executionDigestSha256 = computeSha256AuditChecksum({
    tenantId,
    actorId,
    executionMode: input.executionMode,
    topologicalStepOrder: dag.topologicalOrder,
    hitlTriggers,
    rolledBack,
  });

  const attestationHmacSha256 = computeHmacSha256(
    signingSecret,
    `${F80_FEATURE_CODE}:${tenantId}:${executionDigestSha256}`,
  );

  return {
    executionMode: input.executionMode,
    topologicalStepOrder: dag.topologicalOrder,
    totalEstimatedAffectedRecords,
    requiresHitlDiffPreview,
    hitlTriggers,
    diffPreviewSummary,
    rollbackTokenSha256,
    rolledBack,
    immutableFieldHistoryEntryCount: input.steps.length,
    executionDigestSha256,
    attestationHmacSha256,
  };
}

@Injectable()
export class R26F80AutonomousNlAiExecutionService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch16StateRepository)
    private readonly repository: TypeOrmR26Batch16StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
    @Optional()
    @Inject(R26CloudEventBusService)
    private readonly cloudEventBus?: R26CloudEventBusService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F80_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createExecutionPlan(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateNlExecutionPlanInput,
  ): Promise<
    | {
        record: R26StateRow;
        replayed: boolean;
        checkpointId: string | null;
        executionPlan: F80ExecutionPlanResult;
        cloudEvent: ReturnType<typeof buildCloudEvent>;
        latencyMs: number;
      }
    | R26Ses2FallbackEnvelope
  > {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);

    if (this.resilience.isTenantDegraded(tenantId)) {
      return buildSes2FallbackEnvelope(
        F80_FEATURE_CODE,
        30,
        'Autonomous NL AI execution is in tenant-scoped degraded mode; all schema and bulk mutations are paused.',
      );
    }

    try {
      const { signingSecret } = this.envService.getValidatedConfig();
      const executionPlan = evaluateAutonomousNlExecutionPlan(
        tenantId,
        actorId,
        input,
        signingSecret,
      );

      const upsert = await this.repository.createIdempotent(F80_FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: 'ACTIVE',
        stage:
          input.executionMode === 'DIFF_PREVIEW_ONLY'
            ? 'DIFF_PREVIEW_GENERATED'
            : 'EXECUTION_COMMITTED',
        unitsConsumed: Math.max(1, input.steps.length),
        payloadJson: {
          input,
          executionPlan,
        },
      });

      this.resilience.recordSuccess(tenantId);
      const latencyMs = Number((performance.now() - start).toFixed(3));
      const cloudEvent = buildCloudEvent({
        eventType: F80_EVENT_TYPE,
        source: `urn:meridian:r26:${F80_FEATURE_CODE.toLowerCase()}`,
        subject: upsert.record.id,
        data: {
          tenantId,
          id: upsert.record.id,
          executionMode: executionPlan.executionMode,
          requiresHitlDiffPreview: executionPlan.requiresHitlDiffPreview,
          totalEstimatedAffectedRecords:
            executionPlan.totalEstimatedAffectedRecords,
          executionDigestSha256: executionPlan.executionDigestSha256,
        },
      });
      this.cloudEventBus?.publish(F80_FEATURE_CODE, cloudEvent);

      return {
        ...upsert,
        executionPlan,
        cloudEvent,
        latencyMs,
      };
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() >= 500) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
  }

  public async listExecutionPlans(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      F80_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F80_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
      total: items.length,
      items,
    };
  }

  public async getExecutionPlan(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F80_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F80_FEATURE_CODE} NL execution plan ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F80_FEATURE_CODE,
      tenantId,
      id,
    );
    return {
      feature: F80_FEATURE_CODE,
      record,
      checkpoints,
    };
  }

  public async updateExecutionPlan(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateNlExecutionPlanInput,
  ) {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.repository.findById(
      F80_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException(
        `${F80_FEATURE_CODE} NL execution plan ${id} not found`,
      );
    }

    const existingInput = (existing.payloadJson.input ??
      {}) as CreateNlExecutionPlanInput;
    const mergedInput: CreateNlExecutionPlanInput = {
      ...existingInput,
      executionMode: input.executionMode ?? existingInput.executionMode,
      hitlApprovedBy: input.hitlApprovedBy ?? existingInput.hitlApprovedBy,
      diffPreviewAcknowledged:
        input.diffPreviewAcknowledged ?? existingInput.diffPreviewAcknowledged,
    };

    const { signingSecret } = this.envService.getValidatedConfig();
    const executionPlan = evaluateAutonomousNlExecutionPlan(
      tenantId,
      actorId,
      mergedInput,
      signingSecret,
      Boolean(input.rollbackRequested),
    );

    const updated = await this.repository.updateOptimistic(F80_FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: (input.status ?? existing.status) as R26StateStatus,
      stage: input.rollbackRequested
        ? 'TRANSACTIONAL_ROLLBACK_COMPLETED'
        : 'EXECUTION_PLAN_UPDATED',
      unitsConsumed: 1,
      payloadJson: {
        input: mergedInput,
        executionPlan,
      },
    });

    const cloudEvent = buildCloudEvent({
      eventType: F80_EVENT_TYPE,
      source: `urn:meridian:r26:${F80_FEATURE_CODE.toLowerCase()}`,
      subject: updated.id,
      data: {
        tenantId,
        id: updated.id,
        version: updated.version,
        rolledBack: executionPlan.rolledBack,
        executionDigestSha256: executionPlan.executionDigestSha256,
      },
    });
    this.cloudEventBus?.publish(F80_FEATURE_CODE, cloudEvent);

    return {
      record: updated,
      executionPlan,
      cloudEvent,
      latencyMs: Number((performance.now() - start).toFixed(3)),
    };
  }

  public async deleteExecutionPlan(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.repository.deleteCascading(
      F80_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
    const cloudEvent = buildCloudEvent({
      eventType: F80_EVENT_TYPE,
      source: `urn:meridian:r26:${F80_FEATURE_CODE.toLowerCase()}`,
      subject: id,
      data: {
        tenantId,
        id,
        deleted: true,
      },
    });
    this.cloudEventBus?.publish(F80_FEATURE_CODE, cloudEvent);
    return result;
  }

  public async streamExecutionPlan(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F80_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F80_FEATURE_CODE} NL execution plan ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F80_FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream([
      ...checkpoints.map((cp) => ({
        id: cp.id,
        event: 'checkpoint',
        data: {
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
        },
      })),
      {
        id: `${record.id}:v${record.version}`,
        event: 'state',
        data: {
          id: record.id,
          status: record.status,
          version: record.version,
          auditChecksum: record.auditChecksum,
        },
      },
    ]);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.repository.getUsageSummary(
      F80_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F80_FEATURE_CODE,
      tenantId,
      ...summary,
    };
  }
}
