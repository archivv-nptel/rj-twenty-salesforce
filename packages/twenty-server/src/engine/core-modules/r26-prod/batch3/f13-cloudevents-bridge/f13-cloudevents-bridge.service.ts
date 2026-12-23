import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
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
  validateDagAcyclic,
  verifyHmacSha256,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateCloudEventsBridgeInput,
  type OutboxDispatchState,
  type OutboxDispatchTargetInput,
  type UpdateCloudEventsBridgeInput,
  type WorkflowEdgeInput,
  type WorkflowStepInput,
} from 'src/engine/core-modules/r26-prod/batch3/f13-cloudevents-bridge/f13-cloudevents-bridge.schema';
import { TypeOrmR26Batch3StateRepository } from 'src/engine/core-modules/r26-prod/batch3/repositories/r26-batch3-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export interface F13BackoffAttempt {
  attempt: number;
  exponentialDelayMs: number;
  deterministicJitterMs: number;
  totalDelayMs: number;
}

export interface F13SignedCloudEventDispatch {
  endpointUrl: string;
  signatureHeader: 'x-r26-cloudevent-signature-sha256';
  signatureHex: string;
  signedPayload: string;
  dispatchState: OutboxDispatchState;
  outboxSequence: number;
  attemptCount: number;
  maxAttempts: number;
  nextPollAtIso: string | null;
  dispatchAllowed: boolean;
  backoffSchedule: F13BackoffAttempt[];
}

export interface F13OperationResponse {
  feature: 'R26-F13';
  record: R26StateRow;
  replayed: boolean;
  cloudEvent: R26CloudEvent;
  topologicalOrder: string[];
  outboxDispatch: F13SignedCloudEventDispatch;
  latencyMs: number;
  enqueueSlaTargetMs: number;
  enqueueSlaMet: boolean;
  fallback?: R26Ses2FallbackEnvelope;
}

const FEATURE_CODE = 'R26-F13' as const;
const EVENT_TYPE =
  'com.meridian.r26.r03_cloudevents_durable_workflow_bridge.v1';
const EVENT_SOURCE =
  '/api/v2/rj_twenty_salesforce/r03-cloudevents-durable-workflow-bridge';
const ENQUEUE_SLA_TARGET_MS = 50;

const ALLOWED_OUTBOX_TRANSITIONS: Record<
  OutboxDispatchState,
  readonly OutboxDispatchState[]
> = {
  PENDING: ['PENDING', 'DISPATCHED', 'DEAD_LETTER'],
  DISPATCHED: ['PENDING', 'DISPATCHED', 'ACKED', 'DEAD_LETTER'],
  ACKED: ['ACKED'],
  DEAD_LETTER: ['DEAD_LETTER'],
};

@Injectable()
export class R26F13CloudEventsBridgeService {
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

  public computeBackoffSchedule(
    endpointUrl: string,
    maxAttempts: number,
    baseDelayMs: number,
    maxJitterMs: number,
  ): F13BackoffAttempt[] {
    const schedule: F13BackoffAttempt[] = [];
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const exponentialDelayMs = baseDelayMs * 2 ** attempt;
      const digestHex = createHash('sha256')
        .update(`${endpointUrl}|outbox-attempt:${attempt}`)
        .digest('hex');
      const jitterSeed = Number.parseInt(digestHex.slice(0, 8), 16);
      const deterministicJitterMs =
        maxJitterMs === 0 ? 0 : jitterSeed % (maxJitterMs + 1);
      schedule.push({
        attempt: attempt + 1,
        exponentialDelayMs,
        deterministicJitterMs,
        totalDelayMs: exponentialDelayMs + deterministicJitterMs,
      });
    }
    return schedule;
  }

  public verifyCloudEventSignature(
    signedPayload: string,
    signatureHex: string,
  ): boolean {
    const signingSecret = this.resolveSigningSecret();
    return verifyHmacSha256(signingSecret, signedPayload, signatureHex);
  }

  public async enqueueWorkflowBridge(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateCloudEventsBridgeInput,
  ): Promise<F13OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const topologicalOrder = this.validateWorkflowDag(
      input.workflowSteps,
      input.workflowEdges,
    );
    const signingSecret = this.resolveSigningSecret();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const existingRecords = await this.store.listByTenant(
      FEATURE_CODE,
      tenantId,
      200,
    );
    const outboxSequence = existingRecords.length + 1;

    const backoffSchedule = this.computeBackoffSchedule(
      input.dispatchTarget.endpointUrl,
      input.dispatchTarget.maxAttempts,
      input.dispatchTarget.baseDelayMs,
      input.dispatchTarget.maxJitterMs,
    );

    const dispatchState: OutboxDispatchState = 'PENDING';
    const nextPollAtIso = this.computeNextPollAtIso(
      dispatchState,
      0,
      backoffSchedule,
      Date.now(),
    );
    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'PENDING';

    const payloadJson: Record<string, unknown> = {
      workflowName: input.workflowName,
      eventSubject: input.eventSubject,
      correlationId: input.correlationId ?? null,
      workflowSteps: input.workflowSteps,
      workflowEdges: input.workflowEdges,
      topologicalOrder,
      dispatchTarget: input.dispatchTarget,
      eventPayload: input.eventPayload,
      dispatchState,
      outboxSequence,
      attemptCount: 0,
      nextPollAtIso,
      backoffSchedule,
      lastFailureReason: null,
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
        stage: isDegraded
          ? 'DEGRADED_OUTBOX_QUEUED'
          : 'OUTBOX_ENQUEUED_PENDING',
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
    const { record, replayed } = idempotentResult;

    const persistedPayload = record.payloadJson as Record<string, unknown>;
    const persistedSequence =
      typeof persistedPayload.outboxSequence === 'number'
        ? persistedPayload.outboxSequence
        : outboxSequence;
    const persistedState =
      (persistedPayload.dispatchState as OutboxDispatchState | undefined) ??
      dispatchState;
    const persistedAttempts =
      typeof persistedPayload.attemptCount === 'number'
        ? persistedPayload.attemptCount
        : 0;
    const persistedNextPollAtIso =
      typeof persistedPayload.nextPollAtIso === 'string'
        ? persistedPayload.nextPollAtIso
        : nextPollAtIso;
    const persistedOrder = Array.isArray(persistedPayload.topologicalOrder)
      ? (persistedPayload.topologicalOrder as string[])
      : topologicalOrder;

    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${record.id}`,
      data: {
        id: record.id,
        workflowName: input.workflowName,
        eventSubject: input.eventSubject,
        dispatchState: persistedState,
        outboxSequence: persistedSequence,
        attemptCount: persistedAttempts,
        topologicalOrder: persistedOrder,
        replayed,
        auditChecksum: record.auditChecksum,
      },
    });

    const outboxDispatch = this.buildSignedDispatch(
      signingSecret,
      cloudEvent,
      input.dispatchTarget,
      persistedState,
      persistedSequence,
      persistedAttempts,
      persistedNextPollAtIso,
      backoffSchedule,
      isDegraded,
    );

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    return {
      feature: FEATURE_CODE,
      record,
      replayed,
      cloudEvent,
      topologicalOrder: persistedOrder,
      outboxDispatch,
      latencyMs,
      enqueueSlaTargetMs: ENQUEUE_SLA_TARGET_MS,
      enqueueSlaMet: latencyMs < ENQUEUE_SLA_TARGET_MS,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R03 CloudEvents durable workflow relay degraded; transactional outbox persisted for deferred replay',
              startedAt,
              input.correlationId,
            ),
          }
        : {}),
    };
  }

  public async listOutboxEntries(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getOutboxEntryById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.findById(FEATURE_CODE, tenantId, id);
  }

  public async transitionOutboxEntry(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateCloudEventsBridgeInput,
  ): Promise<F13OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const signingSecret = this.resolveSigningSecret();
    const existing = await this.store.findById(FEATURE_CODE, tenantId, id);
    const existingPayload = (existing?.payloadJson ?? {}) as Record<
      string,
      unknown
    >;

    const currentSteps = (input.workflowSteps ??
      (existingPayload.workflowSteps as WorkflowStepInput[] | undefined) ??
      []) as WorkflowStepInput[];
    const currentEdges = (input.workflowEdges ??
      (existingPayload.workflowEdges as WorkflowEdgeInput[] | undefined) ??
      []) as WorkflowEdgeInput[];

    const topologicalOrder =
      currentSteps.length > 0
        ? this.validateWorkflowDag(currentSteps, currentEdges)
        : ((existingPayload.topologicalOrder as string[] | undefined) ?? []);

    const currentTarget = input.dispatchTarget ??
      (existingPayload.dispatchTarget as
        | OutboxDispatchTargetInput
        | undefined) ?? {
        endpointUrl: 'https://workflows.invalid.local/r03-bridge',
        maxAttempts: 5,
        baseDelayMs: 1000,
        maxJitterMs: 250,
      };

    const currentState: OutboxDispatchState =
      (existingPayload.dispatchState as OutboxDispatchState | undefined) ??
      'PENDING';
    const currentAttempts =
      typeof existingPayload.attemptCount === 'number'
        ? existingPayload.attemptCount
        : 0;
    const outboxSequence =
      typeof existingPayload.outboxSequence === 'number'
        ? existingPayload.outboxSequence
        : 1;

    let nextAttempts = currentAttempts;
    let nextState: OutboxDispatchState = input.dispatchState ?? currentState;

    if (input.simulateDeliveryFailure) {
      nextAttempts = currentAttempts + 1;
      if (nextAttempts >= currentTarget.maxAttempts) {
        nextState = 'DEAD_LETTER';
      } else if (!input.dispatchState) {
        nextState = 'PENDING';
      }
    } else if (nextState === 'DISPATCHED' && currentState === 'PENDING') {
      nextAttempts = currentAttempts + 1;
    }

    if (existing) {
      this.assertValidTransition(currentState, nextState);
    }

    const backoffSchedule = this.computeBackoffSchedule(
      currentTarget.endpointUrl,
      currentTarget.maxAttempts,
      currentTarget.baseDelayMs,
      currentTarget.maxJitterMs,
    );
    const nextPollAtIso = this.computeNextPollAtIso(
      nextState,
      nextAttempts,
      backoffSchedule,
      Date.now(),
    );
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const recordStatus = this.mapDispatchStateToRowStatus(
      nextState,
      isDegraded,
    );

    const updated = await this.store.updateOptimistic(FEATURE_CODE, {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: recordStatus,
      payloadJson: {
        ...existingPayload,
        ...(input.workflowName ? { workflowName: input.workflowName } : {}),
        workflowSteps: currentSteps,
        workflowEdges: currentEdges,
        topologicalOrder,
        dispatchTarget: currentTarget,
        dispatchState: nextState,
        outboxSequence,
        attemptCount: nextAttempts,
        nextPollAtIso,
        backoffSchedule,
        ...(input.failureReason
          ? { lastFailureReason: input.failureReason }
          : {}),
      },
      stage: this.stageForDispatchState(nextState, isDegraded),
      unitsConsumed: 1,
    });

    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${updated.id}`,
      data: {
        id: updated.id,
        version: updated.version,
        status: updated.status,
        dispatchState: nextState,
        outboxSequence,
        attemptCount: nextAttempts,
        nextPollAtIso,
        topologicalOrder,
        auditChecksum: updated.auditChecksum,
      },
    });

    const outboxDispatch = this.buildSignedDispatch(
      signingSecret,
      cloudEvent,
      currentTarget,
      nextState,
      outboxSequence,
      nextAttempts,
      nextPollAtIso,
      backoffSchedule,
      isDegraded,
    );

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    return {
      feature: FEATURE_CODE,
      record: updated,
      replayed: false,
      cloudEvent,
      topologicalOrder,
      outboxDispatch,
      latencyMs,
      enqueueSlaTargetMs: ENQUEUE_SLA_TARGET_MS,
      enqueueSlaMet: latencyMs < ENQUEUE_SLA_TARGET_MS,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R03 CloudEvents durable workflow relay degraded during state transition',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async deleteOutboxEntry(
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
    const payload = record.payloadJson as Record<string, unknown>;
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
          dispatchState: payload.dispatchState ?? 'PENDING',
          outboxSequence: payload.outboxSequence ?? 1,
          attemptCount: payload.attemptCount ?? 0,
          nextPollAtIso: payload.nextPollAtIso ?? null,
          version: record.version,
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

  private validateWorkflowDag(
    steps: readonly WorkflowStepInput[],
    edges: readonly WorkflowEdgeInput[],
  ): string[] {
    const stepIds = steps.map((step) => step.id);
    const uniqueStepIds = new Set(stepIds);
    if (uniqueStepIds.size !== stepIds.length) {
      throw new BadRequestException({
        code: 'DUPLICATE_WORKFLOW_STEP_ID',
        message: 'Workflow step IDs must be unique within a workflow graph',
      });
    }

    for (const edge of edges) {
      if (!uniqueStepIds.has(edge.from) || !uniqueStepIds.has(edge.to)) {
        throw new BadRequestException({
          code: 'UNKNOWN_WORKFLOW_EDGE_NODE',
          message: `Workflow edge ${edge.from} -> ${edge.to} references an undeclared step ID`,
        });
      }
    }

    const dagResult = validateDagAcyclic(stepIds, edges);
    if (!dagResult.valid) {
      throw new BadRequestException({
        code: 'CYCLIC_WORKFLOW_GRAPH',
        message: `Cyclic workflow graph detected across nodes: ${dagResult.cycleNodes.join(', ')}`,
        cycleNodes: dagResult.cycleNodes,
      });
    }
    return dagResult.topologicalOrder;
  }

  private assertValidTransition(
    current: OutboxDispatchState,
    next: OutboxDispatchState,
  ): void {
    const allowed = ALLOWED_OUTBOX_TRANSITIONS[current];
    if (!allowed.includes(next)) {
      throw new BadRequestException({
        code: 'INVALID_OUTBOX_TRANSITION',
        message: `Cannot transition outbox state from ${current} to ${next}`,
      });
    }
  }

  private computeNextPollAtIso(
    dispatchState: OutboxDispatchState,
    attemptCount: number,
    backoffSchedule: readonly F13BackoffAttempt[],
    nowMs: number,
  ): string | null {
    if (dispatchState === 'ACKED' || dispatchState === 'DEAD_LETTER') {
      return null;
    }
    const scheduleIndex = Math.min(
      Math.max(attemptCount, 0),
      Math.max(backoffSchedule.length - 1, 0),
    );
    const delayMs = backoffSchedule[scheduleIndex]?.totalDelayMs ?? 1000;
    return new Date(nowMs + delayMs).toISOString();
  }

  private mapDispatchStateToRowStatus(
    dispatchState: OutboxDispatchState,
    isDegraded: boolean,
  ): R26StateStatus {
    if (
      isDegraded &&
      dispatchState !== 'ACKED' &&
      dispatchState !== 'DEAD_LETTER'
    ) {
      return 'DEGRADED';
    }
    switch (dispatchState) {
      case 'PENDING':
        return 'PENDING';
      case 'DISPATCHED':
        return 'ACTIVE';
      case 'ACKED':
        return 'COMPLETED';
      case 'DEAD_LETTER':
        return 'FAILED';
    }
  }

  private stageForDispatchState(
    dispatchState: OutboxDispatchState,
    isDegraded: boolean,
  ): string {
    if (isDegraded && dispatchState === 'PENDING') {
      return 'DEGRADED_OUTBOX_QUEUED';
    }
    switch (dispatchState) {
      case 'PENDING':
        return 'OUTBOX_RETRY_SCHEDULED';
      case 'DISPATCHED':
        return 'OUTBOX_DISPATCHED';
      case 'ACKED':
        return 'OUTBOX_ACKED';
      case 'DEAD_LETTER':
        return 'OUTBOX_DEAD_LETTERED';
    }
  }

  private buildSignedDispatch(
    signingSecret: string,
    cloudEvent: R26CloudEvent,
    target: OutboxDispatchTargetInput,
    dispatchState: OutboxDispatchState,
    outboxSequence: number,
    attemptCount: number,
    nextPollAtIso: string | null,
    backoffSchedule: F13BackoffAttempt[],
    isDegraded: boolean,
  ): F13SignedCloudEventDispatch {
    const signedPayload = canonicalJson(cloudEvent);
    const signatureHex = computeHmacSha256(signingSecret, signedPayload);
    return {
      endpointUrl: target.endpointUrl,
      signatureHeader: 'x-r26-cloudevent-signature-sha256',
      signatureHex,
      signedPayload,
      dispatchState,
      outboxSequence,
      attemptCount,
      maxAttempts: target.maxAttempts,
      nextPollAtIso,
      dispatchAllowed:
        !isDegraded &&
        dispatchState !== 'DEAD_LETTER' &&
        dispatchState !== 'ACKED',
      backoffSchedule,
    };
  }
}
