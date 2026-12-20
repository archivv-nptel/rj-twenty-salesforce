import { Injectable, NotFoundException, HttpException } from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeSha256AuditChecksum,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateHybridSearchInput,
  type F06CandidateDocument,
  type F06FilterPredicate,
  type UpdateHybridSearchInput,
} from 'src/engine/core-modules/r26-prod/batch2/f06-hybrid-search/f06-hybrid-search.schema';
import { TypeOrmR26Batch2StateRepository } from 'src/engine/core-modules/r26-prod/batch2/repositories/r26-batch2-state.repository';

export const F06_EVENT_TYPE =
  'com.meridian.r26.r24_sub_second_hybrid_crm_search.v1';

export interface F06QueryPlan {
  strategy: 'PREDICATE_PUSHDOWN_BITMAP_RRF' | 'FULL_SCAN_RRF';
  pushedFilters: F06FilterPredicate[];
  estimatedCostUnits: number;
  rebacAllowedCount: number;
  rrfK: number;
}

export interface F06RankedHit {
  recordId: string;
  objectType: F06CandidateDocument['objectType'];
  title: string;
  bm25Rank: number;
  vectorRank: number;
  rrfScore: number;
  rebacBitIndex: number;
}

export interface F06ExecutionResult {
  feature: 'R26-F06';
  replayed: boolean;
  record: R26StateRow;
  queryPlan: F06QueryPlan;
  hits: F06RankedHit[];
  filteredOutByRebac: number;
  filteredOutByPredicate: number;
  indexDigestSha256: string;
  latencyMs: number;
  withinSlo: boolean;
  degradedFallback: R26Ses2FallbackEnvelope | null;
  cloudEvent: R26CloudEvent;
}

/**
 * R26-F06: R24 Sub-Second Hybrid CRM Search.
 * - Cost-based query planner ordering filter predicates by lowest selectivity first (predicate pushdown)
 * - R22 ReBAC pre-filter bitmap intersection (zero unauthorized leakage before ranking)
 * - Reciprocal Rank Fusion (RRF): score = 1/(k + bm25Rank) + 1/(k + vectorRank)
 * - Live TypeORM persistence via TypeOrmR26Batch2StateRepository (zero in-memory domain stores)
 */
@Injectable()
export class R26F06HybridSearchService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(private readonly stateRepo: TypeOrmR26Batch2StateRepository) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: 'R26-F06',
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public planAndExecuteHybridSearch(input: {
    objectTypes: readonly F06CandidateDocument['objectType'][];
    filters: readonly F06FilterPredicate[];
    allowedRebacBits: readonly number[];
    candidates: readonly F06CandidateDocument[];
    rrfK: number;
    topK: number;
  }): {
    queryPlan: F06QueryPlan;
    hits: F06RankedHit[];
    filteredOutByRebac: number;
    filteredOutByPredicate: number;
    indexDigestSha256: string;
  } {
    // 1. Cost-based query planner: sort predicates ascending by estimatedSelectivity for pushdown
    const pushedFilters = [...input.filters].sort(
      (a, b) => a.estimatedSelectivity - b.estimatedSelectivity,
    );
    const cumulativeSelectivity = pushedFilters.reduce(
      (acc, f) => acc * f.estimatedSelectivity,
      1,
    );
    const estimatedCostUnits = Number(
      (
        input.candidates.length * cumulativeSelectivity +
        pushedFilters.length * 1.5
      ).toFixed(3),
    );
    const strategy =
      pushedFilters.length > 0 || input.allowedRebacBits.length > 0
        ? 'PREDICATE_PUSHDOWN_BITMAP_RRF'
        : 'FULL_SCAN_RRF';

    // 2. R22 Pre-Filter Bitmap Intersection (fail-closed: only allowed bits pass)
    const rebacBitmap = new Set<number>(input.allowedRebacBits);
    const allowedObjectTypes = new Set(input.objectTypes);

    let filteredOutByRebac = 0;
    let filteredOutByPredicate = 0;
    const eligible: F06CandidateDocument[] = [];

    for (const candidate of input.candidates) {
      if (!rebacBitmap.has(candidate.rebacBitIndex)) {
        filteredOutByRebac += 1;
        continue;
      }
      if (!allowedObjectTypes.has(candidate.objectType)) {
        filteredOutByPredicate += 1;
        continue;
      }
      if (!this.matchesAllPredicates(candidate, pushedFilters)) {
        filteredOutByPredicate += 1;
        continue;
      }
      eligible.push(candidate);
    }

    // 3. Reciprocal Rank Fusion (RRF) over BM25 + Vector ranks
    const byBm25 = [...eligible].sort(
      (a, b) =>
        b.bm25Score - a.bm25Score || a.recordId.localeCompare(b.recordId),
    );
    const byVector = [...eligible].sort(
      (a, b) =>
        b.vectorScore - a.vectorScore || a.recordId.localeCompare(b.recordId),
    );

    const bm25RankMap = new Map<string, number>();
    byBm25.forEach((doc, idx) => bm25RankMap.set(doc.recordId, idx + 1));

    const vectorRankMap = new Map<string, number>();
    byVector.forEach((doc, idx) => vectorRankMap.set(doc.recordId, idx + 1));

    const hits: F06RankedHit[] = eligible
      .map((doc) => {
        const bm25Rank = bm25RankMap.get(doc.recordId) ?? eligible.length;
        const vectorRank = vectorRankMap.get(doc.recordId) ?? eligible.length;
        const rrfScore = Number(
          (1 / (input.rrfK + bm25Rank) + 1 / (input.rrfK + vectorRank)).toFixed(
            6,
          ),
        );
        return {
          recordId: doc.recordId,
          objectType: doc.objectType,
          title: doc.title,
          bm25Rank,
          vectorRank,
          rrfScore,
          rebacBitIndex: doc.rebacBitIndex,
        };
      })
      .sort(
        (a, b) =>
          b.rrfScore - a.rrfScore || a.recordId.localeCompare(b.recordId),
      )
      .slice(0, input.topK);

    const indexDigestSha256 = computeSha256AuditChecksum({
      strategy,
      pushedFilters,
      hitIds: hits.map((h) => h.recordId),
      rebacAllowedCount: rebacBitmap.size,
    });

    return {
      queryPlan: {
        strategy,
        pushedFilters,
        estimatedCostUnits,
        rebacAllowedCount: rebacBitmap.size,
        rrfK: input.rrfK,
      },
      hits,
      filteredOutByRebac,
      filteredOutByPredicate,
      indexDigestSha256,
    };
  }

  private matchesAllPredicates(
    doc: F06CandidateDocument,
    predicates: readonly F06FilterPredicate[],
  ): boolean {
    for (const pred of predicates) {
      const actual = doc.attributes[pred.field];
      if (actual === undefined) {
        return false;
      }
      switch (pred.operator) {
        case 'eq':
          if (actual !== pred.value) return false;
          break;
        case 'in':
          if (
            !Array.isArray(pred.value) ||
            !pred.value.includes(String(actual))
          ) {
            return false;
          }
          break;
        case 'gte':
          if (
            typeof actual !== 'number' ||
            typeof pred.value !== 'number' ||
            actual < pred.value
          ) {
            return false;
          }
          break;
        case 'lte':
          if (
            typeof actual !== 'number' ||
            typeof pred.value !== 'number' ||
            actual > pred.value
          ) {
            return false;
          }
          break;
        case 'prefix':
          if (
            typeof actual !== 'string' ||
            typeof pred.value !== 'string' ||
            !actual.toLowerCase().startsWith(pred.value.toLowerCase())
          ) {
            return false;
          }
          break;
      }
    }
    return true;
  }

  public async executeHybridSearch(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateHybridSearchInput,
  ): Promise<F06ExecutionResult> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const degradedFallback = isDegraded
      ? buildSes2FallbackEnvelope(
          'Vector ANN index degraded; falling back to BM25 + R22 bitmap lexical search',
          startedAt,
        )
      : null;

    // When degraded, zero out vector weights to simulate deterministic lexical-only fallback
    const effectiveCandidates = isDegraded
      ? input.candidates.map((c) => ({ ...c, vectorScore: 0 }))
      : input.candidates;

    const planned = this.planAndExecuteHybridSearch({
      objectTypes: input.objectTypes,
      filters: input.filters,
      allowedRebacBits: input.allowedRebacBits,
      candidates: effectiveCandidates,
      rrfK: input.rrfK,
      topK: input.topK,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    const withinSlo = latencyMs <= input.sloBudgetMs;

    const payloadJson: Record<string, unknown> = {
      queryText: input.queryText,
      objectTypes: input.objectTypes,
      filters: input.filters,
      rrfK: input.rrfK,
      topK: input.topK,
      sloBudgetMs: input.sloBudgetMs,
      allowedRebacBits: input.allowedRebacBits,
      candidates: input.candidates,
      queryPlan: planned.queryPlan,
      hits: planned.hits,
      filteredOutByRebac: planned.filteredOutByRebac,
      filteredOutByPredicate: planned.filteredOutByPredicate,
      indexDigestSha256: planned.indexDigestSha256,
      latencyMs,
      withinSlo,
      degradedFallback,
    };

    let upsert: Awaited<ReturnType<typeof this.stateRepo.createIdempotent>>;
    try {
      upsert = await this.stateRepo.createIdempotent('R26-F06', {
        tenantId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        actorId,
        stage: isDegraded ? 'DEGRADED_LEXICAL_FALLBACK' : 'HYBRID_RRF_RANKED',
        unitsConsumed: Math.max(1, Math.ceil(input.candidates.length / 25)),
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    this.resilience.recordSuccess(tenantId);

    const cloudEvent = buildCloudEvent({
      eventType: F06_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26/f06`,
      subject: upsert.record.id,
      data: {
        tenantId,
        recordId: upsert.record.id,
        replayed: upsert.replayed,
        hitCount: planned.hits.length,
        filteredOutByRebac: planned.filteredOutByRebac,
        indexDigestSha256: planned.indexDigestSha256,
        latencyMs,
      },
    });

    return {
      feature: 'R26-F06',
      replayed: upsert.replayed,
      record: upsert.record,
      queryPlan: planned.queryPlan,
      hits: planned.hits,
      filteredOutByRebac: planned.filteredOutByRebac,
      filteredOutByPredicate: planned.filteredOutByPredicate,
      indexDigestSha256: planned.indexDigestSha256,
      latencyMs,
      withinSlo,
      degradedFallback,
      cloudEvent,
    };
  }

  public async listSearches(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.listByTenant('R26-F06', tenantId, limit);
  }

  public async getSearchById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.findById('R26-F06', tenantId, id);
  }

  public async updateSearch(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateHybridSearchInput,
  ): Promise<{ feature: 'R26-F06'; record: R26StateRow; latencyMs: number }> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const existing = await this.stateRepo.findById('R26-F06', tenantId, id);
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F06 search ${id} not found`,
      });
    }

    const prev = existing.payloadJson;
    const nextObjectTypes =
      (prev.objectTypes as F06CandidateDocument['objectType'][]) ?? ['account'];
    const nextFilters =
      input.filters ?? (prev.filters as F06FilterPredicate[]) ?? [];
    const nextAllowedBits =
      input.allowedRebacBits ?? (prev.allowedRebacBits as number[]) ?? [];
    const nextCandidates =
      input.candidates ?? (prev.candidates as F06CandidateDocument[]) ?? [];
    const nextRrfK =
      input.rrfK ?? (typeof prev.rrfK === 'number' ? prev.rrfK : 60);
    const nextTopK =
      input.topK ?? (typeof prev.topK === 'number' ? prev.topK : 20);

    const replanned = this.planAndExecuteHybridSearch({
      objectTypes: nextObjectTypes,
      filters: nextFilters,
      allowedRebacBits: nextAllowedBits,
      candidates: nextCandidates,
      rrfK: nextRrfK,
      topK: nextTopK,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    const updated = await this.stateRepo.updateOptimistic('R26-F06', {
      tenantId,
      id,
      expectedVersion: input.expectedVersion,
      status: input.status,
      actorId,
      stage: 'HYBRID_RRF_REINDEXED',
      unitsConsumed: 1,
      payloadJson: {
        ...prev,
        queryText: input.queryText ?? prev.queryText,
        filters: nextFilters,
        allowedRebacBits: nextAllowedBits,
        candidates: nextCandidates,
        rrfK: nextRrfK,
        topK: nextTopK,
        queryPlan: replanned.queryPlan,
        hits: replanned.hits,
        filteredOutByRebac: replanned.filteredOutByRebac,
        filteredOutByPredicate: replanned.filteredOutByPredicate,
        indexDigestSha256: replanned.indexDigestSha256,
        latencyMs,
      },
    });

    return { feature: 'R26-F06', record: updated, latencyMs };
  }

  public async deleteSearch(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.deleteCascading('R26-F06', tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.getUsageSummary('R26-F06', tenantId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    const record = await this.stateRepo.findById('R26-F06', tenantId, id);
    if (!record) {
      return null;
    }
    const checkpoints = await this.stateRepo.listCheckpoints(
      'R26-F06',
      tenantId,
      id,
    );
    const frames: {
      id: string;
      event: string;
      data: Record<string, unknown>;
    }[] = checkpoints.map((ckpt) => ({
      id: `${id}:${ckpt.sequenceNo}`,
      event: 'r26.f06.checkpoint',
      data: {
        feature: 'R26-F06',
        recordId: id,
        sequenceNo: ckpt.sequenceNo,
        stage: ckpt.stage,
        digestSha256: ckpt.digestSha256,
      },
    }));
    frames.push({
      id: `${id}:complete`,
      event: 'r26.f06.complete',
      data: {
        feature: 'R26-F06',
        recordId: id,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    });
    return formatSseStream(frames);
  }
}
