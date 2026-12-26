import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  type R26Ses2FallbackEnvelope,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  computeSha256AuditChecksum,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateModelBenchmarkInput,
  F79_EVENT_TYPE,
  F79_FEATURE_CODE,
  type F79HardwareTier,
  type F79WorkloadType,
  type UpdateModelBenchmarkInput,
} from 'src/engine/core-modules/r26-prod/batch16/f79-open-weight-ai-model-research/f79-open-weight-ai-model-research.schema';
import { TypeOrmR26Batch16StateRepository } from 'src/engine/core-modules/r26-prod/batch16/repositories/r26-batch16-state.repository';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export interface ApprovedOpenWeightModelSpec {
  readonly modelId: string;
  readonly licenseId: 'Apache-2.0' | 'MIT';
  readonly primaryWorkload: F79WorkloadType;
  readonly commercialSafe: true;
}

export const APPROVED_COMMERCIAL_OPEN_WEIGHT_MODELS: readonly ApprovedOpenWeightModelSpec[] =
  [
    {
      modelId: 'Qwen3-30B-A3B',
      licenseId: 'Apache-2.0',
      primaryWorkload: 'CALL_EMAIL_ENRICHMENT',
      commercialSafe: true,
    },
    {
      modelId: 'Qwen3.5-4B',
      licenseId: 'Apache-2.0',
      primaryWorkload: 'CALL_EMAIL_ENRICHMENT',
      commercialSafe: true,
    },
    {
      modelId: 'Qwen3.5-9B',
      licenseId: 'Apache-2.0',
      primaryWorkload: 'CALL_EMAIL_ENRICHMENT',
      commercialSafe: true,
    },
    {
      modelId: 'Chronos-2',
      licenseId: 'Apache-2.0',
      primaryWorkload: 'REVENUE_FORECASTING',
      commercialSafe: true,
    },
    {
      modelId: 'TabPFN-2',
      licenseId: 'Apache-2.0',
      primaryWorkload: 'DEAL_RISK_SCORING',
      commercialSafe: true,
    },
    {
      modelId: 'LightGBM',
      licenseId: 'MIT',
      primaryWorkload: 'DEAL_RISK_SCORING',
      commercialSafe: true,
    },
    {
      modelId: 'Qwen3-Embedding-0.6B',
      licenseId: 'Apache-2.0',
      primaryWorkload: 'SEMANTIC_RAG_RERANKING',
      commercialSafe: true,
    },
    {
      modelId: 'Qwen3-Reranker-0.6B',
      licenseId: 'Apache-2.0',
      primaryWorkload: 'SEMANTIC_RAG_RERANKING',
      commercialSafe: true,
    },
    {
      modelId: 'Qwen3Guard-Stream',
      licenseId: 'Apache-2.0',
      primaryWorkload: 'SAFETY_GUARDRAIL',
      commercialSafe: true,
    },
    {
      modelId: 'GLM-4.7-Flash',
      licenseId: 'MIT',
      primaryWorkload: 'CALL_EMAIL_ENRICHMENT',
      commercialSafe: true,
    },
  ];

export const QUARANTINED_NON_COMMERCIAL_MODELS: readonly string[] = [
  'TabPFN-2.5',
  'TabPFN-3',
  'TabPFN-3.5',
  'TimesFM 3.0',
  'Moirai 2.0',
  'Jina Reranker v3.5',
];

const QUARANTINED_LICENSE_MARKERS: readonly string[] = [
  'CC-BY-NC',
  'CC BY-NC',
  'NON-COMMERCIAL',
  'NC-4.0',
];

export interface HardwareTierSpec {
  readonly tier: F79HardwareTier;
  readonly gpuLabel: string;
  readonly hourlyCostUsd: number;
  readonly monthlyHoursFull: number;
  readonly vramGb: number;
}

export const HARDWARE_TIER_SPECS: Readonly<
  Record<F79HardwareTier, HardwareTierSpec>
> = {
  BUDGET_A40: {
    tier: 'BUDGET_A40',
    gpuLabel: 'NVIDIA A40 (48 GB)',
    hourlyCostUsd: 0.59,
    monthlyHoursFull: 730,
    vramGb: 48,
  },
  BALANCED_L40S: {
    tier: 'BALANCED_L40S',
    gpuLabel: 'NVIDIA L40S (48 GB)',
    hourlyCostUsd: 1.09,
    monthlyHoursFull: 730,
    vramGb: 48,
  },
  ENTERPRISE_H100_PCIE: {
    tier: 'ENTERPRISE_H100_PCIE',
    gpuLabel: 'NVIDIA H100 PCIe (80 GB)',
    hourlyCostUsd: 2.89,
    monthlyHoursFull: 730,
    vramGb: 80,
  },
};

const CALIBRATION_BRIER_MAX = 0.18;
const CALIBRATION_ROC_AUC_MIN = 0.82;

export type F79CalibrationGateStatus =
  | 'PASS'
  | 'FAIL'
  | 'PENDING_METRICS'
  | 'DISABLED';

export interface F79ModelBenchmarkEvaluation {
  readonly workloadType: F79WorkloadType;
  readonly modelId: string;
  readonly licenseId: string;
  readonly inApprovedMatrix: boolean;
  readonly licenseVerifiedCommercialSafe: boolean;
  readonly hardwareTier: F79HardwareTier;
  readonly gpuLabel: string;
  readonly hourlyCostUsd: number;
  readonly dutyCyclePct: number;
  readonly effectiveMonthlyHours: number;
  readonly monthlyGpuCostUsd: number;
  readonly seatCount: number;
  readonly proprietarySeatCostUsd: number;
  readonly proprietaryMonthlySpendUsd: number;
  readonly costPerSeatUsd: number;
  readonly monthlySavingsUsd: number;
  readonly grossMarginPct: number;
  readonly weeklyCalibrationGateEnabled: boolean;
  readonly brierScore: number | null;
  readonly rocAuc: number | null;
  readonly calibrationGateStatus: F79CalibrationGateStatus;
  readonly calibrationGatePassed: boolean;
  readonly calibrationThresholds: {
    readonly maxBrierScore: number;
    readonly minRocAuc: number;
  };
  readonly benchmarkDigestSha256: string;
  readonly attestationHmacSha256: string;
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function detectLicenseTrap(modelId: string, licenseId: string): string | null {
  const normalizedModel = normalizeToken(modelId);
  for (const quarantined of QUARANTINED_NON_COMMERCIAL_MODELS) {
    const normalizedQuarantined = normalizeToken(quarantined);
    if (
      normalizedModel === normalizedQuarantined ||
      normalizedModel.indexOf(normalizedQuarantined) !== -1
    ) {
      return `Model '${modelId}' matches quarantined non-commercial model '${quarantined}'`;
    }
  }

  const upperLicense = licenseId.trim().toUpperCase();
  for (const marker of QUARANTINED_LICENSE_MARKERS) {
    if (upperLicense.indexOf(marker) !== -1) {
      return `License '${licenseId}' contains restricted non-commercial marker '${marker}'`;
    }
  }

  return null;
}

export function evaluateOpenWeightModelBenchmark(
  tenantId: string,
  input: CreateModelBenchmarkInput,
  signingSecret: string,
): F79ModelBenchmarkEvaluation {
  const trapReason = detectLicenseTrap(input.modelId, input.licenseId);
  if (trapReason) {
    throw new BadRequestException({
      code: 'NON_COMMERCIAL_LICENSE_TRAP',
      message: `Blocked by F79 commercial license guard: ${trapReason}`,
      modelId: input.modelId,
      licenseId: input.licenseId,
    });
  }

  const normalizedModel = normalizeToken(input.modelId);
  const approvedEntry = APPROVED_COMMERCIAL_OPEN_WEIGHT_MODELS.find(
    (entry) => normalizeToken(entry.modelId) === normalizedModel,
  );
  const inApprovedMatrix = Boolean(approvedEntry);

  const hardwareSpec = HARDWARE_TIER_SPECS[input.hardwareTier];
  const dutyCyclePct = input.dutyCyclePct ?? 100;
  const effectiveMonthlyHours = Number(
    (hardwareSpec.monthlyHoursFull * (dutyCyclePct / 100)).toFixed(2),
  );
  const monthlyGpuCostUsd = Number(
    (hardwareSpec.hourlyCostUsd * effectiveMonthlyHours).toFixed(2),
  );

  const seatCount = input.seatCount ?? 100;
  const proprietarySeatCostUsd = input.proprietarySeatCostUsd ?? 35;
  const proprietaryMonthlySpendUsd = Number(
    (proprietarySeatCostUsd * seatCount).toFixed(2),
  );
  const costPerSeatUsd = Number((monthlyGpuCostUsd / seatCount).toFixed(4));
  const monthlySavingsUsd = Number(
    (proprietaryMonthlySpendUsd - monthlyGpuCostUsd).toFixed(2),
  );
  const grossMarginPct = Number(
    (
      ((proprietarySeatCostUsd - costPerSeatUsd) / proprietarySeatCostUsd) *
      100
    ).toFixed(2),
  );

  const weeklyCalibrationGateEnabled =
    input.weeklyCalibrationGateEnabled ?? true;
  const brierScore =
    typeof input.brierScore === 'number' ? input.brierScore : null;
  const rocAuc = typeof input.rocAuc === 'number' ? input.rocAuc : null;

  let calibrationGateStatus: F79CalibrationGateStatus;
  let calibrationGatePassed: boolean;

  if (!weeklyCalibrationGateEnabled) {
    calibrationGateStatus = 'DISABLED';
    calibrationGatePassed = true;
  } else if (brierScore === null || rocAuc === null) {
    calibrationGateStatus = 'PENDING_METRICS';
    calibrationGatePassed = false;
  } else if (
    brierScore <= CALIBRATION_BRIER_MAX &&
    rocAuc >= CALIBRATION_ROC_AUC_MIN
  ) {
    calibrationGateStatus = 'PASS';
    calibrationGatePassed = true;
  } else {
    calibrationGateStatus = 'FAIL';
    calibrationGatePassed = false;
  }

  const benchmarkDigestSha256 = computeSha256AuditChecksum({
    tenantId,
    workloadType: input.workloadType,
    modelId: input.modelId,
    licenseId: input.licenseId,
    hardwareTier: input.hardwareTier,
    dutyCyclePct,
    monthlyGpuCostUsd,
    seatCount,
    proprietarySeatCostUsd,
    costPerSeatUsd,
    grossMarginPct,
    weeklyCalibrationGateEnabled,
    brierScore,
    rocAuc,
    calibrationGateStatus,
  });

  const attestationHmacSha256 = computeHmacSha256(
    signingSecret,
    `${F79_FEATURE_CODE}:${tenantId}:${benchmarkDigestSha256}`,
  );

  return {
    workloadType: input.workloadType,
    modelId: input.modelId,
    licenseId: input.licenseId,
    inApprovedMatrix,
    licenseVerifiedCommercialSafe: true,
    hardwareTier: input.hardwareTier,
    gpuLabel: hardwareSpec.gpuLabel,
    hourlyCostUsd: hardwareSpec.hourlyCostUsd,
    dutyCyclePct,
    effectiveMonthlyHours,
    monthlyGpuCostUsd,
    seatCount,
    proprietarySeatCostUsd,
    proprietaryMonthlySpendUsd,
    costPerSeatUsd,
    monthlySavingsUsd,
    grossMarginPct,
    weeklyCalibrationGateEnabled,
    brierScore,
    rocAuc,
    calibrationGateStatus,
    calibrationGatePassed,
    calibrationThresholds: {
      maxBrierScore: CALIBRATION_BRIER_MAX,
      minRocAuc: CALIBRATION_ROC_AUC_MIN,
    },
    benchmarkDigestSha256,
    attestationHmacSha256,
  };
}

@Injectable()
export class R26F79OpenWeightAiModelResearchService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch16StateRepository)
    private readonly repository: TypeOrmR26Batch16StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
    @Optional()
    @Inject(R26CloudEventBusService)
    private readonly cloudEventBus?: R26CloudEventBusService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F79_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createModelBenchmark(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateModelBenchmarkInput,
  ): Promise<
    | {
        record: R26StateRow;
        replayed: boolean;
        checkpointId: string | null;
        evaluation: F79ModelBenchmarkEvaluation;
        cloudEvent: ReturnType<typeof buildCloudEvent>;
        latencyMs: number;
      }
    | R26Ses2FallbackEnvelope
  > {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);

    if (this.resilience.isTenantDegraded(tenantId)) {
      return buildSes2FallbackEnvelope(
        F79_FEATURE_CODE,
        30,
        'Open-weight AI model research registry is in tenant-scoped degraded mode; existing benchmark baselines remain readable.',
      );
    }

    try {
      const { signingSecret } = this.envService.getValidatedConfig();
      const evaluation = evaluateOpenWeightModelBenchmark(
        tenantId,
        input,
        signingSecret,
      );

      const upsert = await this.repository.createIdempotent(F79_FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: evaluation.calibrationGatePassed ? 'ACTIVE' : 'DEGRADED',
        stage: `MODEL_BENCHMARK_${evaluation.calibrationGateStatus}`,
        unitsConsumed: 1,
        payloadJson: {
          input,
          evaluation,
        },
      });

      this.resilience.recordSuccess(tenantId);
      const latencyMs = Number((performance.now() - start).toFixed(3));
      const cloudEvent = buildCloudEvent({
        eventType: F79_EVENT_TYPE,
        source: `urn:meridian:r26:${F79_FEATURE_CODE.toLowerCase()}`,
        subject: upsert.record.id,
        data: {
          action: 'CREATED',
          tenantId,
          id: upsert.record.id,
          workloadType: evaluation.workloadType,
          modelId: evaluation.modelId,
          licenseId: evaluation.licenseId,
          hardwareTier: evaluation.hardwareTier,
          costPerSeatUsd: evaluation.costPerSeatUsd,
          grossMarginPct: evaluation.grossMarginPct,
          calibrationGateStatus: evaluation.calibrationGateStatus,
          benchmarkDigestSha256: evaluation.benchmarkDigestSha256,
        },
      });

      this.cloudEventBus?.publish(F79_FEATURE_CODE, cloudEvent);

      return {
        ...upsert,
        evaluation,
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

  public async listModelBenchmarks(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      F79_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F79_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
      approvedModels: APPROVED_COMMERCIAL_OPEN_WEIGHT_MODELS,
      quarantinedModels: QUARANTINED_NON_COMMERCIAL_MODELS,
      hardwareTiers: HARDWARE_TIER_SPECS,
      total: items.length,
      items,
    };
  }

  public async getModelBenchmark(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F79_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F79_FEATURE_CODE} model benchmark ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F79_FEATURE_CODE,
      tenantId,
      id,
    );
    return {
      feature: F79_FEATURE_CODE,
      record,
      checkpoints,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async updateModelBenchmark(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateModelBenchmarkInput,
  ) {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);

    const existing = await this.repository.findById(
      F79_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException(
        `${F79_FEATURE_CODE} model benchmark ${id} not found`,
      );
    }

    const existingInput = (existing.payloadJson.input ??
      {}) as CreateModelBenchmarkInput;
    const mergedInput: CreateModelBenchmarkInput = {
      ...existingInput,
      workloadType: input.workloadType ?? existingInput.workloadType,
      modelId: input.modelId ?? existingInput.modelId,
      licenseId: input.licenseId ?? existingInput.licenseId,
      hardwareTier: input.hardwareTier ?? existingInput.hardwareTier,
      seatCount: input.seatCount ?? existingInput.seatCount,
      proprietarySeatCostUsd:
        input.proprietarySeatCostUsd ?? existingInput.proprietarySeatCostUsd,
      dutyCyclePct: input.dutyCyclePct ?? existingInput.dutyCyclePct,
      brierScore:
        input.brierScore !== undefined
          ? input.brierScore
          : existingInput.brierScore,
      rocAuc: input.rocAuc !== undefined ? input.rocAuc : existingInput.rocAuc,
      weeklyCalibrationGateEnabled:
        input.weeklyCalibrationGateEnabled ??
        existingInput.weeklyCalibrationGateEnabled,
      notes: input.notes !== undefined ? input.notes : existingInput.notes,
    };

    const { signingSecret } = this.envService.getValidatedConfig();
    const evaluation = evaluateOpenWeightModelBenchmark(
      tenantId,
      mergedInput,
      signingSecret,
    );

    const nextStatus: R26StateStatus =
      input.status ??
      (evaluation.calibrationGatePassed ? 'ACTIVE' : 'DEGRADED');

    const updated = await this.repository.updateOptimistic(F79_FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      stage: `MODEL_BENCHMARK_UPDATED_${evaluation.calibrationGateStatus}`,
      unitsConsumed: 1,
      payloadJson: {
        input: mergedInput,
        evaluation,
      },
    });

    const cloudEvent = buildCloudEvent({
      eventType: F79_EVENT_TYPE,
      source: `urn:meridian:r26:${F79_FEATURE_CODE.toLowerCase()}`,
      subject: updated.id,
      data: {
        action: 'UPDATED',
        tenantId,
        id: updated.id,
        version: updated.version,
        modelId: evaluation.modelId,
        licenseId: evaluation.licenseId,
        hardwareTier: evaluation.hardwareTier,
        calibrationGateStatus: evaluation.calibrationGateStatus,
        benchmarkDigestSha256: evaluation.benchmarkDigestSha256,
      },
    });

    this.cloudEventBus?.publish(F79_FEATURE_CODE, cloudEvent);

    const latencyMs = Number((performance.now() - start).toFixed(3));
    return {
      feature: F79_FEATURE_CODE,
      record: updated,
      evaluation,
      cloudEvent,
      latencyMs,
    };
  }

  public async deleteModelBenchmark(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.repository.deleteCascading(
      F79_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );

    const cloudEvent = buildCloudEvent({
      eventType: F79_EVENT_TYPE,
      source: `urn:meridian:r26:${F79_FEATURE_CODE.toLowerCase()}`,
      subject: id,
      data: {
        action: 'DELETED',
        tenantId,
        id,
        checkpointsRemoved: result.checkpointsRemoved,
      },
    });

    this.cloudEventBus?.publish(F79_FEATURE_CODE, cloudEvent);

    return {
      ...result,
      cloudEvent,
    };
  }

  public async streamModelBenchmark(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F79_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F79_FEATURE_CODE} model benchmark ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F79_FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: cp.id,
        event: 'open_weight_model_benchmark_checkpoint',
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
      F79_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F79_FEATURE_CODE,
      tenantId,
      ...summary,
    };
  }
}
