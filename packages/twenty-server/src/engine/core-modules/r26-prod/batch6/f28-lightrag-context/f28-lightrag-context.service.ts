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
  F28_EVENT_TYPE,
  F28_HOP_DECAY,
  F28_TWO_HOP_SLA_MS,
  type CreateLightRagGraphInput,
  type LightRagEdge,
  type LightRagEntity,
  type QueryLightRagContextInput,
  type UpdateLightRagGraphInput,
} from 'src/engine/core-modules/r26-prod/batch6/f28-lightrag-context/f28-lightrag-context.schema';
import { TypeOrmR26Batch6StateRepository } from 'src/engine/core-modules/r26-prod/batch6/repositories/r26-batch6-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F28' as const;

export type DagValidationResult = {
  valid: true;
  nodeCount: number;
  edgeCount: number;
  topologicalOrder: string[];
};

export type EnrichedContextNode = {
  entityId: string;
  label: string;
  entityType: string;
  description: string;
  hop: 0 | 1 | 2;
  hopDecay: number;
  lexicalScore: number;
  hybridScore: number;
  path: string[];
};

export type TwoHopHybridQueryResult = {
  queryText: string;
  seedEntityIds: string[];
  results: EnrichedContextNode[];
  visitedCount: number;
  traversedEdgeCount: number;
  subgraphDigestSha256: string;
  queryLatencyMs: number;
  slaBudgetMs: number;
  slaMet: boolean;
};

function tokenizeText(text: string): string[] {
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim();
  if (normalized.length === 0) {
    return [];
  }
  return normalized.split(/\s+/).filter((token) => token.length > 0);
}

function computeLexicalOverlapScore(
  queryTokens: readonly string[],
  entity: LightRagEntity,
): number {
  if (queryTokens.length === 0) {
    return 0;
  }
  const uniqueQuery = new Set(queryTokens);
  const entityTokens = new Set(
    tokenizeText(
      `${entity.id} ${entity.label} ${entity.entityType} ${entity.description}`,
    ),
  );
  let matches = 0;
  for (const token of uniqueQuery) {
    if (entityTokens.has(token)) {
      matches += 1;
    }
  }
  return Number((matches / uniqueQuery.size).toFixed(4));
}

function getHopDecay(hop: 0 | 1 | 2): number {
  return F28_HOP_DECAY[hop];
}

export function validateProvenanceDag(
  nodes: readonly Pick<LightRagEntity, 'id'>[],
  edges: readonly LightRagEdge[],
): DagValidationResult {
  const nodeIds = new Set<string>();
  const adjacency = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const node of nodes) {
    if (!nodeIds.has(node.id)) {
      nodeIds.add(node.id);
      adjacency.set(node.id, []);
      inDegree.set(node.id, 0);
    }
  }

  for (const edge of edges) {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
      throw new BadRequestException({
        code: 'INVALID_EDGE_REFERENCE',
        message: `Edge ${edge.from} -> ${edge.to} references an unknown entity`,
      });
    }
    if (edge.from === edge.to) {
      throw new BadRequestException({
        code: 'GRAPH_CYCLE_DETECTED',
        message: `Self-cycle detected on node '${edge.from}'`,
        cycleNodes: [edge.from],
      });
    }
    adjacency.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  // Kahn's topological sort algorithm for cycle detection
  const queue: string[] = [];
  for (const [id, degree] of inDegree.entries()) {
    if (degree === 0) {
      queue.push(id);
    }
  }
  queue.sort();

  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    topologicalOrder.push(current);
    const neighbors = adjacency.get(current) ?? [];
    for (const next of neighbors) {
      const nextDegree = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDegree);
      if (nextDegree === 0) {
        queue.push(next);
      }
    }
  }

  if (topologicalOrder.length !== nodeIds.size) {
    const cycleNodes = Array.from(inDegree.entries())
      .filter(([, degree]) => degree > 0)
      .map(([id]) => id)
      .sort();
    throw new BadRequestException({
      code: 'GRAPH_CYCLE_DETECTED',
      message: `Directed cycle detected in provenance graph (${cycleNodes.join(', ')})`,
      cycleNodes,
    });
  }

  return {
    valid: true,
    nodeCount: nodeIds.size,
    edgeCount: edges.length,
    topologicalOrder,
  };
}

export function mergeGraphEntitiesAndEdges(
  existingEntities: readonly LightRagEntity[],
  existingEdges: readonly LightRagEdge[],
  incomingEntities: readonly LightRagEntity[],
  incomingEdges: readonly LightRagEdge[],
): { entities: LightRagEntity[]; edges: LightRagEdge[] } {
  const entityMap = new Map<string, LightRagEntity>();
  for (const entity of existingEntities) {
    entityMap.set(entity.id, entity);
  }
  for (const entity of incomingEntities) {
    entityMap.set(entity.id, entity);
  }

  const edgeMap = new Map<string, LightRagEdge>();
  for (const edge of existingEdges) {
    edgeMap.set(`${edge.from}::${edge.to}::${edge.relation}`, edge);
  }
  for (const edge of incomingEdges) {
    edgeMap.set(`${edge.from}::${edge.to}::${edge.relation}`, edge);
  }

  return {
    entities: Array.from(entityMap.values()).sort((a, b) =>
      a.id.localeCompare(b.id),
    ),
    edges: Array.from(edgeMap.values()).sort((a, b) =>
      `${a.from}:${a.to}:${a.relation}`.localeCompare(
        `${b.from}:${b.to}:${b.relation}`,
      ),
    ),
  };
}

export function executeTwoHopHybridQuery(
  entities: readonly LightRagEntity[],
  edges: readonly LightRagEdge[],
  queryText: string,
  seedEntityIds: readonly string[],
  maxResults = 10,
  slaBudgetMs = F28_TWO_HOP_SLA_MS,
): TwoHopHybridQueryResult {
  const startMs = performance.now();
  const entityById = new Map<string, LightRagEntity>();
  const undirectedAdj = new Map<string, string[]>();

  for (const entity of entities) {
    entityById.set(entity.id, entity);
    if (!undirectedAdj.has(entity.id)) {
      undirectedAdj.set(entity.id, []);
    }
  }

  for (const edge of edges) {
    if (entityById.has(edge.from) && entityById.has(edge.to)) {
      undirectedAdj.get(edge.from)?.push(edge.to);
      undirectedAdj.get(edge.to)?.push(edge.from);
    }
  }

  const visited = new Map<string, { hop: 0 | 1 | 2; path: string[] }>();
  const queue: Array<{ id: string; hop: 0 | 1 | 2; path: string[] }> = [];
  const validSeeds: string[] = [];

  for (const seedId of seedEntityIds) {
    if (entityById.has(seedId) && !visited.has(seedId)) {
      validSeeds.push(seedId);
      const entry = { hop: 0 as const, path: [seedId] };
      visited.set(seedId, entry);
      queue.push({ id: seedId, hop: 0, path: [seedId] });
    }
  }

  let traversedEdgeCount = 0;
  const subgraphEdgeKeys = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift() as {
      id: string;
      hop: 0 | 1 | 2;
      path: string[];
    };
    if (current.hop >= 2) {
      continue;
    }
    const nextHop = (current.hop + 1) as 1 | 2;
    const neighbors = [...(undirectedAdj.get(current.id) ?? [])].sort();
    for (const neighborId of neighbors) {
      traversedEdgeCount += 1;
      const edgeKey =
        current.id < neighborId
          ? `${current.id}<->${neighborId}`
          : `${neighborId}<->${current.id}`;
      subgraphEdgeKeys.add(edgeKey);
      if (!visited.has(neighborId)) {
        const nextPath = [...current.path, neighborId];
        visited.set(neighborId, { hop: nextHop, path: nextPath });
        queue.push({ id: neighborId, hop: nextHop, path: nextPath });
      }
    }
  }

  const queryTokens = tokenizeText(queryText);
  const scored: EnrichedContextNode[] = [];

  for (const [entityId, visit] of visited.entries()) {
    const entity = entityById.get(entityId);
    if (!entity) {
      continue;
    }
    const hopDecay = getHopDecay(visit.hop);
    const lexicalScore = computeLexicalOverlapScore(queryTokens, entity);
    // Combine hop decay (structural proximity) with lexical overlap score
    const hybridScore = Number(
      (hopDecay * 0.5 + lexicalScore * 0.5).toFixed(4),
    );
    scored.push({
      entityId: entity.id,
      label: entity.label,
      entityType: entity.entityType,
      description: entity.description,
      hop: visit.hop,
      hopDecay,
      lexicalScore,
      hybridScore,
      path: visit.path,
    });
  }

  scored.sort((a, b) => {
    if (b.hybridScore !== a.hybridScore) {
      return b.hybridScore - a.hybridScore;
    }
    if (a.hop !== b.hop) {
      return a.hop - b.hop;
    }
    return a.entityId.localeCompare(b.entityId);
  });

  const ranked = scored.slice(0, Math.max(1, maxResults));
  const sortedVisitedIds = Array.from(visited.keys()).sort();
  const sortedEdgeKeys = Array.from(subgraphEdgeKeys).sort();

  const subgraphDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        queryText,
        seeds: validSeeds,
        nodes: sortedVisitedIds,
        edges: sortedEdgeKeys,
      }),
      'utf8',
    )
    .digest('hex');

  const queryLatencyMs = Number((performance.now() - startMs).toFixed(4));

  return {
    queryText,
    seedEntityIds: validSeeds,
    results: ranked,
    visitedCount: visited.size,
    traversedEdgeCount,
    subgraphDigestSha256,
    queryLatencyMs,
    slaBudgetMs,
    slaMet: queryLatencyMs <= slaBudgetMs,
  };
}

@Injectable()
export class R26F28LightRagContextService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch6StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public async createGraph(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateLightRagGraphInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const dagValidation = validateProvenanceDag(input.entities, input.edges);

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const graphSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${input.graphKey}:${dagValidation.nodeCount}:${dagValidation.edgeCount}`,
    );

    const payloadJson: Record<string, unknown> = {
      graphKey: input.graphKey,
      description: input.description,
      entities: input.entities,
      edges: input.edges,
      slaBudgetMs: input.slaBudgetMs,
      topologicalOrder: dagValidation.topologicalOrder,
      graphSignatureHmac,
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
        stage: isDegraded ? 'DEGRADED_FALLBACK' : 'GRAPH_DAG_VALIDATED',
        unitsConsumed: 1,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F28_EVENT_TYPE,
      source: '/api/v2/r26/f28/lightrag-context',
      subject: result.record.id,
      data: {
        tenantId,
        graphKey: input.graphKey,
        nodeCount: dagValidation.nodeCount,
        edgeCount: dagValidation.edgeCount,
        replayed: result.replayed,
      },
    });

    const serverLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const response: Record<string, unknown> = {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      dagValidation,
      graphSignatureHmac,
      event,
      serverLatencyMs,
    };
    if (isDegraded) {
      response.fallback = buildSes2FallbackEnvelope(
        'R26-F28 serving graph creation in degraded mode (lex-only fallback ready)',
        startMs,
      );
    }
    return response;
  }

  public async queryContext(
    tenantId: string,
    input: QueryLightRagContextInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const record = await this.repository.findById(
      FEATURE_CODE,
      tenantId,
      input.graphId,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F28 graph ${input.graphId} not found`,
      });
    }

    const payload = record.payloadJson;
    const entities = (payload.entities as LightRagEntity[]) ?? [];
    const edges = (payload.edges as LightRagEdge[]) ?? [];
    const slaBudgetMs = Number(payload.slaBudgetMs ?? F28_TWO_HOP_SLA_MS);
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const effectiveEdges = isDegraded ? [] : edges;
    const queryResult = executeTwoHopHybridQuery(
      entities,
      effectiveEdges,
      input.queryText,
      input.seedEntityIds,
      input.maxResults,
      slaBudgetMs,
    );

    const response: Record<string, unknown> = {
      feature: FEATURE_CODE,
      graphId: record.id,
      version: record.version,
      queryResult,
    };
    if (isDegraded) {
      response.fallback = buildSes2FallbackEnvelope(
        'R26-F28 degraded mode returned seed-only lexical context without multi-hop traversal',
        startMs,
      );
    }
    return response;
  }

  public async getGraph(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F28 graph ${id} not found`,
      });
    }
    return record;
  }

  public async listGraphs(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async updateGraph(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateLightRagGraphInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getGraph(tenantId, id);
    const prev = existing.payloadJson;

    const prevEntities = (prev.entities as LightRagEntity[]) ?? [];
    const prevEdges = (prev.edges as LightRagEdge[]) ?? [];

    let nextEntities: LightRagEntity[];
    let nextEdges: LightRagEdge[];

    if (input.mergeMode === 'replace') {
      nextEntities = input.entities ?? prevEntities;
      nextEdges = input.edges ?? prevEdges;
    } else {
      const merged = mergeGraphEntitiesAndEdges(
        prevEntities,
        prevEdges,
        input.entities ?? [],
        input.edges ?? [],
      );
      nextEntities = merged.entities;
      nextEdges = merged.edges;
    }

    const dagValidation = validateProvenanceDag(nextEntities, nextEdges);
    const graphKey = String(prev.graphKey ?? '');
    const graphSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${graphKey}:${dagValidation.nodeCount}:${dagValidation.edgeCount}`,
    );

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: 'GRAPH_MERGED_DAG_VALIDATED',
      payloadJson: {
        ...prev,
        description: input.description ?? String(prev.description ?? ''),
        entities: nextEntities,
        edges: nextEdges,
        slaBudgetMs:
          input.slaBudgetMs ?? Number(prev.slaBudgetMs ?? F28_TWO_HOP_SLA_MS),
        topologicalOrder: dagValidation.topologicalOrder,
        graphSignatureHmac,
      },
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      dagValidation,
      event: buildCloudEvent({
        eventType: F28_EVENT_TYPE,
        source: '/api/v2/r26/f28/lightrag-context',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          nodeCount: dagValidation.nodeCount,
          edgeCount: dagValidation.edgeCount,
        },
      }),
    };
  }

  public async deleteGraph(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getGraph(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F28_EVENT_TYPE,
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
