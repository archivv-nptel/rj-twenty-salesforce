import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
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
  F33_DEFAULT_MAX_GZIP_BYTES,
  F33_EVENT_TYPE,
  type CreateI18nBundleInput,
  type UpdateI18nBundleInput,
} from 'src/engine/core-modules/r26-prod/batch7/f33-i18n-rtl-compliance/f33-i18n-rtl-compliance.schema';
import { TypeOrmR26Batch7StateRepository } from 'src/engine/core-modules/r26-prod/batch7/repositories/r26-batch7-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F33' as const;
const RTL_PREFIXES = new Set(['ar', 'he', 'fa', 'ur']);

export type LocaleDirection = 'rtl' | 'ltr';

export type IcuValidationResult = {
  valid: true;
  messageCount: number;
  placeholderCount: number;
};

export type CompiledLocaleBundle = {
  locale: string;
  direction: LocaleDirection;
  messageCount: number;
  placeholderCount: number;
  rawBytes: number;
  gzipBytes: number;
  maxGzipBytes: number;
  slaMet: boolean;
  bundleDigestSha256: string;
  canonicalMessages: Record<string, string>;
};

export function resolveLocaleDirection(locale: string): LocaleDirection {
  const normalized = locale.trim().toLowerCase().replace(/_/g, '-');
  const primary = normalized.split('-')[0] ?? '';
  return RTL_PREFIXES.has(primary) ? 'rtl' : 'ltr';
}

export function validateIcuMessageCatalog(
  messages: Record<string, string>,
): IcuValidationResult {
  const entries = Object.entries(messages);
  let placeholderCount = 0;

  for (const [key, template] of entries) {
    let depth = 0;
    let topLevelPlaceholderStart = -1;

    for (let i = 0; i < template.length; i += 1) {
      const ch = template[i];
      if (ch === '{') {
        if (depth === 0) {
          topLevelPlaceholderStart = i + 1;
        }
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth < 0) {
          throw new BadRequestException({
            code: 'INVALID_ICU_MESSAGE',
            message: `Unbalanced closing brace in ICU message for key "${key}"`,
          });
        }
        if (depth === 0 && topLevelPlaceholderStart >= 0) {
          const inner = template.slice(topLevelPlaceholderStart, i);
          const placeholderName = (inner.split(',')[0] ?? '').trim();
          if (placeholderName.length === 0) {
            throw new BadRequestException({
              code: 'INVALID_ICU_MESSAGE',
              message: `Empty ICU placeholder name in message for key "${key}"`,
            });
          }
          placeholderCount += 1;
          topLevelPlaceholderStart = -1;
        }
      }
    }

    if (depth !== 0) {
      throw new BadRequestException({
        code: 'INVALID_ICU_MESSAGE',
        message: `Unbalanced opening brace in ICU message for key "${key}"`,
      });
    }
  }

  return {
    valid: true,
    messageCount: entries.length,
    placeholderCount,
  };
}

export function compileLocaleBundle(
  locale: string,
  messages: Record<string, string>,
  maxGzipBytes = F33_DEFAULT_MAX_GZIP_BYTES,
): CompiledLocaleBundle {
  const validation = validateIcuMessageCatalog(messages);
  const direction = resolveLocaleDirection(locale);

  const canonicalMessages: Record<string, string> = {};
  for (const key of Object.keys(messages).sort()) {
    canonicalMessages[key] = messages[key];
  }

  const serialized = JSON.stringify(canonicalMessages);
  const rawBuffer = Buffer.from(serialized, 'utf8');
  const compressedBuffer = gzipSync(rawBuffer);
  const gzipBytes = compressedBuffer.byteLength;

  if (gzipBytes > maxGzipBytes) {
    throw new BadRequestException({
      code: 'LOCALE_BUNDLE_SIZE_EXCEEDED',
      message: `Compiled gzipped locale bundle (${gzipBytes} bytes) exceeds ${maxGzipBytes} byte SLA`,
      gzipBytes,
      maxGzipBytes,
    });
  }

  const bundleDigestSha256 = createHash('sha256')
    .update(rawBuffer)
    .digest('hex');

  return {
    locale: locale.trim(),
    direction,
    messageCount: validation.messageCount,
    placeholderCount: validation.placeholderCount,
    rawBytes: rawBuffer.byteLength,
    gzipBytes,
    maxGzipBytes,
    slaMet: gzipBytes <= maxGzipBytes,
    bundleDigestSha256,
    canonicalMessages,
  };
}

@Injectable()
export class R26F33I18nRtlComplianceService {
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

  public async createBundle(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateI18nBundleInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const compiled = compileLocaleBundle(
      input.locale,
      input.messages,
      input.maxGzipBytes,
    );
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const effectiveDirection: LocaleDirection = isDegraded
      ? 'ltr'
      : compiled.direction;

    const bundleSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${compiled.locale}:${compiled.bundleDigestSha256}:${effectiveDirection}`,
    );

    const payloadJson: Record<string, unknown> = {
      locale: compiled.locale,
      namespace: input.namespace,
      regionCode: input.regionCode,
      complianceProfiles: input.complianceProfiles,
      direction: effectiveDirection,
      requestedDirection: compiled.direction,
      messageCount: compiled.messageCount,
      placeholderCount: compiled.placeholderCount,
      rawBytes: compiled.rawBytes,
      gzipBytes: compiled.gzipBytes,
      maxGzipBytes: compiled.maxGzipBytes,
      slaMet: compiled.slaMet,
      bundleDigestSha256: compiled.bundleDigestSha256,
      bundleSignatureHmac,
      messages: compiled.canonicalMessages,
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
        stage: isDegraded ? 'DEGRADED_LTR_BASE_LOCALE' : 'BUNDLE_COMPILED',
        unitsConsumed: compiled.messageCount,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F33_EVENT_TYPE,
      source: '/api/v2/r26/f33/i18n-rtl-compliance',
      subject: result.record.id,
      data: {
        tenantId,
        locale: compiled.locale,
        direction: effectiveDirection,
        gzipBytes: compiled.gzipBytes,
        slaMet: compiled.slaMet,
        replayed: result.replayed,
      },
    });

    const baseResponse = {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      bundle: {
        locale: compiled.locale,
        direction: effectiveDirection,
        messageCount: compiled.messageCount,
        placeholderCount: compiled.placeholderCount,
        rawBytes: compiled.rawBytes,
        gzipBytes: compiled.gzipBytes,
        maxGzipBytes: compiled.maxGzipBytes,
        slaMet: compiled.slaMet,
        bundleDigestSha256: compiled.bundleDigestSha256,
      },
      bundleSignatureHmac,
      event,
    };

    if (isDegraded) {
      return {
        ...baseResponse,
        fallback: buildSes2FallbackEnvelope(
          'R26-F33 regional i18n pack degraded; serving base LTR fallback envelope',
          startMs,
        ),
      };
    }

    return baseResponse;
  }

  public async getBundle(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F33 locale bundle ${id} not found`,
      });
    }
    return record;
  }

  public async listBundles(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async updateBundle(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateI18nBundleInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getBundle(tenantId, id);
    const existingLocale = String(existing.payloadJson.locale ?? 'en-US');
    const existingMaxGzip = Number(
      existing.payloadJson.maxGzipBytes ?? F33_DEFAULT_MAX_GZIP_BYTES,
    );

    let nextPayload: Record<string, unknown> = {
      ...existing.payloadJson,
      complianceProfiles:
        input.complianceProfiles ?? existing.payloadJson.complianceProfiles,
    };

    if (input.messages) {
      const recompiled = compileLocaleBundle(
        existingLocale,
        input.messages,
        existingMaxGzip,
      );
      const bundleSignatureHmac = computeHmacSha256(
        this.envService.getValidatedConfig().signingSecret,
        `${tenantId}:${recompiled.locale}:${recompiled.bundleDigestSha256}:${recompiled.direction}`,
      );
      nextPayload = {
        ...nextPayload,
        direction: recompiled.direction,
        messageCount: recompiled.messageCount,
        placeholderCount: recompiled.placeholderCount,
        rawBytes: recompiled.rawBytes,
        gzipBytes: recompiled.gzipBytes,
        slaMet: recompiled.slaMet,
        bundleDigestSha256: recompiled.bundleDigestSha256,
        bundleSignatureHmac,
        messages: recompiled.canonicalMessages,
      };
    }

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: input.messages ? 'BUNDLE_RECOMPILED' : 'BUNDLE_UPDATED',
      payloadJson: nextPayload,
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      event: buildCloudEvent({
        eventType: F33_EVENT_TYPE,
        source: '/api/v2/r26/f33/i18n-rtl-compliance',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          locale: updated.payloadJson.locale,
          gzipBytes: updated.payloadJson.gzipBytes,
        },
      }),
    };
  }

  public async deleteBundle(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getBundle(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F33_EVENT_TYPE,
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
