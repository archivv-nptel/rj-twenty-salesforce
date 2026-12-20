import {
  BadRequestException,
  Injectable,
  NotFoundException,
  HttpException,
} from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeSha256AuditChecksum,
  encryptAes256Gcm,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26CloudEvent,
  type R26EncryptedEnvelope,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateAiRouterDlpInput,
  type F10ModelCandidate,
  type UpdateAiRouterDlpInput,
} from 'src/engine/core-modules/r26-prod/batch2/f10-ai-router-dlp/f10-ai-router-dlp.schema';
import { TypeOrmR26Batch2StateRepository } from 'src/engine/core-modules/r26-prod/batch2/repositories/r26-batch2-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export const F10_EVENT_TYPE =
  'com.meridian.r26.r38_unified_ai_router_dlp_guardrails.v1';

export type F10DlpSeverity = 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface F10DlpFinding {
  category: 'EMAIL' | 'SSN' | 'PAYMENT_CARD' | 'API_SECRET' | 'PHONE';
  severity: F10DlpSeverity;
  count: number;
}

export interface F10DlpScanResult {
  sanitizedPrompt: string;
  findings: F10DlpFinding[];
  hasHighSeverity: boolean;
  totalRedactions: number;
}

export interface F10ParetoRoutingDecision {
  selectedModel: F10ModelCandidate;
  estimatedRequestCostUsd: number;
  paretoFrontierIds: string[];
  rejectedCount: number;
  selectionReason: string;
}

export interface F10ExecutionResult {
  feature: 'R26-F10';
  replayed: boolean;
  record: R26StateRow;
  dlpSummary: {
    findings: F10DlpFinding[];
    hasHighSeverity: boolean;
    totalRedactions: number;
    sanitizedPromptDigestSha256: string;
  };
  routingDecision: F10ParetoRoutingDecision;
  encryptedTraceEnvelope: R26EncryptedEnvelope;
  latencyMs: number;
  degradedFallback: R26Ses2FallbackEnvelope | null;
  cloudEvent: R26CloudEvent;
}

const DLP_RULES: readonly {
  category: F10DlpFinding['category'];
  severity: F10DlpSeverity;
  pattern: RegExp;
  replacement: string;
}[] = [
  {
    category: 'API_SECRET',
    severity: 'CRITICAL',
    pattern:
      /\b(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g,
    replacement: '[REDACTED_SECRET]',
  },
  {
    category: 'SSN',
    severity: 'CRITICAL',
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
    replacement: '[REDACTED_SSN]',
  },
  {
    category: 'PAYMENT_CARD',
    severity: 'HIGH',
    pattern: /\b(?:\d[ -]*?){13,16}\b/g,
    replacement: '[REDACTED_CARD]',
  },
  {
    category: 'EMAIL',
    severity: 'MEDIUM',
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: '[REDACTED_EMAIL]',
  },
  {
    category: 'PHONE',
    severity: 'MEDIUM',
    pattern:
      /\b(?:\+?\d{1,3}[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}\b/g,
    replacement: '[REDACTED_PHONE]',
  },
];

/**
 * R26-F10: R38 Unified AI Router & DLP Guardrails (OWN-04).
 * - Real PII & secret DLP redaction engine (CRITICAL/HIGH/MEDIUM findings, optional fail-closed block)
 * - Pareto-optimal cost-latency-quality model selection over candidate LLMs
 * - AES-256-GCM authenticated encryption of prompt/routing traces using validated env key
 * - Live TypeORM persistence via TypeOrmR26Batch2StateRepository (zero in-memory domain stores)
 */
@Injectable()
export class R26F10AiRouterDlpService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly stateRepo: TypeOrmR26Batch2StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: 'R26-F10',
      tenantId,
      degraded: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public scanAndRedactDlp(promptText: string): F10DlpScanResult {
    let sanitizedPrompt = promptText;
    const findings: F10DlpFinding[] = [];
    let totalRedactions = 0;

    for (const rule of DLP_RULES) {
      const matches = sanitizedPrompt.match(rule.pattern);
      if (matches && matches.length > 0) {
        findings.push({
          category: rule.category,
          severity: rule.severity,
          count: matches.length,
        });
        totalRedactions += matches.length;
        sanitizedPrompt = sanitizedPrompt.replace(
          rule.pattern,
          rule.replacement,
        );
      }
    }

    const hasHighSeverity = findings.some(
      (f) => f.severity === 'HIGH' || f.severity === 'CRITICAL',
    );

    return {
      sanitizedPrompt,
      findings,
      hasHighSeverity,
      totalRedactions,
    };
  }

  public selectParetoOptimalModel(input: {
    candidates: readonly F10ModelCandidate[];
    estimatedTokens: number;
    maxCostUsd: number;
    maxLatencyMs: number;
    minQualityScore: number;
    preferLocalOnly?: boolean;
  }): F10ParetoRoutingDecision {
    const tokenFactor = input.estimatedTokens / 1000;

    const pool = input.preferLocalOnly
      ? input.candidates.filter((c) => c.provider === 'local-vllm')
      : [...input.candidates];

    const effectivePool = pool.length > 0 ? pool : [...input.candidates];

    const qualifying = effectivePool.filter((c) => {
      const cost = c.costPer1kTokensUsd * tokenFactor;
      return (
        cost <= input.maxCostUsd &&
        c.p95LatencyMs <= input.maxLatencyMs &&
        c.qualityScore >= input.minQualityScore
      );
    });

    const candidatesToRank = qualifying.length > 0 ? qualifying : effectivePool;
    const rejectedCount = effectivePool.length - qualifying.length;

    // Compute Pareto frontier: no other candidate is <= cost, <= latency, >= quality with at least one strict improvement
    const frontier = candidatesToRank.filter((a) => {
      const aCost = a.costPer1kTokensUsd * tokenFactor;
      return !candidatesToRank.some((b) => {
        if (b.modelId === a.modelId && b.provider === a.provider) {
          return false;
        }
        const bCost = b.costPer1kTokensUsd * tokenFactor;
        const noWorse =
          bCost <= aCost &&
          b.p95LatencyMs <= a.p95LatencyMs &&
          b.qualityScore >= a.qualityScore;
        const strictlyBetter =
          bCost < aCost ||
          b.p95LatencyMs < a.p95LatencyMs ||
          b.qualityScore > a.qualityScore;
        return noWorse && strictlyBetter;
      });
    });

    const rankedFrontier = [...frontier].sort((a, b) => {
      const scoreA =
        a.qualityScore * 0.55 -
        a.costPer1kTokensUsd * tokenFactor * 0.25 -
        (a.p95LatencyMs / 10_000) * 0.2;
      const scoreB =
        b.qualityScore * 0.55 -
        b.costPer1kTokensUsd * tokenFactor * 0.25 -
        (b.p95LatencyMs / 10_000) * 0.2;
      return scoreB - scoreA || a.modelId.localeCompare(b.modelId);
    });

    const selectedModel = rankedFrontier[0];
    const estimatedRequestCostUsd = Number(
      (selectedModel.costPer1kTokensUsd * tokenFactor).toFixed(6),
    );

    return {
      selectedModel,
      estimatedRequestCostUsd,
      paretoFrontierIds: rankedFrontier.map(
        (m) => `${m.provider}:${m.modelId}`,
      ),
      rejectedCount,
      selectionReason:
        qualifying.length > 0
          ? 'PARETO_OPTIMAL_WITHIN_SLO_AND_BUDGET'
          : 'FALLBACK_BEST_AVAILABLE_CANDIDATE',
    };
  }

  public async routeAndGuardPrompt(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateAiRouterDlpInput,
  ): Promise<F10ExecutionResult> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const dlp = this.scanAndRedactDlp(input.promptText);
    if (input.dlpMode === 'BLOCK_ON_HIGH_SEVERITY' && dlp.hasHighSeverity) {
      throw new BadRequestException({
        code: 'DLP_HIGH_SEVERITY_BLOCKED',
        message:
          'Prompt blocked by R38 DLP guardrail due to high/critical sensitive entities',
        findings: dlp.findings,
      });
    }

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const degradedFallback = isDegraded
      ? buildSes2FallbackEnvelope(
          'External AI gateway degraded; routing constrained to local-vllm fallback tier',
          startedAt,
        )
      : null;

    const routingDecision = this.selectParetoOptimalModel({
      candidates: input.candidates,
      estimatedTokens: input.estimatedTokens,
      maxCostUsd: input.maxCostUsd,
      maxLatencyMs: input.maxLatencyMs,
      minQualityScore: input.minQualityScore,
      preferLocalOnly: isDegraded,
    });

    const { encryptionSecret } = this.envService.getValidatedConfig();
    const sanitizedPromptDigestSha256 = computeSha256AuditChecksum({
      sanitizedPrompt: dlp.sanitizedPrompt,
      workflowName: input.workflowName,
    });

    // Encrypt the sanitized prompt + routing trace at rest with AES-256-GCM (never store raw plaintext PII)
    const encryptedTraceEnvelope = encryptAes256Gcm(
      encryptionSecret,
      JSON.stringify({
        workflowName: input.workflowName,
        sanitizedPrompt: dlp.sanitizedPrompt,
        selectedModel: routingDecision.selectedModel,
        findings: dlp.findings,
      }),
    );

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    const payloadJson: Record<string, unknown> = {
      workflowName: input.workflowName,
      estimatedTokens: input.estimatedTokens,
      maxCostUsd: input.maxCostUsd,
      maxLatencyMs: input.maxLatencyMs,
      minQualityScore: input.minQualityScore,
      dlpMode: input.dlpMode,
      candidates: input.candidates,
      dlpSummary: {
        findings: dlp.findings,
        hasHighSeverity: dlp.hasHighSeverity,
        totalRedactions: dlp.totalRedactions,
        sanitizedPromptDigestSha256,
      },
      routingDecision,
      encryptedTraceEnvelope,
      latencyMs,
      degradedFallback,
    };

    let upsert: Awaited<ReturnType<typeof this.stateRepo.createIdempotent>>;
    try {
      upsert = await this.stateRepo.createIdempotent('R26-F10', {
        tenantId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        actorId,
        stage: isDegraded ? 'DEGRADED_LOCAL_ROUTED' : 'DLP_VERIFIED_AND_ROUTED',
        unitsConsumed: Math.max(1, Math.ceil(input.estimatedTokens / 1000)),
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    this.resilience.recordSuccess(tenantId);

    const cloudEvent = buildCloudEvent({
      eventType: F10_EVENT_TYPE,
      source: `/tenants/${tenantId}/r26/f10`,
      subject: upsert.record.id,
      data: {
        tenantId,
        recordId: upsert.record.id,
        replayed: upsert.replayed,
        selectedProvider: routingDecision.selectedModel.provider,
        selectedModelId: routingDecision.selectedModel.modelId,
        totalRedactions: dlp.totalRedactions,
        sanitizedPromptDigestSha256,
        latencyMs,
      },
    });

    return {
      feature: 'R26-F10',
      replayed: upsert.replayed,
      record: upsert.record,
      dlpSummary: {
        findings: dlp.findings,
        hasHighSeverity: dlp.hasHighSeverity,
        totalRedactions: dlp.totalRedactions,
        sanitizedPromptDigestSha256,
      },
      routingDecision,
      encryptedTraceEnvelope,
      latencyMs,
      degradedFallback,
      cloudEvent,
    };
  }

  public async listTraces(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.listByTenant('R26-F10', tenantId, limit);
  }

  public async getTraceById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.findById('R26-F10', tenantId, id);
  }

  public async updateRoutingPolicy(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateAiRouterDlpInput,
  ): Promise<{ feature: 'R26-F10'; record: R26StateRow; latencyMs: number }> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const existing = await this.stateRepo.findById('R26-F10', tenantId, id);
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F10 routing trace ${id} not found`,
      });
    }

    const prev = existing.payloadJson;
    const candidates =
      input.candidates ?? (prev.candidates as F10ModelCandidate[]) ?? [];
    const estimatedTokens =
      typeof prev.estimatedTokens === 'number' ? prev.estimatedTokens : 1200;
    const maxCostUsd =
      input.maxCostUsd ??
      (typeof prev.maxCostUsd === 'number' ? prev.maxCostUsd : 0.25);
    const maxLatencyMs =
      input.maxLatencyMs ??
      (typeof prev.maxLatencyMs === 'number' ? prev.maxLatencyMs : 2500);
    const minQualityScore =
      input.minQualityScore ??
      (typeof prev.minQualityScore === 'number' ? prev.minQualityScore : 0.75);

    const routingDecision =
      candidates.length > 0
        ? this.selectParetoOptimalModel({
            candidates,
            estimatedTokens,
            maxCostUsd,
            maxLatencyMs,
            minQualityScore,
          })
        : prev.routingDecision;

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    const updated = await this.stateRepo.updateOptimistic('R26-F10', {
      tenantId,
      id,
      expectedVersion: input.expectedVersion,
      status: input.status,
      actorId,
      stage: 'ROUTING_POLICY_UPDATED',
      unitsConsumed: 1,
      payloadJson: {
        ...prev,
        maxCostUsd,
        maxLatencyMs,
        minQualityScore,
        dlpMode: input.dlpMode ?? prev.dlpMode,
        candidates,
        routingDecision,
        latencyMs,
      },
    });

    return { feature: 'R26-F10', record: updated, latencyMs };
  }

  public async deleteTrace(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.deleteCascading('R26-F10', tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.stateRepo.getUsageSummary('R26-F10', tenantId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    const record = await this.stateRepo.findById('R26-F10', tenantId, id);
    if (!record) {
      return null;
    }
    const checkpoints = await this.stateRepo.listCheckpoints(
      'R26-F10',
      tenantId,
      id,
    );
    const frames: {
      id: string;
      event: string;
      data: Record<string, unknown>;
    }[] = checkpoints.map((ckpt) => ({
      id: `${id}:${ckpt.sequenceNo}`,
      event: 'r26.f10.checkpoint',
      data: {
        feature: 'R26-F10',
        recordId: id,
        sequenceNo: ckpt.sequenceNo,
        stage: ckpt.stage,
        digestSha256: ckpt.digestSha256,
      },
    }));
    frames.push({
      id: `${id}:complete`,
      event: 'r26.f10.complete',
      data: {
        feature: 'R26-F10',
        recordId: id,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    });
    return formatSseStream(frames);
  }
}
