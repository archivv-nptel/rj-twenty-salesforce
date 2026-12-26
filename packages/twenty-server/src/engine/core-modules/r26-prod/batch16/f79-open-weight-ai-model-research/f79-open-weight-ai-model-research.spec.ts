import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  computeSha256AuditChecksum,
  normalizeForIdempotencyChecksum,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import { R26F79OpenWeightAiModelResearchController } from 'src/engine/core-modules/r26-prod/batch16/f79-open-weight-ai-model-research/f79-open-weight-ai-model-research.controller';
import {
  F79_EVENT_TYPE,
  F79_FEATURE_CODE,
} from 'src/engine/core-modules/r26-prod/batch16/f79-open-weight-ai-model-research/f79-open-weight-ai-model-research.schema';
import {
  APPROVED_COMMERCIAL_OPEN_WEIGHT_MODELS,
  HARDWARE_TIER_SPECS,
  QUARANTINED_NON_COMMERCIAL_MODELS,
  R26F79OpenWeightAiModelResearchService,
  evaluateOpenWeightModelBenchmark,
} from 'src/engine/core-modules/r26-prod/batch16/f79-open-weight-ai-model-research/f79-open-weight-ai-model-research.service';
import { type TypeOrmR26Batch16StateRepository } from 'src/engine/core-modules/r26-prod/batch16/repositories/r26-batch16-state.repository';
import {
  R26ProdAuthGuard,
  hashApiKeySha256,
  signR26Token,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { type R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createInMemoryBatch16Repo() {
  const rows = new Map<string, R26StateRow>();
  const checkpoints = new Map<
    string,
    Array<{
      id: string;
      tenantId: string;
      featureCode: string;
      resourceId: string;
      sequenceNo: number;
      stage: string;
      digestSha256: string;
      createdAt: Date;
    }>
  >();
  const ledger: Array<{
    tenantId: string;
    featureCode: string;
    resourceId: string;
    operation: string;
    unitsConsumed: number;
    actorId: string;
  }> = [];
  let seq = 0;

  const repo = {
    async createIdempotent(
      featureCode: string,
      input: {
        tenantId: string;
        actorId: string;
        idempotencyKey: string;
        status: R26StateStatus;
        stage?: string;
        unitsConsumed?: number;
        payloadJson: Record<string, unknown>;
      },
    ) {
      const auditChecksum = computeSha256AuditChecksum({
        featureCode,
        tenantId: input.tenantId,
        idempotencyKey: input.idempotencyKey,
        status: input.status,
        payloadJson: normalizeForIdempotencyChecksum(input.payloadJson),
      });

      for (const existing of rows.values()) {
        if (
          existing.tenantId === input.tenantId &&
          existing.idempotencyKey === input.idempotencyKey
        ) {
          if (existing.auditChecksum !== auditChecksum) {
            throw new ConflictException({
              code: 'IDEMPOTENCY_PAYLOAD_CONFLICT',
              message: `Idempotency-Key '${input.idempotencyKey}' already used with a different payload`,
            });
          }
          return { record: existing, replayed: true, checkpointId: null };
        }
      }

      seq += 1;
      const id = `f79-row-${seq}`;
      const now = new Date();
      const saved: R26StateRow = {
        id,
        tenantId: input.tenantId,
        idempotencyKey: input.idempotencyKey,
        status: input.status,
        version: 1,
        payloadJson: input.payloadJson,
        auditChecksum,
        createdBy: input.actorId,
        createdAt: now,
        updatedAt: now,
      };
      rows.set(id, saved);

      const cpId = `cp-${seq}-1`;
      checkpoints.set(id, [
        {
          id: cpId,
          tenantId: input.tenantId,
          featureCode,
          resourceId: id,
          sequenceNo: 1,
          stage: input.stage ?? 'CREATED',
          digestSha256: auditChecksum,
          createdAt: now,
        },
      ]);

      ledger.push({
        tenantId: input.tenantId,
        featureCode,
        resourceId: id,
        operation: 'CREATE',
        unitsConsumed: Math.max(1, Math.trunc(input.unitsConsumed ?? 1)),
        actorId: input.actorId,
      });

      return { record: saved, replayed: false, checkpointId: cpId };
    },

    async listByTenant(_featureCode: string, tenantId: string) {
      return Array.from(rows.values()).filter((r) => r.tenantId === tenantId);
    },

    async findById(_featureCode: string, tenantId: string, id: string) {
      const row = rows.get(id);
      if (!row || row.tenantId !== tenantId) {
        return null;
      }
      return row;
    },

    async updateOptimistic(
      featureCode: string,
      input: {
        id: string;
        tenantId: string;
        actorId: string;
        expectedVersion: number;
        status?: R26StateStatus;
        stage?: string;
        unitsConsumed?: number;
        payloadJson: Record<string, unknown>;
      },
    ) {
      const existing = rows.get(input.id);
      if (!existing || existing.tenantId !== input.tenantId) {
        throw new NotFoundException('Record not found');
      }
      if (existing.version !== input.expectedVersion) {
        throw new ConflictException({
          code: 'OPTIMISTIC_LOCK_CONFLICT',
          message: `Expected version ${input.expectedVersion}, found ${existing.version}`,
        });
      }
      const nextVersion = existing.version + 1;
      const nextStatus = input.status ?? existing.status;
      const nextChecksum = computeSha256AuditChecksum({
        featureCode,
        tenantId: input.tenantId,
        id: existing.id,
        version: nextVersion,
        status: nextStatus,
        payloadJson: input.payloadJson,
      });
      const updated: R26StateRow = {
        ...existing,
        version: nextVersion,
        status: nextStatus,
        payloadJson: input.payloadJson,
        auditChecksum: nextChecksum,
        updatedAt: new Date(),
      };
      rows.set(existing.id, updated);

      const cpList = checkpoints.get(existing.id) ?? [];
      cpList.push({
        id: `cp-${existing.id}-${cpList.length + 1}`,
        tenantId: input.tenantId,
        featureCode,
        resourceId: existing.id,
        sequenceNo: cpList.length + 1,
        stage: input.stage ?? 'UPDATED',
        digestSha256: nextChecksum,
        createdAt: new Date(),
      });
      checkpoints.set(existing.id, cpList);

      ledger.push({
        tenantId: input.tenantId,
        featureCode,
        resourceId: existing.id,
        operation: 'UPDATE',
        unitsConsumed: Math.max(1, Math.trunc(input.unitsConsumed ?? 1)),
        actorId: input.actorId,
      });

      return updated;
    },

    async deleteCascading(
      featureCode: string,
      tenantId: string,
      id: string,
      actorId: string,
    ) {
      const existing = rows.get(id);
      if (!existing || existing.tenantId !== tenantId) {
        throw new NotFoundException('Record not found');
      }
      const removedCps = (checkpoints.get(id) ?? []).length;
      checkpoints.delete(id);
      rows.delete(id);

      // Immutable ledger: DELETE never refunds prior units.
      ledger.push({
        tenantId,
        featureCode,
        resourceId: id,
        operation: 'DELETE',
        unitsConsumed: 0,
        actorId,
      });

      return { deleted: true as const, id, checkpointsRemoved: removedCps };
    },

    async listCheckpoints(_featureCode: string, tenantId: string, id: string) {
      return (checkpoints.get(id) ?? []).filter(
        (cp) => cp.tenantId === tenantId,
      );
    },

    async getUsageSummary(featureCode: string, tenantId: string) {
      const entries = ledger.filter(
        (e) => e.tenantId === tenantId && e.featureCode === featureCode,
      );
      return {
        totalUnits: entries.reduce((sum, e) => sum + e.unitsConsumed, 0),
        totalEvents: entries.length,
      };
    },
  };

  return {
    repo: repo as unknown as TypeOrmR26Batch16StateRepository,
    ledger,
  };
}

describe('R26-F79 Open-Weight AI Model Research', () => {
  const testEnvConfig = {
    signingSecret: 'test-signing-secret-f79-0123456789abcdef',
    encryptionSecret: 'test-encryption-secret-f79-0123456789abcd',
    issuer: 'meridian-r26-test',
    audience: 'twenty-server-r26',
  };

  const mockEnvService = {
    getValidatedConfig: () => testEnvConfig,
  } as unknown as R26ProdEnvService;

  const setup = () => {
    const emitted: Array<{ channel: string; event: unknown }> = [];
    const mockEmitter = {
      emit: (channel: string, event: unknown) => {
        emitted.push({ channel, event });
        return true;
      },
    };
    const cloudEventBus = new R26CloudEventBusService(mockEmitter as never);
    const { repo, ledger } = createInMemoryBatch16Repo();
    const service = new R26F79OpenWeightAiModelResearchService(
      repo,
      mockEnvService,
      cloudEventBus,
    );

    const apiKeyA = 'sk-r26-f79-tenant-a-key';
    const authGuard = new R26ProdAuthGuard(
      mockEnvService,
      {
        findActiveByHash: async (hash: string) => {
          if (hash === hashApiKeySha256(apiKeyA)) {
            return {
              id: 'key-a',
              workspaceId: 'tenant-a',
              name: 'Tenant A Key',
              keyHashSha256: hash,
              roles: ['operator'],
              expiresAt: new Date(Date.now() + 60_000),
            };
          }
          return null;
        },
      },
      {
        findActiveMembership: async (userId: string, workspaceId: string) => {
          if (userId === 'user-b' && workspaceId === 'tenant-b') {
            return {
              userId,
              workspaceId,
              roles: ['viewer'],
              active: true,
            };
          }
          return null;
        },
      },
    );

    const controller = new R26F79OpenWeightAiModelResearchController(
      authGuard,
      service,
    );

    const tokenBViewer = signR26Token(
      {
        sub: 'user-b',
        workspaceId: 'tenant-b',
        roles: ['viewer'],
        iss: testEnvConfig.issuer,
        aud: testEnvConfig.audience,
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      testEnvConfig.signingSecret,
    );

    return {
      service,
      controller,
      emitted,
      ledger,
      apiKeyA,
      tokenBViewer,
    };
  };

  it('approves commercial-safe Apache-2.0 / MIT models from the verified matrix', () => {
    expect(APPROVED_COMMERCIAL_OPEN_WEIGHT_MODELS.length).toBe(10);
    expect(QUARANTINED_NON_COMMERCIAL_MODELS.length).toBe(6);

    const commercialModels = [
      { modelId: 'Qwen3-30B-A3B', licenseId: 'Apache-2.0' },
      { modelId: 'Chronos-2', licenseId: 'Apache-2.0' },
      { modelId: 'LightGBM', licenseId: 'MIT' },
      { modelId: 'TabPFN-2', licenseId: 'Apache-2.0' },
    ];

    for (const model of commercialModels) {
      const result = evaluateOpenWeightModelBenchmark(
        'tenant-a',
        {
          workloadType: 'DEAL_RISK_SCORING',
          modelId: model.modelId,
          licenseId: model.licenseId,
          hardwareTier: 'BUDGET_A40',
          seatCount: 1_000,
          proprietarySeatCostUsd: 35,
          dutyCyclePct: 100,
          brierScore: 0.14,
          rocAuc: 0.88,
          weeklyCalibrationGateEnabled: true,
        },
        testEnvConfig.signingSecret,
      );

      expect(result.inApprovedMatrix).toBe(true);
      expect(result.licenseVerifiedCommercialSafe).toBe(true);
      expect(result.calibrationGateStatus).toBe('PASS');
      expect(result.grossMarginPct).toBeGreaterThan(95);
    }
  });

  it('hard-blocks quarantined non-commercial models and CC-BY-NC licenses with 400 NON_COMMERCIAL_LICENSE_TRAP', () => {
    const blockedCases = [
      { modelId: 'TabPFN-2.5', licenseId: 'Apache-2.0' },
      { modelId: 'TimesFM 3.0', licenseId: 'Apache-2.0' },
      { modelId: 'Moirai 2.0', licenseId: 'Apache-2.0' },
      { modelId: 'Jina Reranker v3.5', licenseId: 'Apache-2.0' },
      { modelId: 'Custom-CRM-LLM', licenseId: 'CC BY-NC 4.0' },
    ];

    for (const testCase of blockedCases) {
      try {
        evaluateOpenWeightModelBenchmark(
          'tenant-a',
          {
            workloadType: 'REVENUE_FORECASTING',
            modelId: testCase.modelId,
            licenseId: testCase.licenseId,
            hardwareTier: 'BALANCED_L40S',
            seatCount: 500,
            proprietarySeatCostUsd: 35,
            dutyCyclePct: 100,
            weeklyCalibrationGateEnabled: true,
          },
          testEnvConfig.signingSecret,
        );
        throw new Error(
          `Expected ${testCase.modelId} (${testCase.licenseId}) to be rejected`,
        );
      } catch (err) {
        expect(err).toBeInstanceOf(BadRequestException);
        const response = (err as BadRequestException).getResponse() as {
          code?: string;
        };
        expect(response.code).toBe('NON_COMMERCIAL_LICENSE_TRAP');
      }
    }
  });

  it('computes accurate unit economics and >95% gross margin across all 3 hardware tiers', () => {
    expect(HARDWARE_TIER_SPECS.BUDGET_A40.hourlyCostUsd).toBe(0.59);
    expect(HARDWARE_TIER_SPECS.BALANCED_L40S.hourlyCostUsd).toBe(1.09);
    expect(HARDWARE_TIER_SPECS.ENTERPRISE_H100_PCIE.hourlyCostUsd).toBe(2.89);

    const a40 = evaluateOpenWeightModelBenchmark(
      'tenant-a',
      {
        workloadType: 'CALL_EMAIL_ENRICHMENT',
        modelId: 'Qwen3.5-4B',
        licenseId: 'Apache-2.0',
        hardwareTier: 'BUDGET_A40',
        seatCount: 1_000,
        proprietarySeatCostUsd: 35,
        dutyCyclePct: 100,
        weeklyCalibrationGateEnabled: false,
      },
      testEnvConfig.signingSecret,
    );
    expect(a40.monthlyGpuCostUsd).toBeCloseTo(430.7, 2);
    expect(a40.grossMarginPct).toBeGreaterThan(95);

    const l40s = evaluateOpenWeightModelBenchmark(
      'tenant-a',
      {
        workloadType: 'CALL_EMAIL_ENRICHMENT',
        modelId: 'Qwen3-30B-A3B',
        licenseId: 'Apache-2.0',
        hardwareTier: 'BALANCED_L40S',
        seatCount: 1_000,
        proprietarySeatCostUsd: 35,
        dutyCyclePct: 100,
        weeklyCalibrationGateEnabled: false,
      },
      testEnvConfig.signingSecret,
    );
    expect(l40s.monthlyGpuCostUsd).toBeCloseTo(795.7, 2);
    expect(l40s.grossMarginPct).toBeGreaterThan(95);

    const h100 = evaluateOpenWeightModelBenchmark(
      'tenant-a',
      {
        workloadType: 'REVENUE_FORECASTING',
        modelId: 'Chronos-2',
        licenseId: 'Apache-2.0',
        hardwareTier: 'ENTERPRISE_H100_PCIE',
        seatCount: 2_000,
        proprietarySeatCostUsd: 35,
        dutyCyclePct: 100,
        weeklyCalibrationGateEnabled: false,
      },
      testEnvConfig.signingSecret,
    );
    expect(h100.monthlyGpuCostUsd).toBeCloseTo(2109.7, 2);
    expect(h100.grossMarginPct).toBeGreaterThan(95);
  });

  it('evaluates LightGBM weekly CI calibration gate (brierScore <= 0.18 && rocAuc >= 0.82)', () => {
    const pass = evaluateOpenWeightModelBenchmark(
      'tenant-a',
      {
        workloadType: 'DEAL_RISK_SCORING',
        modelId: 'LightGBM',
        licenseId: 'MIT',
        hardwareTier: 'BUDGET_A40',
        seatCount: 500,
        proprietarySeatCostUsd: 35,
        dutyCyclePct: 50,
        brierScore: 0.18,
        rocAuc: 0.82,
        weeklyCalibrationGateEnabled: true,
      },
      testEnvConfig.signingSecret,
    );
    expect(pass.calibrationGateStatus).toBe('PASS');
    expect(pass.calibrationGatePassed).toBe(true);

    const fail = evaluateOpenWeightModelBenchmark(
      'tenant-a',
      {
        workloadType: 'DEAL_RISK_SCORING',
        modelId: 'LightGBM',
        licenseId: 'MIT',
        hardwareTier: 'BUDGET_A40',
        seatCount: 500,
        proprietarySeatCostUsd: 35,
        dutyCyclePct: 50,
        brierScore: 0.21,
        rocAuc: 0.79,
        weeklyCalibrationGateEnabled: true,
      },
      testEnvConfig.signingSecret,
    );
    expect(fail.calibrationGateStatus).toBe('FAIL');
    expect(fail.calibrationGatePassed).toBe(false);
  });

  it('supports idempotent replay, 409 payload conflict, optimistic locking, SSE stream, CloudEvents, and immutable delete ledger', async () => {
    const { service, emitted, ledger } = setup();

    const payload = {
      workloadType: 'DEAL_RISK_SCORING' as const,
      modelId: 'LightGBM',
      licenseId: 'MIT',
      hardwareTier: 'BUDGET_A40' as const,
      seatCount: 1_000,
      proprietarySeatCostUsd: 35,
      dutyCyclePct: 100,
      brierScore: 0.15,
      rocAuc: 0.86,
      weeklyCalibrationGateEnabled: true,
    };

    const created = await service.createModelBenchmark(
      'tenant-a',
      'actor-1',
      'idem-f79-001',
      payload,
    );
    if ('degradedMode' in created) {
      throw new Error('Unexpected degraded fallback envelope');
    }
    expect(created.replayed).toBe(false);
    expect(created.record.version).toBe(1);
    expect(emitted.some((e) => e.channel === F79_EVENT_TYPE)).toBe(true);

    const replayed = await service.createModelBenchmark(
      'tenant-a',
      'actor-1',
      'idem-f79-001',
      payload,
    );
    if ('degradedMode' in replayed) {
      throw new Error('Unexpected degraded fallback envelope');
    }
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);

    await expect(
      service.createModelBenchmark('tenant-a', 'actor-1', 'idem-f79-001', {
        ...payload,
        hardwareTier: 'BALANCED_L40S',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Tenant isolation
    await expect(
      service.getModelBenchmark('tenant-b', created.record.id),
    ).rejects.toBeInstanceOf(NotFoundException);

    // Optimistic locking conflict
    await expect(
      service.updateModelBenchmark('tenant-a', 'actor-1', created.record.id, {
        expectedVersion: 99,
        brierScore: 0.12,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Valid update
    const updated = await service.updateModelBenchmark(
      'tenant-a',
      'actor-1',
      created.record.id,
      {
        expectedVersion: 1,
        brierScore: 0.12,
        rocAuc: 0.9,
      },
    );
    expect(updated.record.version).toBe(2);
    expect(updated.evaluation.calibrationGateStatus).toBe('PASS');

    // SSE stream
    const stream = await service.streamModelBenchmark(
      'tenant-a',
      created.record.id,
    );
    expect(stream).toContain('event: open_weight_model_benchmark_checkpoint');

    // Cascading delete preserves immutable usage ledger
    const usageBefore = await service.getUsageSummary('tenant-a');
    expect(usageBefore.totalUnits).toBe(2);

    const deleted = await service.deleteModelBenchmark(
      'tenant-a',
      'actor-1',
      created.record.id,
    );
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usageAfter = await service.getUsageSummary('tenant-a');
    expect(usageAfter.totalUnits).toBe(2);
    expect(usageAfter.totalEvents).toBe(3);
    expect(
      ledger.some(
        (entry) =>
          entry.featureCode === F79_FEATURE_CODE &&
          entry.operation === 'DELETE' &&
          entry.unitsConsumed === 0,
      ),
    ).toBe(true);
  });

  it('enforces degraded mode fallback and fail-closed R26ProdAuthGuard on controller', async () => {
    const { controller, apiKeyA, tokenBViewer } = setup();

    // Unauthenticated rejected
    await expect(controller.list({ headers: {} })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    // Viewer cannot toggle degraded mode (requires operator)
    await expect(
      controller.setDegradedMode(
        { headers: { authorization: `Bearer ${tokenBViewer}` } },
        { degraded: true },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Operator enables degraded mode for tenant-a
    const degradedResp = await controller.setDegradedMode(
      { headers: { 'x-api-key': apiKeyA } },
      { degraded: true },
    );
    expect(degradedResp.degradedMode).toBe(true);

    const fallback = await controller.create(
      { headers: { 'x-api-key': apiKeyA } },
      {
        workloadType: 'SAFETY_GUARDRAIL',
        modelId: 'Qwen3Guard-Stream',
        licenseId: 'Apache-2.0',
        hardwareTier: 'BUDGET_A40',
      },
      'idem-degraded-1',
    );
    expect(
      'degraded_fallback_used' in fallback && fallback.degraded_fallback_used,
    ).toBe(true);
  });
});
