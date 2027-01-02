import {
  scopedId,
  relationship,
  publishRelationships,
  spice,
  decision,
} from './isolation-authorization';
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
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeSha256AuditChecksum,
  formatSseStream,
  R26TenantResilienceGuard,
  validateDagAcyclic,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CheckRebacPermissionInput,
  type CreateRebacIsolationInput,
  type RebacNamespaceRuleInput,
  type RebacTupleInput,
  type UpdateRebacIsolationInput,
} from 'src/engine/core-modules/r26-prod/batch2/f09-rebac-isolation/f09-rebac-isolation.schema';
import { TypeOrmR26Batch2StateRepository } from 'src/engine/core-modules/r26-prod/batch2/repositories/r26-batch2-state.repository';

export interface F09IsolationIncident {
  code: 'ISOLATION_BREACH_BLOCKED';
  severity: 'CRITICAL';
  domain: 'OWN-19';
  category:
    | 'TUPLE_TENANT_MISMATCH'
    | 'SUBJECT_TENANT_LEAKAGE'
    | 'NAMESPACE_RULE_TENANT_MISMATCH'
    | 'CHECK_SUBJECT_TENANT_LEAKAGE';
  authenticatedTenantId: string;
  observedTenantId: string;
  target: string;
}

export interface F09IsolationAuditResult {
  isolated: boolean;
  code: 'ISOLATION_VERIFIED' | 'ISOLATION_BREACH_BLOCKED';
  severity: 'NONE' | 'CRITICAL';
  failClosed: boolean;
  breachCount: number;
  incidents: F09IsolationIncident[];
}

export interface F09PermissionEvaluation {
  allowed: boolean;
  decision: 'ALLOW' | 'DENY';
  reason:
    | 'DIRECT_TUPLE_MATCH'
    | 'TRANSITIVE_INHERITANCE_MATCH'
    | 'ISOLATION_BREACH_BLOCKED'
    | 'NO_VALID_RELATION_PATH';
  objectKey: string;
  subjectKey: string;
  transitiveHops: number;
  derivationPath: string[];
}

export interface F09OperationResponse {
  feature: 'R26-F09';
  domain: 'OWN-19';
  record: R26StateRow;
  replayed: boolean;
  zedToken: string;
  zedTokenDigestSha256: string;
  canonicalTuples: string[];
  topologicalOrder: string[];
  isolationAudit: F09IsolationAuditResult;
  evaluation: F09PermissionEvaluation | null;
  cloudEvent: R26CloudEvent;
  latencyMs: number;
  fallback?: R26Ses2FallbackEnvelope;
}

const FEATURE_CODE = 'R26-F09' as const;
const EVENT_TYPE = 'com.meridian.r26.r22_authzed_rebac_tenant_isolation.v1';
const EVENT_SOURCE =
  '/api/v2/rj_twenty_salesforce/r22-authzed-rebac-tenant-isolation';
const OWNERSHIP_DOMAIN = 'OWN-19' as const;

@Injectable()
export class R26F09RebacIsolationService {
  constructor(
    @Inject(R26TenantResilienceGuard)
    private readonly resilience: R26TenantResilienceGuard,
    @Inject(TypeOrmR26Batch2StateRepository)
    private readonly store: TypeOrmR26Batch2StateRepository,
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

  public async createIsolationPolicy(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateRebacIsolationInput,
  ): Promise<F09OperationResponse> {
    const startedAt = performance.now();
    await this.resilience.assertRateLimit(tenantId, 1);

    const topologicalOrder = this.validateInheritanceGraph(
      input.tuples,
      input.namespaceRules,
    );
    const canonicalTuples = input.tuples.map((tuple) =>
      this.formatCanonicalTuple(tuple),
    );
    const isolationAudit = this.auditTenantIsolation(
      tenantId,
      input.tuples,
      input.namespaceRules,
      input.checkPermission,
    );
    const evaluation = input.checkPermission
      ? this.evaluateRebacPermission(
          tenantId,
          input.tuples,
          input.namespaceRules,
          input.checkPermission,
          isolationAudit,
        )
      : null;

    const { zedToken, zedTokenDigestSha256 } = this.computeZedToken(
      tenantId,
      input.namespace,
      canonicalTuples,
      input.namespaceRules,
      topologicalOrder,
      isolationAudit,
    );

    const isDegraded = await this.resilience.isTenantDegraded(tenantId);
    const status: R26StateStatus = !isolationAudit.isolated
      ? 'FAILED'
      : isDegraded
        ? 'DEGRADED'
        : 'ACTIVE';
    const stage = !isolationAudit.isolated
      ? 'ISOLATION_BREACH_BLOCKED'
      : isDegraded
        ? 'DEGRADED_LOCAL_REBAC_SNAPSHOT'
        : 'REBAC_ISOLATION_VERIFIED';

    const payloadJson: Record<string, unknown> = {
      domain: OWNERSHIP_DOMAIN,
      policyName: input.policyName,
      namespace: input.namespace,
      zedToken,
      zedTokenDigestSha256,
      tuples: input.tuples,
      canonicalTuples,
      namespaceRules: input.namespaceRules,
      topologicalOrder,
      isolationAudit,
      evaluation,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(FEATURE_CODE, {
        requestPayload: { ...input },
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
      source: EVENT_SOURCE,
      subject: `${tenantId}/${record.id}`,
      data: {
        id: record.id,
        domain: OWNERSHIP_DOMAIN,
        status: record.status,
        replayed,
        zedToken,
        zedTokenDigestSha256,
        auditChecksum: record.auditChecksum,
        isolationCode: isolationAudit.code,
        isolationSeverity: isolationAudit.severity,
        breachCount: isolationAudit.breachCount,
        topologicalOrder,
      },
    });

    return {
      feature: FEATURE_CODE,
      domain: OWNERSHIP_DOMAIN,
      record,
      replayed,
      zedToken,
      zedTokenDigestSha256,
      canonicalTuples,
      topologicalOrder,
      isolationAudit,
      evaluation,
      cloudEvent,
      latencyMs,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R22 Authzed SpiceDB pool degraded; deterministic local ReBAC snapshot evaluation applied',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async listIsolationPolicies(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    await this.resilience.assertRateLimit(tenantId, 1);
    return this.store.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getIsolationPolicyById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    await this.resilience.assertRateLimit(tenantId, 1);
    return this.store.findById(FEATURE_CODE, tenantId, id);
  }

  public async updateIsolationPolicy(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateRebacIsolationInput,
  ): Promise<F09OperationResponse> {
    const startedAt = performance.now();
    await this.resilience.assertRateLimit(tenantId, 1);

    const existing = await this.store.findById(FEATURE_CODE, tenantId, id);
    const existingPayload = (existing?.payloadJson ?? {}) as Record<
      string,
      unknown
    >;

    const namespace =
      input.namespace ??
      (existingPayload.namespace as string | undefined) ??
      'default';
    const tuples =
      input.tuples ??
      (existingPayload.tuples as RebacTupleInput[] | undefined) ??
      [];
    const namespaceRules =
      input.namespaceRules ??
      (existingPayload.namespaceRules as
        | RebacNamespaceRuleInput[]
        | undefined) ??
      [];

    const topologicalOrder = this.validateInheritanceGraph(
      tuples,
      namespaceRules,
    );
    const canonicalTuples = tuples.map((tuple) =>
      this.formatCanonicalTuple(tuple),
    );
    const isolationAudit = this.auditTenantIsolation(
      tenantId,
      tuples,
      namespaceRules,
      input.checkPermission,
    );
    const evaluation = input.checkPermission
      ? this.evaluateRebacPermission(
          tenantId,
          tuples,
          namespaceRules,
          input.checkPermission,
          isolationAudit,
        )
      : null;

    const { zedToken, zedTokenDigestSha256 } = this.computeZedToken(
      tenantId,
      namespace,
      canonicalTuples,
      namespaceRules,
      topologicalOrder,
      isolationAudit,
    );

    const isDegraded = await this.resilience.isTenantDegraded(tenantId);
    const nextStatus: R26StateStatus | undefined = !isolationAudit.isolated
      ? 'FAILED'
      : input.status;

    const updated = await this.store.updateOptimistic(FEATURE_CODE, {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payloadJson: {
        ...existingPayload,
        domain: OWNERSHIP_DOMAIN,
        ...(input.policyName ? { policyName: input.policyName } : {}),
        namespace,
        zedToken,
        zedTokenDigestSha256,
        tuples,
        canonicalTuples,
        namespaceRules,
        topologicalOrder,
        isolationAudit,
        evaluation,
        degradedFallbackUsed: isDegraded,
      },
      stage: !isolationAudit.isolated
        ? 'ISOLATION_BREACH_BLOCKED'
        : 'REBAC_ISOLATION_UPDATED',
      unitsConsumed: 1,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    return {
      feature: FEATURE_CODE,
      domain: OWNERSHIP_DOMAIN,
      record: updated,
      replayed: false,
      zedToken,
      zedTokenDigestSha256,
      canonicalTuples,
      topologicalOrder,
      isolationAudit,
      evaluation,
      cloudEvent: buildCloudEvent({
        eventType: EVENT_TYPE,
        source: EVENT_SOURCE,
        subject: `${tenantId}/${updated.id}`,
        data: {
          id: updated.id,
          domain: OWNERSHIP_DOMAIN,
          version: updated.version,
          zedToken,
          zedTokenDigestSha256,
          auditChecksum: updated.auditChecksum,
          isolationCode: isolationAudit.code,
          isolationSeverity: isolationAudit.severity,
        },
      }),
      latencyMs,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R22 Authzed SpiceDB pool degraded; deterministic local ReBAC snapshot update applied',
              startedAt,
            ),
          }
        : {}),
    };
  }

  async enforce(
    tenantId: string,
    actorId: string,
    id: string,
    check: CheckRebacPermissionInput | undefined,
    expectedVersion: number,
  ) {
    const record = await this.getIsolationPolicyById(tenantId, id);
    if (
      !record ||
      record.status !== 'ACTIVE' ||
      record.version !== expectedVersion ||
      (await this.resilience.isTenantDegraded(tenantId))
    ) {
      throw new BadRequestException('Current active policy required');
    }
    const policy = record.payloadJson as unknown as CreateRebacIsolationInput;
    const audit = this.auditTenantIsolation(
      tenantId,
      policy.tuples,
      policy.namespaceRules,
      check,
    );
    if (!audit.isolated) {
      throw new BadRequestException('Workspace mismatch');
    }
    const scope = scopedId(tenantId, id + '-' + record.version);
    if (!check) {
      const token = await publishRelationships(scope, policy.tuples);
      return { version: record.version, zedToken: token };
    }
    const subject = { ...check, subjectType: 'user', subjectId: actorId };
    const local = this.evaluateRebacPermission(
      tenantId,
      policy.tuples,
      policy.namespaceRules,
      subject,
      audit,
    );
    if (!local.allowed) {
      return { allowed: false };
    }
    const query = relationship(scope, subject);
    const result = await spice(
      'permissions/check',
      {
        consistency: { fullyConsistent: true },
        resource: query.resource,
        subject: query.subject,
        permission: query.relation,
      },
      decision,
    );
    const latest = await this.getIsolationPolicyById(tenantId, id);
    return {
      allowed:
        latest?.version === expectedVersion &&
        result.permissionship === 'PERMISSIONSHIP_HAS_PERMISSION',
      zedToken: result.checkedAt.token,
    };
  }
  public async deleteIsolationPolicy(
    tenantId: string,
    actorId: string,
    id: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    await this.resilience.assertRateLimit(tenantId, 1);
    return this.store.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    await this.resilience.assertRateLimit(tenantId, 1);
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
          domain: OWNERSHIP_DOMAIN,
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
    return this.store.getUsageSummary(FEATURE_CODE, tenantId);
  }

  private formatCanonicalTuple(tuple: RebacTupleInput): string {
    const subjectPart = tuple.subjectRelation
      ? `${tuple.subjectType}:${tuple.subjectId}#${tuple.subjectRelation}`
      : `${tuple.subjectType}:${tuple.subjectId}`;
    return `${tuple.objectType}:${tuple.objectId}#${tuple.relation}@${subjectPart}`;
  }

  private validateInheritanceGraph(
    tuples: readonly RebacTupleInput[],
    namespaceRules: readonly RebacNamespaceRuleInput[],
  ): string[] {
    for (const t of tuples) {
      if (
        [
          t.objectType,
          t.objectId,
          t.relation,
          t.subjectType,
          t.subjectId,
          t.subjectRelation ?? 'none',
        ].some((x) => !/^[a-zA-Z0-9_.-]+$/.test(x))
      ) {
        throw new BadRequestException('Invalid tuple identifier');
      }
    }
    const nodeSet = new Set<string>();
    const edges: { from: string; to: string }[] = [];

    for (const tuple of tuples) {
      const objectKey = `${tuple.objectType}:${tuple.objectId}#${tuple.relation}`;
      nodeSet.add(objectKey);
      if (tuple.subjectRelation) {
        const usersetKey = `${tuple.subjectType}:${tuple.subjectId}#${tuple.subjectRelation}`;
        nodeSet.add(usersetKey);
        edges.push({ from: usersetKey, to: objectKey });
      }
    }

    for (const rule of namespaceRules) {
      nodeSet.add(rule.from);
      nodeSet.add(rule.to);
      edges.push({ from: rule.from, to: rule.to });
    }

    const dagCheck = validateDagAcyclic(Array.from(nodeSet), edges);
    if (!dagCheck.valid) {
      throw new BadRequestException({
        code: 'CYCLIC_REBAC_INHERITANCE',
        message: `Cyclic ReBAC permission inheritance graph detected: ${dagCheck.cycleNodes.join(', ')}`,
        cycleNodes: dagCheck.cycleNodes,
      });
    }

    return dagCheck.topologicalOrder;
  }

  private auditTenantIsolation(
    tenantId: string,
    tuples: readonly RebacTupleInput[],
    namespaceRules: readonly RebacNamespaceRuleInput[],
    checkPermission?: CheckRebacPermissionInput,
  ): F09IsolationAuditResult {
    const incidents: F09IsolationIncident[] = [];

    for (const tuple of tuples) {
      const canonical = this.formatCanonicalTuple(tuple);
      if (tuple.tenantId !== tenantId) {
        incidents.push({
          code: 'ISOLATION_BREACH_BLOCKED',
          severity: 'CRITICAL',
          domain: OWNERSHIP_DOMAIN,
          category: 'TUPLE_TENANT_MISMATCH',
          authenticatedTenantId: tenantId,
          observedTenantId: tuple.tenantId,
          target: canonical,
        });
      }
      if (tuple.subjectTenantId && tuple.subjectTenantId !== tenantId) {
        incidents.push({
          code: 'ISOLATION_BREACH_BLOCKED',
          severity: 'CRITICAL',
          domain: OWNERSHIP_DOMAIN,
          category: 'SUBJECT_TENANT_LEAKAGE',
          authenticatedTenantId: tenantId,
          observedTenantId: tuple.subjectTenantId,
          target: canonical,
        });
      }
    }

    for (const rule of namespaceRules) {
      if (rule.tenantId !== tenantId) {
        incidents.push({
          code: 'ISOLATION_BREACH_BLOCKED',
          severity: 'CRITICAL',
          domain: OWNERSHIP_DOMAIN,
          category: 'NAMESPACE_RULE_TENANT_MISMATCH',
          authenticatedTenantId: tenantId,
          observedTenantId: rule.tenantId,
          target: `${rule.from}->${rule.to}`,
        });
      }
    }

    if (
      checkPermission?.subjectTenantId &&
      checkPermission.subjectTenantId !== tenantId
    ) {
      incidents.push({
        code: 'ISOLATION_BREACH_BLOCKED',
        severity: 'CRITICAL',
        domain: OWNERSHIP_DOMAIN,
        category: 'CHECK_SUBJECT_TENANT_LEAKAGE',
        authenticatedTenantId: tenantId,
        observedTenantId: checkPermission.subjectTenantId,
        target: `${checkPermission.objectType}:${checkPermission.objectId}#${checkPermission.relation}@${checkPermission.subjectType}:${checkPermission.subjectId}`,
      });
    }

    const isolated = incidents.length === 0;
    return {
      isolated,
      code: isolated ? 'ISOLATION_VERIFIED' : 'ISOLATION_BREACH_BLOCKED',
      severity: isolated ? 'NONE' : 'CRITICAL',
      failClosed: !isolated,
      breachCount: incidents.length,
      incidents,
    };
  }

  private evaluateRebacPermission(
    tenantId: string,
    tuples: readonly RebacTupleInput[],
    namespaceRules: readonly RebacNamespaceRuleInput[],
    check: CheckRebacPermissionInput,
    isolationAudit: F09IsolationAuditResult,
  ): F09PermissionEvaluation {
    if (
      [
        check.objectType,
        check.objectId,
        check.subjectType,
        check.subjectId,
        check.relation,
      ].some((x) => !/^[a-zA-Z0-9_.-]+$/.test(x))
    ) {
      throw new BadRequestException('Invalid permission identifier');
    }
    const objectKey = `${check.objectType}:${check.objectId}#${check.relation}`;
    const subjectKey = `${check.subjectType}:${check.subjectId}`;

    // Fail-closed whenever any cross-tenant isolation breach is detected
    if (!isolationAudit.isolated) {
      return {
        allowed: false,
        decision: 'DENY',
        reason: 'ISOLATION_BREACH_BLOCKED',
        objectKey,
        subjectKey,
        transitiveHops: 0,
        derivationPath: [],
      };
    }

    const adjacency = new Map<string, string[]>();
    const addEdge = (from: string, to: string): void => {
      const list = adjacency.get(from);
      if (list) {
        list.push(to);
      } else {
        adjacency.set(from, [to]);
      }
    };

    for (const rule of namespaceRules) {
      if (rule.tenantId === tenantId) {
        addEdge(rule.from, rule.to);
      }
    }

    const directSeeds: string[] = [];
    for (const tuple of tuples) {
      if (tuple.tenantId !== tenantId) {
        continue;
      }
      const tupleObjectKey = `${tuple.objectType}:${tuple.objectId}#${tuple.relation}`;
      if (tuple.subjectRelation) {
        const usersetKey = `${tuple.subjectType}:${tuple.subjectId}#${tuple.subjectRelation}`;
        addEdge(usersetKey, tupleObjectKey);
      } else if (`${tuple.subjectType}:${tuple.subjectId}` === subjectKey) {
        directSeeds.push(tupleObjectKey);
      }
    }

    const visited = new Set<string>();
    const queue: { node: string; path: string[] }[] = [];

    for (const seed of directSeeds) {
      if (seed === objectKey) {
        return {
          allowed: true,
          decision: 'ALLOW',
          reason: 'DIRECT_TUPLE_MATCH',
          objectKey,
          subjectKey,
          transitiveHops: 0,
          derivationPath: [seed],
        };
      }
      if (!visited.has(seed)) {
        visited.add(seed);
        queue.push({ node: seed, path: [seed] });
      }
    }

    while (queue.length > 0) {
      const current = queue.shift() as { node: string; path: string[] };
      const neighbors = adjacency.get(current.node) ?? [];
      for (const next of neighbors) {
        const nextPath = [...current.path, next];
        if (next === objectKey) {
          return {
            allowed: true,
            decision: 'ALLOW',
            reason: 'TRANSITIVE_INHERITANCE_MATCH',
            objectKey,
            subjectKey,
            transitiveHops: nextPath.length - 1,
            derivationPath: nextPath,
          };
        }
        if (!visited.has(next)) {
          visited.add(next);
          queue.push({ node: next, path: nextPath });
        }
      }
    }

    return {
      allowed: false,
      decision: 'DENY',
      reason: 'NO_VALID_RELATION_PATH',
      objectKey,
      subjectKey,
      transitiveHops: 0,
      derivationPath: [],
    };
  }

  private computeZedToken(
    tenantId: string,
    namespace: string,
    canonicalTuples: readonly string[],
    namespaceRules: readonly RebacNamespaceRuleInput[],
    topologicalOrder: readonly string[],
    isolationAudit: F09IsolationAuditResult,
  ): { zedToken: string; zedTokenDigestSha256: string } {
    const zedTokenDigestSha256 = computeSha256AuditChecksum({
      feature: FEATURE_CODE,
      domain: OWNERSHIP_DOMAIN,
      tenantId,
      namespace,
      tuples: [...canonicalTuples].sort(),
      namespaceRules,
      topologicalOrder,
      isolationCode: isolationAudit.code,
      breachCount: isolationAudit.breachCount,
    });
    return {
      zedToken: `snapshot_v1_${zedTokenDigestSha256}`,
      zedTokenDigestSha256,
    };
  }
}
