import {
  spice,
  scopedId,
  decision as permissionResult,
} from './territory-authorization';
import {
  Inject,
  BadRequestException,
  Injectable,
  HttpException,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  type CreateTerritoryRebacInput,
  type UpdateTerritoryRebacInput,
} from 'src/engine/core-modules/r26-prod/batch1/f01-territory-rebac/f01-territory-rebac.schema';
import { TypeOrmR26Batch1StateRepository } from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  formatSseStream,
  R26TenantResilienceGuard,
  validateDagAcyclic,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';

export interface F01CompiledEvaluation {
  subjectId: string;
  territoryId: string;
  grantedFields: string[];
  deniedFields: string[];
  decision: 'ALLOW' | 'PARTIAL' | 'DENY';
}

export interface F01OperationResponse {
  feature: 'R26-F01';
  record: R26StateRow;
  replayed: boolean;
  topologicalOrder: string[];
  evaluation: F01CompiledEvaluation | null;
  cloudEvent: R26CloudEvent;
  latencyMs: number;
  fallback?: R26Ses2FallbackEnvelope;
}

const EVENT_TYPE = 'com.meridian.r26.r22_territory_field_level_rebac.v1';

@Injectable()
export class R26F01TerritoryRebacService {
  constructor(
    @Inject(R26TenantResilienceGuard)
    private readonly resilience: R26TenantResilienceGuard,
    @Inject(TypeOrmR26Batch1StateRepository)
    private readonly store: TypeOrmR26Batch1StateRepository,
  ) {}

  public async setTenantDegraded(
    tenantId: string,
    degraded: boolean,
  ): Promise<{
    tenantId: string;
    degraded: boolean;
  }> {
    await this.resilience.setTenantDegraded(tenantId, degraded);
    return { tenantId, degraded };
  }

  private graph(
    nodes: CreateTerritoryRebacInput['nodes'],
    edges: CreateTerritoryRebacInput['edges'],
  ) {
    const names = new Set(nodes.map((node) => node.id));
    const links = [
      ...edges,
      ...nodes.flatMap((node) =>
        node.parentId ? [{ from: node.parentId, to: node.id }] : [],
      ),
    ];
    if (
      names.size !== nodes.length ||
      links.some((edge) => !names.has(edge.from) || !names.has(edge.to))
    ) {
      throw new BadRequestException('Duplicate or unknown territory');
    }
    const unique = Array.from(
      new Map(
        links.map((link) => [JSON.stringify([link.from, link.to]), link]),
      ).values(),
    );
    return validateDagAcyclic([...names], unique);
  }
  public async checkFields(
    tenantId: string,
    actorId: string,
    id: string,
    request: NonNullable<CreateTerritoryRebacInput['evaluateSubject']>,
  ) {
    const policy = await this.getPolicyById(tenantId, id);
    if (
      !policy ||
      policy.status !== 'ACTIVE' ||
      (await this.resilience.isTenantDegraded(tenantId))
    ) {
      throw new BadRequestException('Active policy required');
    }
    const input = policy.payloadJson as unknown as CreateTerritoryRebacInput;
    const result = await spice(
      'permissions/check',
      {
        consistency: { fullyConsistent: true },
        resource: {
          objectType: 'territory',
          objectId: scopedId(tenantId, request.territoryId),
        },
        permission: 'view',
        subject: {
          object: { objectType: 'user', objectId: scopedId(tenantId, actorId) },
        },
      },
      permissionResult,
    );
    if (result.permissionship !== 'PERMISSIONSHIP_HAS_PERMISSION') {
      return {
        decision: 'DENY',
        grantedFields: [],
        deniedFields: request.requestedFields,
      };
    }
    return {
      ...this.evaluateFieldRebac(
        input.nodes,
        { ...request, subjectId: actorId },
        input.edges,
      ),
      zedToken: result.checkedAt.token,
    };
  }
  public async createPolicy(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateTerritoryRebacInput,
  ): Promise<F01OperationResponse> {
    const startedAt = performance.now();
    await this.resilience.assertRateLimit(tenantId, 1);

    const dagCheck = this.graph(input.nodes, input.edges);
    if (!dagCheck.valid) {
      throw new BadRequestException({
        code: 'TERRITORY_DAG_CYCLE_DETECTED',
        message: `Cyclic territory hierarchy detected: ${dagCheck.cycleNodes.join(', ')}`,
        cycleNodes: dagCheck.cycleNodes,
      });
    }

    const evaluation = input.evaluateSubject
      ? this.evaluateFieldRebac(input.nodes, input.evaluateSubject, input.edges)
      : null;

    const isDegraded = await this.resilience.isTenantDegraded(tenantId);
    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'ACTIVE';

    const payloadJson: Record<string, unknown> = {
      policyName: input.policyName,
      objectName: input.objectName,
      evaluateSubject: input.evaluateSubject,
      nodes: input.nodes,
      edges: input.edges,
      topologicalOrder: dagCheck.topologicalOrder,
      evaluation,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent('R26-F01', {
        requestPayload: { ...input },
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_LOCAL_RBAC_COMPILED'
          : 'REBAC_DAG_COMPILED',
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        await this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
    const { record, replayed } = idempotentResult;

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: '/api/v2/rj_twenty_salesforce/r22-territory-field-level-rebac',
      subject: `${tenantId}/${record.id}`,
      data: {
        id: record.id,
        status: record.status,
        replayed,
        auditChecksum: record.auditChecksum,
        topologicalOrder: dagCheck.topologicalOrder,
      },
    });

    return {
      feature: 'R26-F01',
      record,
      replayed,
      topologicalOrder: record.payloadJson.topologicalOrder as string[],
      evaluation: record.payloadJson.evaluation as F01CompiledEvaluation | null,
      cloudEvent,
      latencyMs,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R22 Authzed pool degraded; deterministic local RBAC compilation applied',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async listPolicies(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    await this.resilience.assertRateLimit(tenantId, 1);
    return this.store.listByTenant('R26-F01', tenantId, limit);
  }

  public async getPolicyById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    await this.resilience.assertRateLimit(tenantId, 1);
    return this.store.findById('R26-F01', tenantId, id);
  }

  public async updatePolicy(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateTerritoryRebacInput,
  ): Promise<F01OperationResponse> {
    const startedAt = performance.now();
    await this.resilience.assertRateLimit(tenantId, 1);

    const existing = await this.store.findById('R26-F01', tenantId, id);
    const existingPayload = (existing?.payloadJson ?? {}) as Record<
      string,
      unknown
    >;
    const nodes =
      input.nodes ??
      (existingPayload.nodes as
        | CreateTerritoryRebacInput['nodes']
        | undefined) ??
      [];
    const edges =
      input.edges ??
      (existingPayload.edges as
        | CreateTerritoryRebacInput['edges']
        | undefined) ??
      [];

    const dagCheck = this.graph(nodes, edges);
    if (!dagCheck.valid) {
      throw new BadRequestException({
        code: 'TERRITORY_DAG_CYCLE_DETECTED',
        message: `Cyclic territory hierarchy detected: ${dagCheck.cycleNodes.join(', ')}`,
        cycleNodes: dagCheck.cycleNodes,
      });
    }

    const subject =
      existingPayload.evaluateSubject as CreateTerritoryRebacInput['evaluateSubject'];
    const evaluation = subject
      ? this.evaluateFieldRebac(nodes, subject, edges)
      : null;
    const updated = await this.store.updateOptimistic('R26-F01', {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status,
      payloadJson: {
        ...existingPayload,
        evaluation,
        ...(input.policyName ? { policyName: input.policyName } : {}),
        nodes,
        edges,
        topologicalOrder: dagCheck.topologicalOrder,
      },
      stage: 'REBAC_POLICY_UPDATED',
      unitsConsumed: 1,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    return {
      feature: 'R26-F01',
      record: updated,
      replayed: false,
      topologicalOrder: dagCheck.topologicalOrder,
      evaluation,
      cloudEvent: buildCloudEvent({
        eventType: EVENT_TYPE,
        source: '/api/v2/rj_twenty_salesforce/r22-territory-field-level-rebac',
        subject: `${tenantId}/${updated.id}`,
        data: {
          id: updated.id,
          version: updated.version,
          auditChecksum: updated.auditChecksum,
        },
      }),
      latencyMs,
    };
  }

  public async deletePolicy(
    tenantId: string,
    actorId: string,
    id: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    await this.resilience.assertRateLimit(tenantId, 1);
    return this.store.deleteCascading('R26-F01', tenantId, id, actorId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    await this.resilience.assertRateLimit(tenantId, 1);
    const record = await this.store.findById('R26-F01', tenantId, id);
    if (!record) {
      return null;
    }
    const checkpoints = await this.store.listCheckpoints(
      'R26-F01',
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
          auditChecksum: record.auditChecksum,
        },
      },
    ]);
  }

  public async getUsageSummary(
    tenantId: string,
  ): Promise<{ totalUnits: number; totalEvents: number }> {
    return this.store.getUsageSummary('R26-F01', tenantId);
  }

  private evaluateFieldRebac(
    nodes: CreateTerritoryRebacInput['nodes'],
    req: NonNullable<CreateTerritoryRebacInput['evaluateSubject']>,
    edges: CreateTerritoryRebacInput['edges'],
  ): F01CompiledEvaluation {
    const node = nodes.find((n) => n.id === req.territoryId);
    if (!node) {
      return {
        subjectId: req.subjectId,
        territoryId: req.territoryId,
        grantedFields: [],
        deniedFields: [...req.requestedFields],
        decision: 'DENY',
      };
    }
    const ancestors = new Set([node.id]);
    for (const id of ancestors) {
      const parent = nodes.find((candidate) => candidate.id === id)?.parentId;
      if (parent) {
        ancestors.add(parent);
      }
      for (const edge of edges) {
        if (edge.to === id) {
          ancestors.add(edge.from);
        }
      }
    }
    const path = nodes.filter((candidate) => ancestors.has(candidate.id));
    const deniedSet = new Set(path.flatMap((item) => item.deniedFields));
    const allowedSet = new Set(path.flatMap((item) => item.allowedFields));
    const grantedFields: string[] = [];
    const deniedFields: string[] = [];

    for (const field of req.requestedFields) {
      // Explicit deny always takes precedence (fail-closed)
      if (deniedSet.has(field) || !allowedSet.has(field)) {
        deniedFields.push(field);
      } else {
        grantedFields.push(field);
      }
    }

    const decision =
      grantedFields.length === 0
        ? 'DENY'
        : deniedFields.length === 0
          ? 'ALLOW'
          : 'PARTIAL';

    return {
      subjectId: req.subjectId,
      territoryId: req.territoryId,
      grantedFields,
      deniedFields,
      decision,
    };
  }
}
