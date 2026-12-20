import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

import {
  computeHmacSha256,
  computeSha256AuditChecksum,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';

export const F43_FEATURE_CODE = 'R26-F43' as const;
export const F43_EVENT_TYPE =
  'com.meridian.r26.bi_temporal_record_history_point_in_time_pipeline_replay.v1' as const;
export const F43_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/bi-temporal-record-history-point-in-time-pipeline-replay' as const;
export const F43_ALIAS_ROUTE =
  'api/v2/r26/f43/bitemporal-pipeline-replay' as const;
export const F43_HISTORICAL_QUERY_SLA_MS = 200;

export const BitemporalSliceSchema = z.object({
  recordId: z.string().min(1).max(128),
  stage: z.string().min(1).max(64),
  amountUsd: z.number().finite().nonnegative(),
  validFrom: z.string().datetime(),
  validTo: z.string().datetime(),
  systemFrom: z.string().datetime(),
  systemTo: z.string().datetime(),
});

export type BitemporalSlice = z.infer<typeof BitemporalSliceSchema>;

export const CreateBitemporalReplaySchema = z.object({
  pipelineId: z.string().min(1).max(128),
  asOfValidAt: z.string().datetime(),
  asOfSystemAt: z.string().datetime(),
  slices: z.array(BitemporalSliceSchema).min(1).max(200),
  partitionMonth: z
    .string()
    .regex(/^\d{4}-\d{2}$/, 'partitionMonth must match YYYY-MM'),
  measuredQueryMs: z.number().finite().nonnegative().default(62),
  slaQueryMs: z
    .number()
    .finite()
    .positive()
    .default(F43_HISTORICAL_QUERY_SLA_MS),
});

export type CreateBitemporalReplayDto = z.infer<
  typeof CreateBitemporalReplaySchema
>;

export const UpdateBitemporalReplaySchema = z.object({
  expectedVersion: z.number().int().min(1),
  asOfValidAt: z.string().datetime().optional(),
  asOfSystemAt: z.string().datetime().optional(),
  slices: z.array(BitemporalSliceSchema).min(1).max(200).optional(),
  measuredQueryMs: z.number().finite().nonnegative().optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export type UpdateBitemporalReplayDto = z.infer<
  typeof UpdateBitemporalReplaySchema
>;

export const F43DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type F43DegradedModeDto = z.infer<typeof F43DegradedModeSchema>;

export interface BitemporalReplayResult {
  asOfValidAt: string;
  asOfSystemAt: string;
  totalSlicesEvaluated: number;
  activeRecordCount: number;
  activeRecordIds: string[];
  totalPipelineUsd: number;
  stageTotals: Record<string, number>;
  snapshotDigestSha256: string;
  attestationHmacSha256?: string;
}

/**
 * Pure deterministic bi-temporal pipeline replay.
 * Validates valid-time and system-time intervals, filters slices active at both
 * asOfValidAt and asOfSystemAt (inclusive boundaries), aggregates pipeline totals
 * by stage, and produces a SHA-256 snapshot digest (+ optional HMAC-SHA256 attestation).
 */
export function replayBitemporalPipeline(
  slices: readonly BitemporalSlice[],
  asOfValidAt: string,
  asOfSystemAt: string,
  signingSecret?: string,
): BitemporalReplayResult {
  const validTargetMs = Date.parse(asOfValidAt);
  const systemTargetMs = Date.parse(asOfSystemAt);

  if (Number.isNaN(validTargetMs) || Number.isNaN(systemTargetMs)) {
    throw new BadRequestException({
      code: 'INVALID_BITEMPORAL_CURSOR',
      message: 'asOfValidAt and asOfSystemAt must be valid ISO-8601 datetimes',
    });
  }

  const activeSlices: BitemporalSlice[] = [];
  for (const slice of slices) {
    const validFromMs = Date.parse(slice.validFrom);
    const validToMs = Date.parse(slice.validTo);
    const systemFromMs = Date.parse(slice.systemFrom);
    const systemToMs = Date.parse(slice.systemTo);

    if (
      Number.isNaN(validFromMs) ||
      Number.isNaN(validToMs) ||
      Number.isNaN(systemFromMs) ||
      Number.isNaN(systemToMs)
    ) {
      throw new BadRequestException({
        code: 'INVALID_SLICE_TIMESTAMP',
        message: `Slice ${slice.recordId} contains an invalid ISO-8601 timestamp`,
      });
    }

    if (validFromMs > validToMs) {
      throw new BadRequestException({
        code: 'INVERTED_VALID_INTERVAL',
        message: `Slice ${slice.recordId} has validFrom (${slice.validFrom}) after validTo (${slice.validTo})`,
      });
    }

    if (systemFromMs > systemToMs) {
      throw new BadRequestException({
        code: 'INVERTED_SYSTEM_INTERVAL',
        message: `Slice ${slice.recordId} has systemFrom (${slice.systemFrom}) after systemTo (${slice.systemTo})`,
      });
    }

    const activeInValidTime =
      validFromMs <= validTargetMs && validTargetMs <= validToMs;
    const activeInSystemTime =
      systemFromMs <= systemTargetMs && systemTargetMs <= systemToMs;

    if (activeInValidTime && activeInSystemTime) {
      activeSlices.push(slice);
    }
  }

  const sortedActive = [...activeSlices].sort((a, b) =>
    a.recordId.localeCompare(b.recordId),
  );

  const stageTotals: Record<string, number> = {};
  let totalPipelineUsd = 0;

  for (const slice of sortedActive) {
    totalPipelineUsd += slice.amountUsd;
    stageTotals[slice.stage] = Number(
      ((stageTotals[slice.stage] ?? 0) + slice.amountUsd).toFixed(2),
    );
  }

  const roundedTotal = Number(totalPipelineUsd.toFixed(2));
  const activeRecordIds = sortedActive.map((slice) => slice.recordId);

  const snapshotDigestSha256 = computeSha256AuditChecksum({
    featureCode: F43_FEATURE_CODE,
    asOfValidAt,
    asOfSystemAt,
    activeRecordIds,
    totalPipelineUsd: roundedTotal,
    stageTotals,
  });

  const attestationHmacSha256 =
    typeof signingSecret === 'string' && signingSecret.length > 0
      ? computeHmacSha256(signingSecret, snapshotDigestSha256)
      : undefined;

  return {
    asOfValidAt,
    asOfSystemAt,
    totalSlicesEvaluated: slices.length,
    activeRecordCount: sortedActive.length,
    activeRecordIds,
    totalPipelineUsd: roundedTotal,
    stageTotals,
    snapshotDigestSha256,
    attestationHmacSha256,
  };
}
