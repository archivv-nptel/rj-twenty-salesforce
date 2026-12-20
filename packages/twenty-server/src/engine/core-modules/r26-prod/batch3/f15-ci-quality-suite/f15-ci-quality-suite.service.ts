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
  type CreateCiQualitySnapshotInput,
  type F15ContractCheck,
  type F15LoadBenchmark,
  type F15RegressionSuite,
  type UpdateCiQualitySnapshotInput,
} from 'src/engine/core-modules/r26-prod/batch3/f15-ci-quality-suite/f15-ci-quality-suite.schema';
import { TypeOrmR26Batch3StateRepository } from 'src/engine/core-modules/r26-prod/batch3/repositories/r26-batch3-state.repository';

export const F15_EVENT_TYPE =
  'com.meridian.r26.automated_contract_load_regression_ci_suite.v1';

export interface F15QualityGateEvaluation {
  verdict: 'PASSED' | 'FAILED';
  violations: string[];
  totalTestsPassed: number;
  totalTestsFailed: number;
  totalTestsSkipped: number;
  totalRuntimeSeconds: number;
  withinRuntimeSla: boolean;
  snapshotDigestSha256: string;
}

export interface F15ExecutionResult {
  feature: 'R26-F15';
  replayed: boolean;
  record: R26StateRow;
  evaluation: F15QualityGateEvaluation;
  latencyMs: number;
  degradedFallback: R26Ses2FallbackEnvelope | null;
  cloudEvent: R26CloudEvent;
}

function parseMajorMinor(semVer: string): { major: number; minor: number } {
  const [maj, min] = semVer.split('.').map((p) => Number.parseInt(p, 10));
  return { major: maj, minor: min };
}

/**
 * R26-F15: Automated Contract, Load & Regression CI Suite (Core-Unique, R26).
 * - SemVer contract compatibility gate (major match, minor >= expected, 0 breaking field removals)
 * - Load P95 regression delta & error-rate gate
 * - Zero-skip / zero-failure regression suite gate + < 8 min (480s) pipeline SLA check
 * - Deterministic SHA-256 quality snapshot digest persisted via TypeOrmR26Batch3StateRepository
 */
@Injectable()
export class R26F15CiQualitySuiteService {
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
      feature: 'R26-F15',
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public evaluateQualityGate(input: {
    maxPipelineSeconds: number;
    contractChecks: readonly F15ContractCheck[];
    loadBenchmarks: readonly F15LoadBenchmark[];
    regressionSuites: readonly F15RegressionSuite[];
  }): F15QualityGateEvaluation {
    const violations: string[] = [];

    for (const check of input.contractChecks) {
      const exp = parseMajorMinor(check.expectedSemVer);
      const obs = parseMajorMinor(check.observedSemVer);
      if (obs.major !== exp.major || obs.minor < exp.minor) {
        violations.push(
          `CONTRACT_SEMVER_INCOMPATIBLE:${check.contractId}(expected=${check.expectedSemVer},observed=${check.observedSemVer})`,
        );
      }
      if (check.breakingFieldsRemoved > 0) {
        violations.push(
          `CONTRACT_BREAKING_REMOVAL:${check.contractId}(removed=${check.breakingFieldsRemoved})`,
        );
      }
    }

    for (const bench of input.loadBenchmarks) {
      const regressionPct =
        ((bench.observedP95Ms - bench.baselineP95Ms) / bench.baselineP95Ms) *
        100;
      if (regressionPct > bench.maxAllowedRegressionPct) {
        violations.push(
          `LOAD_P95_REGRESSION:${bench.suiteName}(delta=${regressionPct.toFixed(1)}%>max=${bench.maxAllowedRegressionPct}%)`,
        );
      }
      if (bench.errorRatePct > bench.maxErrorRatePct) {
        violations.push(
          `LOAD_ERROR_RATE_EXCEEDED:${bench.suiteName}(${bench.errorRatePct}%>${bench.maxErrorRatePct}%)`,
        );
      }
    }

    let totalTestsPassed = 0;
    let totalTestsFailed = 0;
    let totalTestsSkipped = 0;
    let totalRuntimeSeconds = 0;

    for (const suite of input.regressionSuites) {
      totalTestsPassed += suite.passedCount;
      totalTestsFailed += suite.failedCount;
      totalTestsSkipped += suite.skippedCount;
      totalRuntimeSeconds += suite.durationSeconds;

      if (suite.passedCount === 0 && suite.failedCount === 0) {
        violations.push(`EMPTY_REGRESSION_SUITE:${suite.suiteName}`);
      }
      if (suite.failedCount > 0) {
        violations.push(
          `REGRESSION_FAILURE:${suite.suiteName}(failed=${suite.failedCount})`,
        );
      }
      if (suite.skippedCount > 0) {
        violations.push(
          `REGRESSION_SKIP_FORBIDDEN:${suite.suiteName}(skipped=${suite.skippedCount})`,
        );
      }
    }

    const roundedRuntime = Number(totalRuntimeSeconds.toFixed(2));
    const withinRuntimeSla = roundedRuntime <= input.maxPipelineSeconds;
    if (!withinRuntimeSla) {
      violations.push(
        `PIPELINE_RUNTIME_SLA_EXCEEDED(${roundedRuntime}s>${input.maxPipelineSeconds}s)`,
      );
    }

    const verdict = violations.length === 0 ? 'PASSED' : 'FAILED';
    const snapshotDigestSha256 = computeSha256AuditChecksum({
      verdict,
      violations,
      totalTestsPassed,
      totalTestsFailed,
      totalTestsSkipped,
      totalRuntimeSeconds: roundedRuntime,
    });

    return {
      verdict,
      violations,
      totalTestsPassed,
      totalTestsFailed,
      totalTestsSkipped,
      totalRuntimeSeconds: roundedRuntime,
      withinRuntimeSla,
      snapshotDigestSha256,
    };
  }

  public async recordCiSnapshot(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateCiQualitySnapshotInput,
  ): Promise<F15ExecutionResult> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const degradedFallback = isDegraded
      ? buildSes2FallbackEnvelope(
          'External CI artifact store degraded; using local hermetic evaluation snapshot',
          startedAt,
        )
      : null;

    const evaluation = this.evaluateQualityGate({
      maxPipelineSeconds: input.maxPipelineSeconds,
      contractChecks: input.contractChecks,
      loadBenchmarks: input.loadBenchmarks,
      regressionSuites: input.regressionSuites,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    const status = isDegraded
      ? 'DEGRADED'
      : evaluation.verdict === 'PASSED'
        ? 'COMPLETED'
        : 'FAILED';

    const payloadJson: Record<string, unknown> = {
      commitSha: input.commitSha,
      branchName: input.branchName,
      maxPipelineSeconds: input.maxPipelineSeconds,
      hermeticFixtures: input.hermeticFixtures,
      contractChecks: input.contractChecks,
      loadBenchmarks: input.loadBenchmarks,
      regressionSuites: input.regressionSuites,
      evaluation,
      latencyMs,
      degradedFallback,
    };

    let upsert: Awaited<ReturnType<typeof this.stateRepo.createIdempotent>>;
    try {
      upsert = await this.stateRepo.createIdempotent('R26-F15', {
        tenantId,
        idempotencyKey,
        status,
        payloadJson,
        actorId,
        stage:
          evaluation.verdict === 'PASSED'
            ? 'CI_QUALITY_GATE_PASSED'
            : 'CI_QUALITY_GATE_FAILED',
        unitsConsumed: Math.max(
          1,
          input.contractChecks.length +
            input.loadBenchmarks.length +
            input.regressionSuites.length,
        ),
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    this.resilience.recordSuccess(tenantId);

    const cloudEvent = buildCloudEvent({
      eventType: F15_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26/f15`,
      subject: upsert.record.id,
      data: {
        tenantId,
        recordId: upsert.record.id,
        replayed: upsert.replayed,
        commitSha: input.commitSha,
        verdict: evaluation.verdict,
        violationsCount: evaluation.violations.length,
        snapshotDigestSha256: evaluation.snapshotDigestSha256,
        latencyMs,
      },
    });

    return {
      feature: 'R26-F15',
      replayed: upsert.replayed,
      record: upsert.record,
      evaluation,
      latencyMs,
      degradedFallback,
      cloudEvent,
    };
  }

  public async listSnapshots(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.listByTenant('R26-F15', tenantId, limit);
  }

  public async getSnapshotById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.findById('R26-F15', tenantId, id);
  }

  public async updateSnapshot(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateCiQualitySnapshotInput,
  ): Promise<{ feature: 'R26-F15'; record: R26StateRow; latencyMs: number }> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const existing = await this.stateRepo.findById('R26-F15', tenantId, id);
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F15 CI snapshot ${id} not found`,
      });
    }

    const prev = existing.payloadJson;
    const maxPipelineSeconds =
      input.maxPipelineSeconds ??
      (typeof prev.maxPipelineSeconds === 'number'
        ? prev.maxPipelineSeconds
        : 480);
    const contractChecks =
      input.contractChecks ?? (prev.contractChecks as F15ContractCheck[]) ?? [];
    const loadBenchmarks =
      input.loadBenchmarks ?? (prev.loadBenchmarks as F15LoadBenchmark[]) ?? [];
    const regressionSuites =
      input.regressionSuites ??
      (prev.regressionSuites as F15RegressionSuite[]) ??
      [];

    const evaluation = this.evaluateQualityGate({
      maxPipelineSeconds,
      contractChecks,
      loadBenchmarks,
      regressionSuites,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    const updated = await this.stateRepo.updateOptimistic('R26-F15', {
      tenantId,
      id,
      expectedVersion: input.expectedVersion,
      status:
        input.status ??
        (evaluation.verdict === 'PASSED' ? 'COMPLETED' : 'FAILED'),
      actorId,
      stage:
        evaluation.verdict === 'PASSED'
          ? 'CI_QUALITY_GATE_REVERIFIED_PASSED'
          : 'CI_QUALITY_GATE_REVERIFIED_FAILED',
      unitsConsumed: 1,
      payloadJson: {
        ...prev,
        maxPipelineSeconds,
        contractChecks,
        loadBenchmarks,
        regressionSuites,
        evaluation,
        latencyMs,
      },
    });

    return { feature: 'R26-F15', record: updated, latencyMs };
  }

  public async deleteSnapshot(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.deleteCascading('R26-F15', tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.getUsageSummary('R26-F15', tenantId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    const record = await this.stateRepo.findById('R26-F15', tenantId, id);
    if (!record) {
      return null;
    }
    const checkpoints = await this.stateRepo.listCheckpoints(
      'R26-F15',
      tenantId,
      id,
    );
    const frames: {
      id: string;
      event: string;
      data: Record<string, unknown>;
    }[] = checkpoints.map((ckpt) => ({
      id: `${id}:${ckpt.sequenceNo}`,
      event: 'r26.f15.checkpoint',
      data: {
        feature: 'R26-F15',
        recordId: id,
        sequenceNo: ckpt.sequenceNo,
        stage: ckpt.stage,
        digestSha256: ckpt.digestSha256,
      },
    }));
    frames.push({
      id: `${id}:complete`,
      event: 'r26.f15.complete',
      data: {
        feature: 'R26-F15',
        recordId: id,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    });
    return formatSseStream(frames);
  }
}
