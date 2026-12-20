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
  F50_AUTO_FILL_SLA_PCT,
  F50_EVENT_TYPE,
  MEDDPICC_FIELD_KEYS,
  type CreateCallMeddpiccInput,
  type MeddpiccFieldEntry,
  type MeddpiccFieldKey,
  type UpdateCallMeddpiccInput,
} from 'src/engine/core-modules/r26-prod/batch10/f50-call-to-meddpicc/f50-call-to-meddpicc.schema';
import { TypeOrmR26Batch10StateRepository } from 'src/engine/core-modules/r26-prod/batch10/repositories/r26-batch10-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F50' as const;

export type MeddpiccPopulationManifest = {
  opportunityId: string;
  callRecordingId: string;
  r10TranscriptId: string;
  totalFields: number;
  autoFilledCount: number;
  verifiedCount: number;
  autoFillPct: number;
  meetsAutoFillSla: boolean;
  missingFields: MeddpiccFieldKey[];
  evidenceDigestSha256: string;
  attestationHmac: string;
};

export function buildMeddpiccManifest(params: {
  tenantId: string;
  opportunityId: string;
  callRecordingId: string;
  r10TranscriptId: string;
  fields: readonly MeddpiccFieldEntry[];
  minConfidenceThreshold: number;
  signingSecret: string;
}): MeddpiccPopulationManifest {
  const seen = new Set<MeddpiccFieldKey>();
  let autoFilledCount = 0;
  let verifiedCount = 0;

  for (const entry of params.fields) {
    if (seen.has(entry.field)) {
      throw new BadRequestException({
        code: 'DUPLICATE_MEDDPICC_FIELD',
        message: `Duplicate MEDDPICC field '${entry.field}'`,
      });
    }
    seen.add(entry.field);

    if (entry.evidence && entry.evidence.endSec < entry.evidence.startSec) {
      throw new BadRequestException({
        code: 'INVALID_TRANSCRIPT_TIMESTAMP',
        message: `Evidence endSec (${entry.evidence.endSec}) cannot precede startSec (${entry.evidence.startSec}) for ${entry.field}`,
      });
    }

    const hasValidExtraction =
      entry.extractedValue !== null &&
      entry.extractedValue.trim().length > 0 &&
      entry.evidence !== null &&
      entry.confidence >= params.minConfidenceThreshold;

    if (hasValidExtraction) {
      autoFilledCount += 1;
    }
    if (entry.aeVerified && hasValidExtraction) {
      verifiedCount += 1;
    }
  }

  const missingFields = MEDDPICC_FIELD_KEYS.filter((k) => {
    const match = params.fields.find((f) => f.field === k);
    return (
      !match ||
      match.extractedValue === null ||
      match.evidence === null ||
      match.confidence < params.minConfidenceThreshold
    );
  });

  const totalFields = MEDDPICC_FIELD_KEYS.length;
  const autoFillPct = Number(
    ((autoFilledCount / totalFields) * 100).toFixed(2),
  );
  const meetsAutoFillSla = autoFillPct >= F50_AUTO_FILL_SLA_PCT;

  const canonical = JSON.stringify({
    opportunityId: params.opportunityId,
    callRecordingId: params.callRecordingId,
    r10TranscriptId: params.r10TranscriptId,
    fields: [...params.fields]
      .sort((a, b) => a.field.localeCompare(b.field))
      .map((f) => ({
        field: f.field,
        extractedValue: f.extractedValue,
        confidence: f.confidence,
        aeVerified: f.aeVerified,
        segmentId: f.evidence?.transcriptSegmentId ?? null,
        startSec: f.evidence?.startSec ?? null,
        endSec: f.evidence?.endSec ?? null,
      })),
  });

  const evidenceDigestSha256 = createHash('sha256')
    .update(canonical, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `call-meddpicc:${params.tenantId}:${params.opportunityId}:${evidenceDigestSha256}`,
  );

  return {
    opportunityId: params.opportunityId,
    callRecordingId: params.callRecordingId,
    r10TranscriptId: params.r10TranscriptId,
    totalFields,
    autoFilledCount,
    verifiedCount,
    autoFillPct,
    meetsAutoFillSla,
    missingFields,
    evidenceDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F50CallToMeddpiccService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch10StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      featureCode: FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async populateMeddpicc(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateCallMeddpiccInput,
  ) {
    const startMs = performance.now();
    this.resilience.assertRateLimit(tenantId);

    if (this.resilience.isTenantDegraded(tenantId)) {
      return {
        featureCode: FEATURE_CODE,
        record: null,
        replayed: false,
        degradedMode: true,
        fallback: buildSes2FallbackEnvelope(
          'R10 call transcript extractor degraded; queued MEDDPICC fields for manual AE review',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F50_EVENT_TYPE,
          source: '/api/v2/r26/f50/call-to-meddpicc',
          subject: idempotencyKey,
          data: {
            tenantId,
            degraded: true,
            opportunityId: input.opportunityId,
          },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildMeddpiccManifest({
      tenantId,
      opportunityId: input.opportunityId,
      callRecordingId: input.callRecordingId,
      r10TranscriptId: input.r10TranscriptId,
      fields: input.fields,
      minConfidenceThreshold: input.minConfidenceThreshold,
      signingSecret: secret,
    });

    const payloadJson = {
      opportunityId: input.opportunityId,
      callRecordingId: input.callRecordingId,
      r10TranscriptId: input.r10TranscriptId,
      minConfidenceThreshold: input.minConfidenceThreshold,
      fields: input.fields,
      manifest,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: manifest.meetsAutoFillSla ? 'ACTIVE' : 'DEGRADED',
        payloadJson,
        stage: 'MEDDPICC_AUTO_POPULATED',
        unitsConsumed: input.fields.length,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    this.resilience.recordSuccess(tenantId);

    return {
      featureCode: FEATURE_CODE,
      record: result.record,
      replayed: result.replayed,
      checkpointId: result.checkpointId,
      degradedMode: false,
      manifest,
      event: buildCloudEvent({
        eventType: F50_EVENT_TYPE,
        source: '/api/v2/r26/f50/call-to-meddpicc',
        subject: result.record.id,
        data: {
          tenantId,
          opportunityId: manifest.opportunityId,
          autoFillPct: manifest.autoFillPct,
          meetsAutoFillSla: manifest.meetsAutoFillSla,
          evidenceDigestSha256: manifest.evidenceDigestSha256,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listPopulations(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return {
      featureCode: FEATURE_CODE,
      items,
      total: items.length,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async getPopulation(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const found = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} MEDDPICC record ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updatePopulation(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateCallMeddpiccInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getPopulation(tenantId, id);
    const current = existing.payloadJson;

    let nextFields =
      input.fields ??
      (current['fields'] as MeddpiccFieldEntry[] | undefined) ??
      [];

    if (input.aeOneClickVerifyAll) {
      nextFields = nextFields.map((entry) => ({
        ...entry,
        aeVerified: entry.extractedValue !== null && entry.evidence !== null,
      }));
    }

    const minConfidenceThreshold = Number(
      current['minConfidenceThreshold'] ?? 0.75,
    );
    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildMeddpiccManifest({
      tenantId,
      opportunityId: String(current['opportunityId'] ?? 'opp-unknown'),
      callRecordingId: String(current['callRecordingId'] ?? 'call-unknown'),
      r10TranscriptId: String(current['r10TranscriptId'] ?? 'tx-unknown'),
      fields: nextFields,
      minConfidenceThreshold,
      signingSecret: secret,
    });

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      payloadJson: {
        ...current,
        fields: nextFields,
        manifest,
      },
      stage: input.aeOneClickVerifyAll
        ? 'MEDDPICC_AE_VERIFIED'
        : 'MEDDPICC_UPDATED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      manifest,
      event: buildCloudEvent({
        eventType: F50_EVENT_TYPE,
        source: '/api/v2/r26/f50/call-to-meddpicc',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          verifiedCount: manifest.verifiedCount,
          autoFillPct: manifest.autoFillPct,
          evidenceDigestSha256: manifest.evidenceDigestSha256,
        },
      }),
    };
  }

  public async deletePopulation(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.repository.getUsageSummary(
      FEATURE_CODE,
      tenantId,
    );
    return {
      featureCode: FEATURE_CODE,
      tenantId,
      ...summary,
    };
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getPopulation(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      existing.id,
    );
    const events: Array<{
      id: string;
      event: string;
      data: Record<string, unknown>;
    }> = checkpoints.map((cp) => ({
      id: String(cp.sequenceNo),
      event: 'r26.f50.checkpoint',
      data: {
        id: cp.id,
        stage: cp.stage,
        sequenceNo: cp.sequenceNo,
        digestSha256: cp.digestSha256,
      },
    }));
    return formatSseStream(events);
  }
}
