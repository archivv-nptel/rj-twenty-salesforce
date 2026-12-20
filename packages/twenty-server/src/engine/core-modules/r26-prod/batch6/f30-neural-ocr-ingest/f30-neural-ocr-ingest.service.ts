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
  F30_CPU_FAST_PATH_SLA_MS_PER_PAGE,
  F30_EVENT_TYPE,
  type CreateOcrExtractionJobInput,
  type ExtractedTable,
  type UpdateOcrExtractionJobInput,
  type WordBoundingBox,
} from 'src/engine/core-modules/r26-prod/batch6/f30-neural-ocr-ingest/f30-neural-ocr-ingest.schema';
import { TypeOrmR26Batch6StateRepository } from 'src/engine/core-modules/r26-prod/batch6/repositories/r26-batch6-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F30' as const;

export type OcrEngineTier =
  | 'tesseract-cpu-fast'
  | 'surya-paddle-layout'
  | 'minicpm-v-vision';

export type OcrPipelineResult = {
  selectedEngine: OcrEngineTier;
  meanConfidence: number;
  normalizedWordCount: number;
  markdownTables: string[];
  attachmentDigestSha256: string;
  extractionDigestSha256: string;
  msPerPage: number;
  cpuFastPathSlaMet: boolean;
};

export function routeOcrEngineByConfidence(
  meanConfidence: number,
  hasComplexTables: boolean,
): OcrEngineTier {
  if (meanConfidence >= 0.9 && !hasComplexTables) {
    return 'tesseract-cpu-fast';
  }
  if (meanConfidence >= 0.75) {
    return 'surya-paddle-layout';
  }
  return 'minicpm-v-vision';
}

export function validateNormalizedBoundingBoxes(
  words: readonly WordBoundingBox[],
): WordBoundingBox[] {
  return words.map((w, idx) => {
    if (w.x + w.width > 1.0001 || w.y + w.height > 1.0001) {
      throw new BadRequestException({
        code: 'INVALID_BOUNDING_BOX',
        message: `Word box at index ${idx} exceeds normalized [0, 1] page bounds`,
      });
    }
    return {
      ...w,
      x: Number(w.x.toFixed(4)),
      y: Number(w.y.toFixed(4)),
      width: Number(w.width.toFixed(4)),
      height: Number(w.height.toFixed(4)),
      confidence: Number(w.confidence.toFixed(4)),
    };
  });
}

function escapeMarkdownCell(cell: string): string {
  return cell.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

export function serializeMarkdownTables(
  tables: readonly ExtractedTable[],
): string[] {
  return tables.map((table) => {
    const colCount = table.headers.length;
    const headerRow = `| ${table.headers.map(escapeMarkdownCell).join(' | ')} |`;
    const dividerRow = `| ${table.headers.map(() => '---').join(' | ')} |`;
    const bodyRows = table.rows.map((row) => {
      const padded = Array.from({ length: colCount }, (_, i) =>
        escapeMarkdownCell(row[i] ?? ''),
      );
      return `| ${padded.join(' | ')} |`;
    });
    const prefix = table.title
      ? `### ${escapeMarkdownCell(table.title)}\n`
      : '';
    return `${prefix}${[headerRow, dividerRow, ...bodyRows].join('\n')}`;
  });
}

export function runNeuralOcrPipeline(
  input: CreateOcrExtractionJobInput,
): OcrPipelineResult {
  const startMs = performance.now();
  const normalizedWords = validateNormalizedBoundingBoxes(input.words);
  const meanConfidence = Number(
    (
      normalizedWords.reduce((sum, w) => sum + w.confidence, 0) /
      Math.max(1, normalizedWords.length)
    ).toFixed(4),
  );
  const hasComplexTables = input.tables.length > 0;
  const selectedEngine = routeOcrEngineByConfidence(
    meanConfidence,
    hasComplexTables,
  );
  const markdownTables = serializeMarkdownTables(input.tables);

  const attachmentDigestSha256 = createHash('sha256')
    .update(input.attachmentContentBase64, 'utf8')
    .digest('hex');
  const extractionDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        selectedEngine,
        words: normalizedWords,
        markdownTables,
      }),
      'utf8',
    )
    .digest('hex');

  const elapsedMs = performance.now() - startMs;
  const msPerPage = Number(
    (elapsedMs / Math.max(1, input.pageCount)).toFixed(3),
  );
  const slaBudget =
    input.slaBudgetMsPerPage ?? F30_CPU_FAST_PATH_SLA_MS_PER_PAGE;

  return {
    selectedEngine,
    meanConfidence,
    normalizedWordCount: normalizedWords.length,
    markdownTables,
    attachmentDigestSha256,
    extractionDigestSha256,
    msPerPage,
    cpuFastPathSlaMet: msPerPage <= slaBudget,
  };
}

@Injectable()
export class R26F30NeuralOcrIngestService {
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

  public async ingestAttachmentOcr(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateOcrExtractionJobInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const pipeline = runNeuralOcrPipeline(input);
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const effectiveEngine: OcrEngineTier = isDegraded
      ? 'tesseract-cpu-fast'
      : pipeline.selectedEngine;
    const reviewStatus =
      pipeline.meanConfidence >= 0.85 ? 'AUTO_ACCEPTED' : 'NEEDS_REVIEW';

    const extractionSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${pipeline.attachmentDigestSha256}:${pipeline.extractionDigestSha256}:${effectiveEngine}`,
    );

    const payloadJson: Record<string, unknown> = {
      attachmentName: input.attachmentName,
      mimeType: input.mimeType,
      pageCount: input.pageCount,
      selectedEngine: effectiveEngine,
      meanConfidence: pipeline.meanConfidence,
      normalizedWordCount: pipeline.normalizedWordCount,
      markdownTables: pipeline.markdownTables,
      attachmentDigestSha256: pipeline.attachmentDigestSha256,
      extractionDigestSha256: pipeline.extractionDigestSha256,
      extractionSignatureHmac,
      msPerPage: pipeline.msPerPage,
      cpuFastPathSlaMet: pipeline.cpuFastPathSlaMet,
      reviewStatus,
      degradedFallback: isDegraded,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'COMPLETED',
        payloadJson,
        stage: isDegraded ? 'DEGRADED_CPU_ONLY_FALLBACK' : 'OCR_EXTRACTED',
        unitsConsumed: input.pageCount,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F30_EVENT_TYPE,
      source: '/api/v2/r26/f30/neural-ocr-ingest',
      subject: result.record.id,
      data: {
        tenantId,
        selectedEngine: effectiveEngine,
        pageCount: input.pageCount,
        meanConfidence: pipeline.meanConfidence,
        replayed: result.replayed,
      },
    });

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      pipeline: { ...pipeline, selectedEngine: effectiveEngine },
      extractionSignatureHmac,
      event,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F30 GPU vision tier degraded; forced Tesseract CPU fast-path',
              startMs,
            ),
          }
        : {}),
    };
  }

  public async getJob(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F30 OCR job ${id} not found`,
      });
    }
    return record;
  }

  public async listJobs(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async updateJob(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateOcrExtractionJobInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getJob(tenantId, id);
    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: input.reviewStatus ?? 'OCR_JOB_UPDATED',
      payloadJson: {
        ...existing.payloadJson,
        reviewStatus: input.reviewStatus ?? existing.payloadJson.reviewStatus,
      },
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      event: buildCloudEvent({
        eventType: F30_EVENT_TYPE,
        source: '/api/v2/r26/f30/neural-ocr-ingest',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          reviewStatus: updated.payloadJson.reviewStatus,
        },
      }),
    };
  }

  public async deleteJob(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getJob(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F30_EVENT_TYPE,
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
