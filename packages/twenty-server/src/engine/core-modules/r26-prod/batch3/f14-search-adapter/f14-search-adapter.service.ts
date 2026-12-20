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
  type CreateSearchAdapterRunInput,
  type F14IndexedDocument,
  type UpdateSearchAdapterRunInput,
} from 'src/engine/core-modules/r26-prod/batch3/f14-search-adapter/f14-search-adapter.schema';
import { TypeOrmR26Batch3StateRepository } from 'src/engine/core-modules/r26-prod/batch3/repositories/r26-batch3-state.repository';

export const F14_EVENT_TYPE =
  'com.meridian.r26.r24_hybrid_lexical_vector_search_adapter.v1';

export const F14_P95_SLA_MS = 45;

export interface F14Int8QuantizedVector {
  values: number[];
  scale: number;
  dimensions: number;
}

export interface F14SyncCheckpointWatermark {
  syncCursor: string;
  indexedCount: number;
  deletedCount: number;
  checkpointDigestSha256: string;
}

export interface F14RankedHit {
  recordId: string;
  objectType: F14IndexedDocument['objectType'];
  title: string;
  bm25Score: number;
  bm25Rank: number;
  quantizedCosineSimilarity: number;
  annRank: number | null;
  rrfScore: number;
  quantizedEmbeddingPreview: number[];
}

export interface F14ExecutionResult {
  feature: 'R26-F14';
  replayed: boolean;
  rankingMode: 'HYBRID_INT8_RRF' | 'LEXICAL_BM25_FALLBACK';
  record: R26StateRow;
  queryQuantized: F14Int8QuantizedVector;
  hits: F14RankedHit[];
  checkpoint: F14SyncCheckpointWatermark;
  latencyMs: number;
  p95SlaMs: number;
  withinSla: boolean;
  degradedFallback: R26Ses2FallbackEnvelope | null;
  cloudEvent: R26CloudEvent;
}

/**
 * Symmetric scalar int8 quantization of a float embedding vector into [-127, 127].
 */
export function quantizeToInt8(vec: readonly number[]): F14Int8QuantizedVector {
  if (vec.length === 0) {
    return { values: [], scale: 1, dimensions: 0 };
  }

  let maxAbs = 0;
  for (const val of vec) {
    const abs = Math.abs(val);
    if (abs > maxAbs) {
      maxAbs = abs;
    }
  }

  if (maxAbs === 0) {
    return {
      values: vec.map(() => 0),
      scale: 1,
      dimensions: vec.length,
    };
  }

  const scale = maxAbs / 127;
  const values = vec.map((val) =>
    Math.max(-127, Math.min(127, Math.round(val / scale))),
  );

  return {
    values,
    scale: Number(scale.toFixed(8)),
    dimensions: vec.length,
  };
}

/**
 * Cosine similarity computed directly over scalar int8-quantized vectors.
 */
export function computeQuantizedCosineSimilarity(
  a: readonly number[],
  b: readonly number[],
): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) {
    return 0;
  }

  let dot = 0;
  let normASq = 0;
  let normBSq = 0;
  for (let i = 0; i < len; i += 1) {
    const av = a[i];
    const bv = b[i];
    dot += av * bv;
    normASq += av * av;
    normBSq += bv * bv;
  }

  if (normASq === 0 || normBSq === 0) {
    return 0;
  }

  return Number((dot / (Math.sqrt(normASq) * Math.sqrt(normBSq))).toFixed(6));
}

/**
 * R26-F14: R24 Hybrid Lexical-Vector Search Adapter (OWN-07).
 * - Scalar int8 quantization of float embeddings + quantized cosine similarity scoring
 * - BM25 lexical score + quantized ANN vector rank fused via Reciprocal Rank Fusion (RRF)
 * - Incremental sync checkpoint watermark tracking (syncCursor, indexedCount, deletedCount, SHA-256 digest)
 * - Degraded-mode lexical-only BM25 fallback via SES-2 envelope
 * - Live TypeORM persistence via TypeOrmR26Batch3StateRepository (zero in-memory domain stores)
 */
@Injectable()
export class R26F14SearchAdapterService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(private readonly stateRepo: TypeOrmR26Batch3StateRepository) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: 'R26-F14',
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public quantizeToInt8(vec: readonly number[]): F14Int8QuantizedVector {
    return quantizeToInt8(vec);
  }

  public computeQuantizedCosineSimilarity(
    a: readonly number[],
    b: readonly number[],
  ): number {
    return computeQuantizedCosineSimilarity(a, b);
  }

  public executeHybridFusion(input: {
    queryEmbedding: readonly number[];
    documents: readonly F14IndexedDocument[];
    syncCursor: string;
    deletedCount: number;
    rrfK: number;
    topK: number;
    lexicalOnly: boolean;
  }): {
    rankingMode: 'HYBRID_INT8_RRF' | 'LEXICAL_BM25_FALLBACK';
    queryQuantized: F14Int8QuantizedVector;
    hits: F14RankedHit[];
    checkpoint: F14SyncCheckpointWatermark;
  } {
    const queryQuantized = quantizeToInt8(input.queryEmbedding);
    const rankingMode = input.lexicalOnly
      ? 'LEXICAL_BM25_FALLBACK'
      : 'HYBRID_INT8_RRF';

    const activeDocs: F14IndexedDocument[] = [];
    let tombstonedInBatch = 0;
    for (const doc of input.documents) {
      if (doc.deleted) {
        tombstonedInBatch += 1;
      } else {
        activeDocs.push(doc);
      }
    }

    const indexedCount = activeDocs.length;
    const deletedCount = input.deletedCount + tombstonedInBatch;

    const scoredDocs = activeDocs.map((doc) => {
      if (input.lexicalOnly) {
        return {
          doc,
          quantizedCosineSimilarity: 0,
          quantizedPreview: [] as number[],
        };
      }
      const docQuantized = quantizeToInt8(doc.embedding);
      const quantizedCosineSimilarity = computeQuantizedCosineSimilarity(
        queryQuantized.values,
        docQuantized.values,
      );
      return {
        doc,
        quantizedCosineSimilarity,
        quantizedPreview: docQuantized.values.slice(0, 8),
      };
    });

    const byBm25 = [...scoredDocs].sort(
      (a, b) =>
        b.doc.bm25Score - a.doc.bm25Score ||
        a.doc.recordId.localeCompare(b.doc.recordId),
    );
    const bm25RankMap = new Map<string, number>();
    byBm25.forEach((item, idx) => bm25RankMap.set(item.doc.recordId, idx + 1));

    const annRankMap = new Map<string, number>();
    if (!input.lexicalOnly) {
      const byAnn = [...scoredDocs].sort(
        (a, b) =>
          b.quantizedCosineSimilarity - a.quantizedCosineSimilarity ||
          a.doc.recordId.localeCompare(b.doc.recordId),
      );
      byAnn.forEach((item, idx) => annRankMap.set(item.doc.recordId, idx + 1));
    }

    const hits: F14RankedHit[] = scoredDocs
      .map((item) => {
        const bm25Rank =
          bm25RankMap.get(item.doc.recordId) ?? scoredDocs.length;
        const annRank = input.lexicalOnly
          ? null
          : (annRankMap.get(item.doc.recordId) ?? scoredDocs.length);
        const rrfScore = input.lexicalOnly
          ? Number((1 / (input.rrfK + bm25Rank)).toFixed(6))
          : Number(
              (
                1 / (input.rrfK + bm25Rank) +
                1 / (input.rrfK + (annRank ?? scoredDocs.length))
              ).toFixed(6),
            );

        return {
          recordId: item.doc.recordId,
          objectType: item.doc.objectType,
          title: item.doc.title,
          bm25Score: item.doc.bm25Score,
          bm25Rank,
          quantizedCosineSimilarity: item.quantizedCosineSimilarity,
          annRank,
          rrfScore,
          quantizedEmbeddingPreview: item.quantizedPreview,
        };
      })
      .sort(
        (a, b) =>
          b.rrfScore - a.rrfScore ||
          b.bm25Score - a.bm25Score ||
          a.recordId.localeCompare(b.recordId),
      )
      .slice(0, input.topK);

    const checkpointDigestSha256 = computeSha256AuditChecksum({
      syncCursor: input.syncCursor,
      indexedCount,
      deletedCount,
      rankingMode,
      queryDimensions: queryQuantized.dimensions,
      hitIds: hits.map((h) => h.recordId),
    });

    return {
      rankingMode,
      queryQuantized,
      hits,
      checkpoint: {
        syncCursor: input.syncCursor,
        indexedCount,
        deletedCount,
        checkpointDigestSha256,
      },
    };
  }

  public async executeSearchAdapter(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateSearchAdapterRunInput,
  ): Promise<F14ExecutionResult> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const degradedFallback = isDegraded
      ? buildSes2FallbackEnvelope(
          'Quantized ANN vector adapter degraded; falling back to lexical-only BM25 ranking',
          startedAt,
        )
      : null;

    const fused = this.executeHybridFusion({
      queryEmbedding: input.queryEmbedding,
      documents: input.documents,
      syncCursor: input.syncCursor,
      deletedCount: input.deletedCount,
      rrfK: input.rrfK,
      topK: input.topK,
      lexicalOnly: isDegraded,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    const p95SlaMs = input.slaBudgetMs;
    const withinSla = latencyMs < p95SlaMs;

    const payloadJson: Record<string, unknown> = {
      queryText: input.queryText,
      queryEmbedding: input.queryEmbedding,
      documents: input.documents,
      syncCursor: input.syncCursor,
      deletedCount: input.deletedCount,
      rrfK: input.rrfK,
      topK: input.topK,
      slaBudgetMs: p95SlaMs,
      rankingMode: fused.rankingMode,
      queryQuantized: fused.queryQuantized,
      hits: fused.hits,
      checkpoint: fused.checkpoint,
      latencyMs,
      withinSla,
      degradedFallback,
    };

    let upsert: Awaited<ReturnType<typeof this.stateRepo.createIdempotent>>;
    try {
      upsert = await this.stateRepo.createIdempotent('R26-F14', {
        tenantId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        actorId,
        stage: isDegraded
          ? 'DEGRADED_LEXICAL_BM25_FALLBACK'
          : 'INT8_HYBRID_RRF_CHECKPOINTED',
        unitsConsumed: Math.max(1, Math.ceil(input.documents.length / 25)),
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    this.resilience.recordSuccess(tenantId);

    const cloudEvent = buildCloudEvent({
      eventType: F14_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26/f14`,
      subject: upsert.record.id,
      data: {
        tenantId,
        recordId: upsert.record.id,
        replayed: upsert.replayed,
        rankingMode: fused.rankingMode,
        hitCount: fused.hits.length,
        syncCursor: fused.checkpoint.syncCursor,
        indexedCount: fused.checkpoint.indexedCount,
        deletedCount: fused.checkpoint.deletedCount,
        checkpointDigestSha256: fused.checkpoint.checkpointDigestSha256,
        latencyMs,
        withinSla,
      },
    });

    return {
      feature: 'R26-F14',
      replayed: upsert.replayed,
      rankingMode: fused.rankingMode,
      record: upsert.record,
      queryQuantized: fused.queryQuantized,
      hits: fused.hits,
      checkpoint: fused.checkpoint,
      latencyMs,
      p95SlaMs,
      withinSla,
      degradedFallback,
      cloudEvent,
    };
  }

  public async listRuns(tenantId: string, limit = 50): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.listByTenant('R26-F14', tenantId, limit);
  }

  public async getRunById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.findById('R26-F14', tenantId, id);
  }

  public async updateRun(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateSearchAdapterRunInput,
  ): Promise<{
    feature: 'R26-F14';
    record: R26StateRow;
    checkpoint: F14SyncCheckpointWatermark;
    hits: F14RankedHit[];
    latencyMs: number;
    p95SlaMs: number;
    withinSla: boolean;
  }> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const existing = await this.stateRepo.findById('R26-F14', tenantId, id);
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F14 search adapter run ${id} not found`,
      });
    }

    const prev = existing.payloadJson;
    const nextQueryEmbedding =
      input.queryEmbedding ?? (prev.queryEmbedding as number[]) ?? [];
    const nextDocuments =
      input.documents ?? (prev.documents as F14IndexedDocument[]) ?? [];
    const nextSyncCursor =
      input.syncCursor ??
      (typeof prev.syncCursor === 'string' ? prev.syncCursor : 'cursor-0');
    const nextDeletedCount =
      input.deletedCount ??
      (typeof prev.deletedCount === 'number' ? prev.deletedCount : 0);
    const nextRrfK =
      input.rrfK ?? (typeof prev.rrfK === 'number' ? prev.rrfK : 60);
    const nextTopK =
      input.topK ?? (typeof prev.topK === 'number' ? prev.topK : 20);
    const nextSlaBudgetMs =
      input.slaBudgetMs ??
      (typeof prev.slaBudgetMs === 'number'
        ? prev.slaBudgetMs
        : F14_P95_SLA_MS);

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const recomputed = this.executeHybridFusion({
      queryEmbedding: nextQueryEmbedding,
      documents: nextDocuments,
      syncCursor: nextSyncCursor,
      deletedCount: nextDeletedCount,
      rrfK: nextRrfK,
      topK: nextTopK,
      lexicalOnly: isDegraded,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    const withinSla = latencyMs < nextSlaBudgetMs;

    const updated = await this.stateRepo.updateOptimistic('R26-F14', {
      tenantId,
      id,
      expectedVersion: input.expectedVersion,
      status: input.status,
      actorId,
      stage: 'INT8_SYNC_CHECKPOINT_ADVANCED',
      unitsConsumed: 1,
      payloadJson: {
        ...prev,
        queryText: input.queryText ?? prev.queryText,
        queryEmbedding: nextQueryEmbedding,
        documents: nextDocuments,
        syncCursor: nextSyncCursor,
        deletedCount: nextDeletedCount,
        rrfK: nextRrfK,
        topK: nextTopK,
        slaBudgetMs: nextSlaBudgetMs,
        rankingMode: recomputed.rankingMode,
        queryQuantized: recomputed.queryQuantized,
        hits: recomputed.hits,
        checkpoint: recomputed.checkpoint,
        latencyMs,
        withinSla,
      },
    });

    return {
      feature: 'R26-F14',
      record: updated,
      checkpoint: recomputed.checkpoint,
      hits: recomputed.hits,
      latencyMs,
      p95SlaMs: nextSlaBudgetMs,
      withinSla,
    };
  }

  public async deleteRun(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.deleteCascading('R26-F14', tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.getUsageSummary('R26-F14', tenantId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    const record = await this.stateRepo.findById('R26-F14', tenantId, id);
    if (!record) {
      return null;
    }
    const checkpoints = await this.stateRepo.listCheckpoints(
      'R26-F14',
      tenantId,
      id,
    );
    const frames: {
      id: string;
      event: string;
      data: Record<string, unknown>;
    }[] = checkpoints.map((ckpt) => ({
      id: `${id}:${ckpt.sequenceNo}`,
      event: 'r26.f14.checkpoint',
      data: {
        feature: 'R26-F14',
        recordId: id,
        sequenceNo: ckpt.sequenceNo,
        stage: ckpt.stage,
        digestSha256: ckpt.digestSha256,
      },
    }));
    frames.push({
      id: `${id}:complete`,
      event: 'r26.f14.complete',
      data: {
        feature: 'R26-F14',
        recordId: id,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    });
    return formatSseStream(frames);
  }
}
