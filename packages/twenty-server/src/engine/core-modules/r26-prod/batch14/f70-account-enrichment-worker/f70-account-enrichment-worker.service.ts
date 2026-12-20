import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F70_EVENT_TYPE,
  F70_FEATURE_CODE,
  type CreateAccountEnrichmentInput,
  type UpdateAccountEnrichmentInput,
} from 'src/engine/core-modules/r26-prod/batch14/f70-account-enrichment-worker/f70-account-enrichment-worker.schema';
import { TypeOrmR26Batch14StateRepository } from 'src/engine/core-modules/r26-prod/batch14/repositories/r26-batch14-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FORBIDDEN_PERSONAL_PII_FIELDS = new Set([
  'ssn',
  'social_security_number',
  'personal_email',
  'personal_phone',
  'home_address',
  'date_of_birth',
  'dob',
  'passport_number',
]);

export type EnrichedFieldEntry = {
  fieldKey: string;
  value: string | number;
  confidence: number;
  source: string;
  observedAtIso: string;
  sourceUrl: string | null;
};

export type AccountEnrichmentResult = {
  accountId: string;
  companyLegalName: string;
  normalizedDomain: string;
  publicBusinessDataOnly: true;
  enrichedFields: Record<string, EnrichedFieldEntry>;
  missingRequiredFields: string[];
  domainFillRatePct: number;
  meets90PctFillRateTarget: boolean;
  ttlDays: number;
  nextAutoRefreshAtIso: string;
  isStaleRequiringRefresh: boolean;
  enrichmentDigestSha256: string;
  attestationHmac: string;
};

function normalizeCompanyDomain(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .trim();
  if (!cleaned || !cleaned.includes('.')) {
    throw new BadRequestException(
      `Invalid company domain '${raw}' for enrichment`,
    );
  }
  return cleaned;
}

export function computeAccountEnrichment(
  tenantId: string,
  input: CreateAccountEnrichmentInput,
  signingSecret: string,
): AccountEnrichmentResult {
  const normalizedDomain = normalizeCompanyDomain(input.companyDomain);
  const evaluatedMs = Date.parse(input.evaluatedAtIso);
  if (!Number.isFinite(evaluatedMs)) {
    throw new BadRequestException('Invalid evaluatedAtIso timestamp');
  }

  for (const sig of input.signals) {
    const normalizedKey = sig.fieldKey.trim().toLowerCase();
    if (FORBIDDEN_PERSONAL_PII_FIELDS.has(normalizedKey)) {
      throw new BadRequestException(
        `Personal PII field '${sig.fieldKey}' is blocked; F70 enrichment allows public business data only`,
      );
    }
  }

  // Pick highest confidence (tie-break: newest observedAtIso) per fieldKey
  const enrichedFields: Record<string, EnrichedFieldEntry> = {};
  for (const sig of input.signals) {
    const existing = enrichedFields[sig.fieldKey];
    const shouldReplace =
      !existing ||
      sig.confidence > existing.confidence ||
      (sig.confidence === existing.confidence &&
        sig.observedAtIso > existing.observedAtIso);
    if (shouldReplace) {
      enrichedFields[sig.fieldKey] = {
        fieldKey: sig.fieldKey,
        value: sig.value,
        confidence: sig.confidence,
        source: sig.source,
        observedAtIso: sig.observedAtIso,
        sourceUrl: sig.sourceUrl ?? null,
      };
    }
  }

  const requiredSet = Array.from(new Set(input.requiredFirmographicFields));
  const missingRequiredFields = requiredSet.filter((k) => !enrichedFields[k]);
  const filledRequired = requiredSet.length - missingRequiredFields.length;
  const domainFillRatePct = Number(
    ((filledRequired / Math.max(requiredSet.length, 1)) * 100).toFixed(2),
  );

  const ttlMs = input.ttlDays * 24 * 60 * 60 * 1000;
  const lastRefMs = input.lastRefreshedAtIso
    ? Date.parse(input.lastRefreshedAtIso)
    : evaluatedMs;
  const isStaleRequiringRefresh =
    Number.isFinite(lastRefMs) && evaluatedMs - lastRefMs > ttlMs;
  const nextAutoRefreshAtIso = new Date(evaluatedMs + ttlMs).toISOString();

  const enrichmentDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        tenantId,
        accountId: input.accountId,
        normalizedDomain,
        enrichedFields,
        domainFillRatePct,
        nextAutoRefreshAtIso,
      }),
    )
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    `${tenantId}:${F70_FEATURE_CODE}:${enrichmentDigestSha256}`,
    signingSecret,
  );

  return {
    accountId: input.accountId,
    companyLegalName: input.companyLegalName,
    normalizedDomain,
    publicBusinessDataOnly: true,
    enrichedFields,
    missingRequiredFields,
    domainFillRatePct,
    meets90PctFillRateTarget: domainFillRatePct >= 90,
    ttlDays: input.ttlDays,
    nextAutoRefreshAtIso,
    isStaleRequiringRefresh,
    enrichmentDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F70AccountEnrichmentWorkerService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch14StateRepository)
    private readonly repository: TypeOrmR26Batch14StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F70_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createEnrichmentJob(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateAccountEnrichmentInput,
  ): Promise<
    | {
        record: R26StateRow;
        replayed: boolean;
        checkpointId: string | null;
        enrichment: AccountEnrichmentResult;
        cloudEvent: ReturnType<typeof buildCloudEvent>;
        latencyMs: number;
      }
    | R26Ses2FallbackEnvelope
  > {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);

    if (this.resilience.isTenantDegraded(tenantId)) {
      return buildSes2FallbackEnvelope(
        F70_FEATURE_CODE,
        30,
        'Account enrichment worker is in tenant-scoped degraded mode; cached firmographics remain served while crawl queue pauses.',
      );
    }

    try {
      const { signingSecret } = this.envService.getValidatedConfig();
      const enrichment = computeAccountEnrichment(
        tenantId,
        input,
        signingSecret,
      );

      const upsert = await this.repository.createIdempotent(F70_FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: 'ACTIVE',
        stage: 'ENRICHMENT_COMPLETED',
        unitsConsumed: Math.max(1, input.signals.length),
        payloadJson: {
          input,
          enrichment,
        },
      });

      this.resilience.recordSuccess(tenantId);
      const latencyMs = Number((performance.now() - start).toFixed(3));
      const cloudEvent = buildCloudEvent({
        eventType: F70_EVENT_TYPE,
        source: `urn:meridian:r26:${F70_FEATURE_CODE.toLowerCase()}`,
        subject: upsert.record.id,
        data: {
          tenantId,
          id: upsert.record.id,
          accountId: enrichment.accountId,
          normalizedDomain: enrichment.normalizedDomain,
          domainFillRatePct: enrichment.domainFillRatePct,
          meets90PctFillRateTarget: enrichment.meets90PctFillRateTarget,
          nextAutoRefreshAtIso: enrichment.nextAutoRefreshAtIso,
          enrichmentDigestSha256: enrichment.enrichmentDigestSha256,
        },
      });

      return {
        ...upsert,
        enrichment,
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

  public async listEnrichmentJobs(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      F70_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F70_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
      total: items.length,
      items,
    };
  }

  public async getEnrichmentJob(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F70_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F70_FEATURE_CODE} enrichment job ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F70_FEATURE_CODE,
      tenantId,
      id,
    );
    return {
      feature: F70_FEATURE_CODE,
      record,
      checkpoints,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async updateEnrichmentJob(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateAccountEnrichmentInput,
  ) {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const existing = await this.repository.findById(
      F70_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException(
        `${F70_FEATURE_CODE} enrichment job ${id} not found`,
      );
    }

    const existingInput = (existing.payloadJson.input ??
      {}) as CreateAccountEnrichmentInput;
    const mergedInput: CreateAccountEnrichmentInput = {
      ...existingInput,
      ttlDays: input.ttlDays ?? existingInput.ttlDays,
      evaluatedAtIso: input.evaluatedAtIso ?? existingInput.evaluatedAtIso,
      signals: input.signals ?? existingInput.signals,
      lastRefreshedAtIso: input.forceRefresh
        ? (input.evaluatedAtIso ?? existingInput.evaluatedAtIso)
        : existingInput.lastRefreshedAtIso,
    };

    const { signingSecret } = this.envService.getValidatedConfig();
    const enrichment = computeAccountEnrichment(
      tenantId,
      mergedInput,
      signingSecret,
    );

    const nextStatus: R26StateStatus = input.status ?? existing.status;
    const updated = await this.repository.updateOptimistic(F70_FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      stage: input.forceRefresh ? 'TTL_REFRESHED' : 'ENRICHMENT_UPDATED',
      unitsConsumed: 1,
      payloadJson: {
        input: mergedInput,
        enrichment,
      },
    });

    const latencyMs = Number((performance.now() - start).toFixed(3));
    return {
      feature: F70_FEATURE_CODE,
      record: updated,
      enrichment,
      latencyMs,
    };
  }

  public async deleteEnrichmentJob(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(
      F70_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
  }

  public async streamEnrichmentJob(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F70_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F70_FEATURE_CODE} enrichment job ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F70_FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: cp.id,
        event: 'account_enrichment_checkpoint',
        data: {
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
          createdAt: cp.createdAt,
        },
      })),
    );
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.repository.getUsageSummary(
      F70_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F70_FEATURE_CODE,
      tenantId,
      ...summary,
    };
  }
}
