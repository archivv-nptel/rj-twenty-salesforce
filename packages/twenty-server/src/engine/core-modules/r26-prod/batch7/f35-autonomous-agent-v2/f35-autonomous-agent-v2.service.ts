import { createHash } from 'node:crypto';
import {
  HttpException,
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F35_EVENT_TYPE,
  F35_MAX_ALLOWED_STEPS,
  F35_SANDBOX_SPINUP_SLA_MS,
  type AgentPlanStep,
  type CreateAutonomousAgentRunInput,
  type UpdateAutonomousAgentRunInput,
} from 'src/engine/core-modules/r26-prod/batch7/f35-autonomous-agent-v2/f35-autonomous-agent-v2.schema';
import { TypeOrmR26Batch7StateRepository } from 'src/engine/core-modules/r26-prod/batch7/repositories/r26-batch7-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F35' as const;

export type CompiledAgentPlan = {
  executionOrder: string[];
  stepCount: number;
  totalEstimatedTokens: number;
  planDigestSha256: string;
  spinupLatencyMs: number;
  spinupSlaMet: boolean;
};

export function validateAndCompileAgentPlan(params: {
  steps: readonly AgentPlanStep[];
  maxSteps: number;
  maxTokenBudget: number;
  slaSpinupMs?: number;
}): CompiledAgentPlan {
  const startMs = performance.now();
  const effectiveStepCap = Math.min(params.maxSteps, F35_MAX_ALLOWED_STEPS);
  if (params.steps.length > effectiveStepCap) {
    throw new BadRequestException({
      code: 'AGENT_BUDGET_EXCEEDED',
      message: `Plan step count ${params.steps.length} exceeds bounded cap ${effectiveStepCap}`,
    });
  }

  const totalEstimatedTokens = params.steps.reduce(
    (sum, s) => sum + s.estimatedTokens,
    0,
  );
  if (totalEstimatedTokens > params.maxTokenBudget) {
    throw new BadRequestException({
      code: 'AGENT_BUDGET_EXCEEDED',
      message: `Estimated tokens ${totalEstimatedTokens} exceed maxTokenBudget ${params.maxTokenBudget}`,
    });
  }

  // Kahn's topological sort to guarantee an acyclic execution graph
  const stepMap = new Map<string, AgentPlanStep>();
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const step of params.steps) {
    if (stepMap.has(step.id)) {
      throw new BadRequestException({
        code: 'DUPLICATE_PLAN_STEP',
        message: `Duplicate step id '${step.id}'`,
      });
    }
    stepMap.set(step.id, step);
    inDegree.set(step.id, 0);
    adj.set(step.id, []);
  }

  for (const step of params.steps) {
    for (const dep of step.dependsOn) {
      if (!stepMap.has(dep)) {
        throw new BadRequestException({
          code: 'UNKNOWN_STEP_DEPENDENCY',
          message: `Step '${step.id}' depends on unknown step '${dep}'`,
        });
      }
      if (dep === step.id) {
        throw new BadRequestException({
          code: 'AGENT_PLAN_CYCLE_DETECTED',
          message: `Step '${step.id}' cannot depend on itself`,
        });
      }
      adj.get(dep)?.push(step.id);
      inDegree.set(step.id, (inDegree.get(step.id) ?? 0) + 1);
    }
  }

  const queue: string[] = [...inDegree.entries()]
    .filter(([, deg]) => deg === 0)
    .map(([id]) => id)
    .sort();
  const executionOrder: string[] = [];

  while (queue.length > 0) {
    const current = queue.shift() as string;
    executionOrder.push(current);
    const neighbors = [...(adj.get(current) ?? [])].sort();
    for (const next of neighbors) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
        queue.sort();
      }
    }
  }

  if (executionOrder.length !== params.steps.length) {
    throw new BadRequestException({
      code: 'AGENT_PLAN_CYCLE_DETECTED',
      message: 'Cycle detected in autonomous agent ReAct/plan-execute graph',
    });
  }

  const planDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        executionOrder,
        totalEstimatedTokens,
      }),
      'utf8',
    )
    .digest('hex');

  const spinupLatencyMs = Number((performance.now() - startMs).toFixed(3));
  const slaCap = params.slaSpinupMs ?? F35_SANDBOX_SPINUP_SLA_MS;

  return {
    executionOrder,
    stepCount: params.steps.length,
    totalEstimatedTokens,
    planDigestSha256,
    spinupLatencyMs,
    spinupSlaMet: spinupLatencyMs <= slaCap,
  };
}

@Injectable()
export class R26F35AutonomousAgentV2Service {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch7StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public async launchAgentRun(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateAutonomousAgentRunInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const compiledPlan = validateAndCompileAgentPlan({
      steps: input.steps,
      maxSteps: input.maxSteps,
      maxTokenBudget: input.maxTokenBudget,
      slaSpinupMs: input.slaSpinupMs,
    });

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const runSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${input.domainProfile}:${compiledPlan.planDigestSha256}`,
    );

    const payloadJson: Record<string, unknown> = {
      objective: input.objective,
      domainProfile: input.domainProfile,
      executionState: isDegraded ? 'HALTED' : 'PLANNED',
      compiledPlan,
      runSignatureHmac,
      rewardScore: null,
      degradedFallback: isDegraded,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        stage: isDegraded ? 'DEGRADED_SAFE_HALT' : 'AGENT_PLAN_COMPILED',
        unitsConsumed: compiledPlan.stepCount,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F35_EVENT_TYPE,
      source: '/api/v2/r26/f35/autonomous-agent-v2',
      subject: result.record.id,
      data: {
        tenantId,
        domainProfile: input.domainProfile,
        stepCount: compiledPlan.stepCount,
        spinupSlaMet: compiledPlan.spinupSlaMet,
        replayed: result.replayed,
      },
    });

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      compiledPlan,
      runSignatureHmac,
      event,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F35 autonomous execution degraded; plan compiled in read-only dry-run mode',
              startMs,
            ),
          }
        : {}),
    };
  }

  public async getRun(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F35 autonomous agent run ${id} not found`,
      });
    }
    return record;
  }

  public async listRuns(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async updateRun(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateAutonomousAgentRunInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getRun(tenantId, id);
    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: input.executionState ?? 'AGENT_RUN_UPDATED',
      payloadJson: {
        ...existing.payloadJson,
        executionState:
          input.executionState ?? existing.payloadJson.executionState,
        rewardScore:
          input.rewardScore !== undefined
            ? input.rewardScore
            : existing.payloadJson.rewardScore,
      },
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      event: buildCloudEvent({
        eventType: F35_EVENT_TYPE,
        source: '/api/v2/r26/f35/autonomous-agent-v2',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          executionState: updated.payloadJson.executionState,
        },
      }),
    };
  }

  public async deleteRun(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getRun(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F35_EVENT_TYPE,
        data: {
          checkpointId: cp.id,
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
        },
      })),
    );
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.getUsageSummary(FEATURE_CODE, tenantId);
  }
}
