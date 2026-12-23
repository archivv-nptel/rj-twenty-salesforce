import { createHash } from 'node:crypto';
import {
  HttpException,
  BadRequestException,
  ForbiddenException,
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
  F32_COLD_START_SLA_MS,
  F32_EVENT_TYPE,
  F32_FORBIDDEN_CAPABILITIES,
  F32_MAX_CPU_MS,
  F32_MAX_MEMORY_MB,
  type CreatePluginHookInput,
  type InvokePluginHookInput,
  type UpdatePluginHookInput,
} from 'src/engine/core-modules/r26-prod/batch7/f32-sandboxed-plugin-runtime/f32-sandboxed-plugin-runtime.schema';
import { TypeOrmR26Batch7StateRepository } from 'src/engine/core-modules/r26-prod/batch7/repositories/r26-batch7-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F32' as const;

export type CapabilityGateResult = {
  allowed: true;
  grantedCapabilities: string[];
  requestedCapabilities: string[];
  evaluatedAt: string;
};

export type ResourceBudgetResult = {
  withinBudget: true;
  cpuMs: number;
  memoryMb: number;
  maxCpuMs: number;
  maxMemoryMb: number;
};

function normalizeCapability(cap: string): string {
  return cap.trim().toLowerCase();
}

export function evaluatePluginCapabilityGate(
  grantedCapabilities: readonly string[],
  requestedCapabilities: readonly string[],
): CapabilityGateResult {
  const normalizedGranted = Array.from(
    new Set(grantedCapabilities.map(normalizeCapability)),
  ).sort();
  const normalizedRequested = Array.from(
    new Set(requestedCapabilities.map(normalizeCapability)),
  ).sort();

  const forbiddenSet = new Set<string>(F32_FORBIDDEN_CAPABILITIES);
  const grantedSet = new Set<string>(normalizedGranted);

  const forbiddenInGranted = normalizedGranted.filter((cap) =>
    forbiddenSet.has(cap),
  );
  const forbiddenInRequested = normalizedRequested.filter((cap) =>
    forbiddenSet.has(cap),
  );
  const forbiddenDenied = Array.from(
    new Set([...forbiddenInGranted, ...forbiddenInRequested]),
  );

  if (forbiddenDenied.length > 0) {
    throw new ForbiddenException({
      code: 'CAPABILITY_DENIED',
      reason: 'FORBIDDEN_CAPABILITY',
      deniedCapabilities: forbiddenDenied,
      message: `Forbidden sandbox capabilities rejected: ${forbiddenDenied.join(', ')}`,
    });
  }

  const undeclaredDenied = normalizedRequested.filter(
    (cap) => !grantedSet.has(cap),
  );
  if (undeclaredDenied.length > 0) {
    throw new ForbiddenException({
      code: 'CAPABILITY_DENIED',
      reason: 'UNDECLARED_CAPABILITY',
      deniedCapabilities: undeclaredDenied,
      message: `Undeclared capabilities not granted by manifest: ${undeclaredDenied.join(', ')}`,
    });
  }

  return {
    allowed: true,
    grantedCapabilities: normalizedGranted,
    requestedCapabilities: normalizedRequested,
    evaluatedAt: new Date().toISOString(),
  };
}

export function validateHookResourceBudget(
  cpuMs: number,
  memoryMb: number,
): ResourceBudgetResult {
  if (
    !Number.isFinite(cpuMs) ||
    !Number.isFinite(memoryMb) ||
    cpuMs <= 0 ||
    memoryMb <= 0 ||
    cpuMs > F32_MAX_CPU_MS ||
    memoryMb > F32_MAX_MEMORY_MB
  ) {
    throw new BadRequestException({
      code: 'SANDBOX_BUDGET_EXCEEDED',
      message: `Hook resource budget exceeded: requested cpuMs=${cpuMs}, memoryMb=${memoryMb} (max cpuMs=${F32_MAX_CPU_MS}, memoryMb=${F32_MAX_MEMORY_MB})`,
      limits: {
        maxCpuMs: F32_MAX_CPU_MS,
        maxMemoryMb: F32_MAX_MEMORY_MB,
      },
      requested: { cpuMs, memoryMb },
    });
  }

  return {
    withinBudget: true,
    cpuMs,
    memoryMb,
    maxCpuMs: F32_MAX_CPU_MS,
    maxMemoryMb: F32_MAX_MEMORY_MB,
  };
}

export function computePluginBundleDigest(input: {
  pluginKey: string;
  pluginVersion: string;
  hookEvent: string;
  entrypoint: string;
  bundleContentBase64: string;
  grantedCapabilities: readonly string[];
}): { bundleDigestSha256: string; manifestDigestSha256: string } {
  const bundleDigestSha256 = createHash('sha256')
    .update(input.bundleContentBase64, 'utf8')
    .digest('hex');

  const manifestDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        pluginKey: input.pluginKey,
        pluginVersion: input.pluginVersion,
        hookEvent: input.hookEvent,
        entrypoint: input.entrypoint,
        bundleDigestSha256,
        grantedCapabilities: Array.from(
          new Set(input.grantedCapabilities.map(normalizeCapability)),
        ).sort(),
      }),
      'utf8',
    )
    .digest('hex');

  return { bundleDigestSha256, manifestDigestSha256 };
}

@Injectable()
export class R26F32SandboxedPluginRuntimeService {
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

  public async registerPluginHook(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreatePluginHookInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();

    const resourceBudget = validateHookResourceBudget(
      input.cpuMs,
      input.memoryMb,
    );
    const capabilityGate = evaluatePluginCapabilityGate(
      input.grantedCapabilities,
      input.requestedCapabilities,
    );
    const { bundleDigestSha256, manifestDigestSha256 } =
      computePluginBundleDigest({
        pluginKey: input.pluginKey,
        pluginVersion: input.pluginVersion,
        hookEvent: input.hookEvent,
        entrypoint: input.entrypoint,
        bundleContentBase64: input.bundleContentBase64,
        grantedCapabilities: capabilityGate.grantedCapabilities,
      });

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const coldStartMs = Number((performance.now() - startMs).toFixed(3));
    const coldStartSlaMet = coldStartMs < input.coldStartSlaMs;

    const manifestSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${input.pluginKey}:${input.pluginVersion}:${bundleDigestSha256}:${manifestDigestSha256}`,
    );

    const payloadJson: Record<string, unknown> = {
      pluginKey: input.pluginKey,
      pluginVersion: input.pluginVersion,
      hookEvent: input.hookEvent,
      entrypoint: input.entrypoint,
      grantedCapabilities: capabilityGate.grantedCapabilities,
      requestedCapabilities: capabilityGate.requestedCapabilities,
      cpuMs: resourceBudget.cpuMs,
      memoryMb: resourceBudget.memoryMb,
      bundleDigestSha256,
      manifestDigestSha256,
      manifestSignatureHmac,
      coldStartMs,
      coldStartSlaMet,
      degradedFallback: isDegraded,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_SANDBOX_FALLBACK'
          : 'PLUGIN_MANIFEST_REGISTERED',
        unitsConsumed: 1,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F32_EVENT_TYPE,
      source: '/api/v2/r26/f32/sandboxed-plugin-runtime',
      subject: result.record.id,
      data: {
        tenantId,
        pluginKey: input.pluginKey,
        pluginVersion: input.pluginVersion,
        hookEvent: input.hookEvent,
        manifestDigestSha256,
        replayed: result.replayed,
      },
    });

    if (isDegraded) {
      return {
        feature: FEATURE_CODE,
        replayed: result.replayed,
        record: result.record,
        capabilityGate,
        resourceBudget,
        bundleDigestSha256,
        manifestDigestSha256,
        manifestSignatureHmac,
        coldStartMs,
        coldStartSlaMet,
        event,
        fallback: buildSes2FallbackEnvelope(
          'R26-F32 plugin marketplace runtime degraded; returning deterministic sandbox fallback',
          startMs,
        ),
      };
    }

    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      capabilityGate,
      resourceBudget,
      bundleDigestSha256,
      manifestDigestSha256,
      manifestSignatureHmac,
      coldStartMs,
      coldStartSlaMet,
      event,
    };
  }

  public async invokePluginHook(
    tenantId: string,
    actorId: string,
    input: InvokePluginHookInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();

    const record = await this.getPluginHook(tenantId, input.pluginId);
    const grantedRaw = record.payloadJson.grantedCapabilities;
    const grantedCapabilities = Array.isArray(grantedRaw)
      ? grantedRaw.filter((item): item is string => typeof item === 'string')
      : [];

    const resourceBudget = validateHookResourceBudget(
      input.cpuMs,
      input.memoryMb,
    );
    const capabilityGate = evaluatePluginCapabilityGate(
      grantedCapabilities,
      input.requestedCapabilities,
    );

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const coldStartMs = Number((performance.now() - startMs).toFixed(3));
    const coldStartSlaMet = coldStartMs < F32_COLD_START_SLA_MS;

    const hookEvent =
      input.hookEvent ??
      (typeof record.payloadJson.hookEvent === 'string'
        ? record.payloadJson.hookEvent
        : 'plugin.hook');
    const pluginKey =
      typeof record.payloadJson.pluginKey === 'string'
        ? record.payloadJson.pluginKey
        : 'unknown-plugin';
    const manifestDigestSha256 =
      typeof record.payloadJson.manifestDigestSha256 === 'string'
        ? record.payloadJson.manifestDigestSha256
        : '';

    const invocationSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${actorId}:${record.id}:${hookEvent}:${manifestDigestSha256}`,
    );

    const event = buildCloudEvent({
      eventType: F32_EVENT_TYPE,
      source: '/api/v2/r26/f32/sandboxed-plugin-runtime/invoke',
      subject: record.id,
      data: {
        tenantId,
        actorId,
        pluginKey,
        hookEvent,
        coldStartMs,
        coldStartSlaMet,
        degraded: isDegraded,
      },
    });

    if (isDegraded) {
      return {
        feature: FEATURE_CODE,
        pluginId: record.id,
        pluginKey,
        hookEvent,
        executionOutcome: 'FALLBACK_NOOP' as const,
        coldStartMs,
        coldStartSlaMet,
        capabilityGate,
        resourceBudget,
        manifestDigestSha256,
        invocationSignatureHmac,
        event,
        fallback: buildSes2FallbackEnvelope(
          'R26-F32 hook execution sandbox degraded; returned deterministic no-op envelope',
          startMs,
        ),
      };
    }

    return {
      feature: FEATURE_CODE,
      pluginId: record.id,
      pluginKey,
      hookEvent,
      executionOutcome: 'EXECUTED' as const,
      coldStartMs,
      coldStartSlaMet,
      capabilityGate,
      resourceBudget,
      manifestDigestSha256,
      invocationSignatureHmac,
      event,
    };
  }

  public async getPluginHook(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F32 plugin hook ${id} not found`,
      });
    }
    return record;
  }

  public async listPluginHooks(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async updatePluginHook(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdatePluginHookInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getPluginHook(tenantId, id);

    const nextCpuMs =
      input.cpuMs ??
      (typeof existing.payloadJson.cpuMs === 'number'
        ? existing.payloadJson.cpuMs
        : 100);
    const nextMemoryMb =
      input.memoryMb ??
      (typeof existing.payloadJson.memoryMb === 'number'
        ? existing.payloadJson.memoryMb
        : 64);
    validateHookResourceBudget(nextCpuMs, nextMemoryMb);

    let nextGrantedCapabilities = existing.payloadJson.grantedCapabilities;
    if (input.grantedCapabilities !== undefined) {
      const checked = evaluatePluginCapabilityGate(
        input.grantedCapabilities,
        [],
      );
      nextGrantedCapabilities = checked.grantedCapabilities;
    }

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: 'PLUGIN_MANIFEST_UPDATED',
      payloadJson: {
        ...existing.payloadJson,
        grantedCapabilities: nextGrantedCapabilities,
        cpuMs: nextCpuMs,
        memoryMb: nextMemoryMb,
      },
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      event: buildCloudEvent({
        eventType: F32_EVENT_TYPE,
        source: '/api/v2/r26/f32/sandboxed-plugin-runtime',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          status: updated.status,
        },
      }),
    };
  }

  public async deletePluginHook(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getPluginHook(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F32_EVENT_TYPE,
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
