import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import { decryptAes256Gcm } from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type R26Batch2CheckpointEntity,
  type R26Batch2UsageLedgerEntity,
  type R26F06HybridSearchStateEntity,
  type R26F07WebRtcDialerStateEntity,
  type R26F08CrmMigratorStateEntity,
  type R26F09RebacIsolationStateEntity,
  type R26F10AiRouterDlpStateEntity,
} from 'src/engine/core-modules/r26-prod/batch2/entities/r26-batch2.entities';
import { R26F10AiRouterDlpController } from 'src/engine/core-modules/r26-prod/batch2/f10-ai-router-dlp/f10-ai-router-dlp.controller';
import { R26F10AiRouterDlpService } from 'src/engine/core-modules/r26-prod/batch2/f10-ai-router-dlp/f10-ai-router-dlp.service';
import { TypeOrmR26Batch2StateRepository } from 'src/engine/core-modules/r26-prod/batch2/repositories/r26-batch2-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockTypeOrmRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  const repo = {
    create: jest.fn((partial: Partial<T>) => ({ ...partial }) as T),
    save: jest.fn(async (entity: T) => {
      const now = new Date();
      const saved = {
        ...entity,
        id: entity.id ?? randomUUID(),
        createdAt: now,
        updatedAt: now,
      } as T;
      const idx = rows.findIndex((r) => r.id === saved.id);
      if (idx >= 0) {
        rows[idx] = saved;
      } else {
        rows.push(saved);
      }
      return saved;
    }),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return (
        rows.find((r) =>
          Object.entries(where).every(
            ([k, v]) => (r as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(
      async ({
        where,
        take,
      }: {
        where?: Record<string, unknown>;
        take?: number;
      }) => {
        const filtered = where
          ? rows.filter((r) =>
              Object.entries(where).every(
                ([k, v]) => (r as Record<string, unknown>)[k] === v,
              ),
            )
          : [...rows];
        return typeof take === 'number' ? filtered.slice(0, take) : filtered;
      },
    ),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        partial: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          const match = Object.entries(criteria).every(
            ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
          );
          if (match) {
            rows[i] = { ...rows[i], ...partial, updatedAt: new Date() } as T;
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const match = Object.entries(criteria).every(
          ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
        );
        if (match) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
  return repo as unknown as Repository<T> & {
    save: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
}

describe('R26-F10 R38 Unified AI Router & DLP Guardrails (4-Layer Production)', () => {
  const SECRET = 'f10-ai-router-dlp-test-signing-secret-32chars!!';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let f10Repo: ReturnType<
    typeof createMockTypeOrmRepo<R26F10AiRouterDlpStateEntity>
  >;
  let ledgerRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch2UsageLedgerEntity>
  >;
  let checkpointRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch2CheckpointEntity>
  >;
  let stateRepo: TypeOrmR26Batch2StateRepository;
  let service: R26F10AiRouterDlpService;
  let controller: R26F10AiRouterDlpController;

  const makeToken = (tenantId: string, actorId: string, roles: string[]) => {
    const now = Math.floor(Date.now() / 1000);
    return signR26Token(
      {
        sub: actorId,
        workspaceId: tenantId,
        roles: roles as ('viewer' | 'member' | 'operator' | 'admin')[],
        iss: 'rj-twenty-salesforce',
        aud: 'meridian-r26-api',
        exp: now + 3600,
      },
      SECRET,
    );
  };

  const makeReq = (token?: string): R26AuthRequestLike => ({
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

  const sampleCandidates = () => [
    {
      provider: 'google' as const,
      modelId: 'gemini-2.5-flash',
      costPer1kTokensUsd: 0.0005,
      p95LatencyMs: 420,
      qualityScore: 0.91,
      supportsStructuredOutput: true,
      maxContextTokens: 1_000_000,
    },
    {
      provider: 'openai' as const,
      modelId: 'expensive-slow-model',
      costPer1kTokensUsd: 0.08,
      p95LatencyMs: 3200,
      qualityScore: 0.89,
      supportsStructuredOutput: true,
      maxContextTokens: 128_000,
    },
    {
      provider: 'local-vllm' as const,
      modelId: 'qwen-32b-instruct',
      costPer1kTokensUsd: 0.0001,
      p95LatencyMs: 350,
      qualityScore: 0.82,
      supportsStructuredOutput: true,
      maxContextTokens: 64_000,
    },
  ];

  beforeEach(() => {
    envService = new R26ProdEnvService({
      get: (key: string) => (key === 'APP_SECRET' ? SECRET : undefined),
    });
    authGuard = new R26ProdAuthGuard(
      envService,
      {
        findActiveByHash: jest.fn(async () => null),
      },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles: (userId.startsWith('op')
              ? ['operator']
              : userId.startsWith('viewer')
                ? ['viewer']
                : ['member']) as ('viewer' | 'member' | 'operator' | 'admin')[],
          }),
        ),
      },
    );

    f10Repo = createMockTypeOrmRepo<R26F10AiRouterDlpStateEntity>();
    ledgerRepo = createMockTypeOrmRepo<R26Batch2UsageLedgerEntity>();
    checkpointRepo = createMockTypeOrmRepo<R26Batch2CheckpointEntity>();

    stateRepo = new TypeOrmR26Batch2StateRepository(
      createMockTypeOrmRepo<R26F06HybridSearchStateEntity>(),
      createMockTypeOrmRepo<R26F07WebRtcDialerStateEntity>(),
      createMockTypeOrmRepo<R26F08CrmMigratorStateEntity>(),
      createMockTypeOrmRepo<R26F09RebacIsolationStateEntity>(),
      f10Repo,
      ledgerRepo,
      checkpointRepo,
    );

    service = new R26F10AiRouterDlpService(stateRepo, envService);
    controller = new R26F10AiRouterDlpController(authGuard, service);
  });

  it('redacts PII & secrets, selects Pareto-optimal model, encrypts trace with AES-256-GCM, and persists via TypeORM', async () => {
    const token = makeToken('tenant-alpha', 'actor-1', ['member']);
    const result = await controller.create(
      makeReq(token),
      {
        workflowName: 'deal-summary',
        promptText:
          'Summarize deal for alice@acme.com SSN 123-45-6789 with key sk-1234567890abcdef1234',
        estimatedTokens: 2000,
        maxCostUsd: 0.05,
        maxLatencyMs: 1000,
        minQualityScore: 0.8,
        dlpMode: 'REDACT',
        candidates: sampleCandidates(),
      },
      'f10-idem-001',
    );

    expect(result.feature).toBe('R26-F10');
    expect(result.replayed).toBe(false);
    expect(result.dlpSummary.hasHighSeverity).toBe(true);
    expect(result.dlpSummary.totalRedactions).toBe(3);
    expect(result.routingDecision.selectedModel.modelId).toBe(
      'gemini-2.5-flash',
    );
    expect(result.encryptedTraceEnvelope.algorithm).toBe('aes-256-gcm');

    // Decrypt AES-256-GCM trace and verify raw PII/secret was NEVER stored
    const decrypted = decryptAes256Gcm(SECRET, result.encryptedTraceEnvelope);
    expect(decrypted).toContain('[REDACTED_EMAIL]');
    expect(decrypted).toContain('[REDACTED_SSN]');
    expect(decrypted).toContain('[REDACTED_SECRET]');
    expect(decrypted).not.toContain('123-45-6789');
    expect(decrypted).not.toContain('sk-1234567890abcdef1234');
    expect(f10Repo.save).toHaveBeenCalledTimes(1);
    expect(result.cloudEvent.type).toBe(
      'com.meridian.r26.r38_unified_ai_router_dlp_guardrails.v1',
    );
  });

  it('fails closed in BLOCK_ON_HIGH_SEVERITY DLP mode when SSN or API secret is present', async () => {
    const token = makeToken('tenant-alpha', 'actor-1', ['member']);
    await expect(
      controller.create(
        makeReq(token),
        {
          workflowName: 'strict-dlp',
          promptText: 'Customer SSN 999-88-7777',
          dlpMode: 'BLOCK_ON_HIGH_SEVERITY',
          candidates: sampleCandidates(),
        },
        'f10-block-001',
      ),
    ).rejects.toThrow(BadRequestException);
    expect(f10Repo.save).not.toHaveBeenCalled();
  });

  it('enforces idempotency replay, optimistic locking 409, cross-tenant 404, cascading delete, and immutable ledger', async () => {
    const opToken = makeToken('tenant-alpha', 'op-1', ['operator']);
    const otherToken = makeToken('tenant-beta', 'viewer-2', ['viewer']);

    const first = await controller.create(
      makeReq(opToken),
      {
        workflowName: 'qbr-prep',
        promptText: 'Prepare QBR summary for Acme Corp',
        estimatedTokens: 2000,
        candidates: sampleCandidates(),
      },
      'f10-idem-dup',
    );
    const replay = await controller.create(
      makeReq(opToken),
      {
        workflowName: 'qbr-prep',
        promptText: 'Prepare QBR summary for Acme Corp',
        estimatedTokens: 2000,
        candidates: sampleCandidates(),
      },
      'f10-idem-dup',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(first.record.id);

    await expect(
      controller.getOne(makeReq(otherToken), first.record.id),
    ).rejects.toThrow(NotFoundException);

    const updated = await controller.update(makeReq(opToken), first.record.id, {
      expectedVersion: 1,
      minQualityScore: 0.85,
    });
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(makeReq(opToken), first.record.id, {
        expectedVersion: 1,
        minQualityScore: 0.9,
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(makeReq(opToken), first.record.id);
    expect(sse).toContain('event: r26.f10.checkpoint');
    expect(sse).toContain('event: r26.f10.complete');

    const usageBefore = await controller.usage(makeReq(opToken));
    const deleted = await controller.remove(makeReq(opToken), first.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBeGreaterThanOrEqual(1);
    const usageAfter = await controller.usage(makeReq(opToken));
    expect(usageAfter.totalUnits).toBe(usageBefore.totalUnits);
  });

  it('routes to local-vllm under degraded mode and rejects unauthenticated/unauthorized calls', async () => {
    const opToken = makeToken('tenant-alpha', 'op-1', ['operator']);
    const viewerToken = makeToken('tenant-alpha', 'viewer-1', ['viewer']);

    await controller.setDegradedMode(makeReq(opToken), { degraded: true });
    const degradedRes = await controller.create(
      makeReq(opToken),
      {
        workflowName: 'offline-triage',
        promptText: 'Classify inbound support ticket',
        candidates: sampleCandidates(),
      },
      'f10-degraded-001',
    );
    expect(degradedRes.degradedFallback?.code).toBe(
      'OWN16_PROVIDER_UNAVAILABLE',
    );
    expect(degradedRes.routingDecision.selectedModel.provider).toBe(
      'local-vllm',
    );

    await expect(controller.list(makeReq(undefined))).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.setDegradedMode(makeReq(viewerToken), { degraded: false }),
    ).rejects.toThrow(ForbiddenException);
  });
});
