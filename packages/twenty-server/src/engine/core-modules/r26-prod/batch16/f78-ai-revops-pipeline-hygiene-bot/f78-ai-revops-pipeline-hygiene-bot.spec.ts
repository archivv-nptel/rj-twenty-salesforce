import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import {
  type R26Batch16CheckpointEntity,
  type R26Batch16UsageLedgerEntity,
  type R26F76MobileFieldSalesCompanionStateEntity,
  type R26F77HighScalePartitionedPostgresStateEntity,
  type R26F78AiRevopsPipelineHygieneBotStateEntity,
  type R26F79OpenWeightAiModelResearchStateEntity,
  type R26F80AutonomousNlAiExecutionStateEntity,
} from 'src/engine/core-modules/r26-prod/batch16/entities/r26-batch16.entities';
import { R26F78AiRevopsPipelineHygieneBotController } from 'src/engine/core-modules/r26-prod/batch16/f78-ai-revops-pipeline-hygiene-bot/f78-ai-revops-pipeline-hygiene-bot.controller';
import {
  type CreateHygieneRunInput,
  F78_EVENT_TYPE,
  F78_FEATURE_CODE,
} from 'src/engine/core-modules/r26-prod/batch16/f78-ai-revops-pipeline-hygiene-bot/f78-ai-revops-pipeline-hygiene-bot.schema';
import {
  R26F78AiRevopsPipelineHygieneBotService,
  evaluatePipelineHygieneRun,
} from 'src/engine/core-modules/r26-prod/batch16/f78-ai-revops-pipeline-hygiene-bot/f78-ai-revops-pipeline-hygiene-bot.service';
import { TypeOrmR26Batch16StateRepository } from 'src/engine/core-modules/r26-prod/batch16/repositories/r26-batch16-state.repository';
import {
  type R26AuthRequestLike,
  R26ProdAuthGuard,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

type AnyRow = Record<string, unknown>;

function createInMemoryTypeOrmRepo<T extends AnyRow>(): Repository<T> {
  const rows: T[] = [];
  let seq = 1;

  const matches = (row: T, where?: AnyRow) => {
    if (!where) return true;
    return Object.entries(where).every(([k, v]) => row[k] === v);
  };

  return {
    create: (partial: Partial<T>) => ({ ...partial }) as T,
    save: async (entity: T) => {
      const id = (entity.id as string | undefined) ?? `row-${seq++}`;
      const existingIdx = rows.findIndex((r) => r.id === id);
      const now = new Date();
      const saved = {
        version: 1,
        createdAt: now,
        updatedAt: now,
        ...entity,
        id,
      } as T;
      if (existingIdx >= 0) {
        rows[existingIdx] = saved;
      } else {
        rows.push(saved);
      }
      return saved;
    },
    findOne: async ({ where }: { where?: AnyRow }) =>
      rows.find((r) => matches(r, where)) ?? null,
    find: async ({ where }: { where?: AnyRow } = {}) =>
      rows.filter((r) => matches(r, where)),
    update: async (where: AnyRow, partial: Partial<T>) => {
      let affected = 0;
      for (let i = 0; i < rows.length; i++) {
        if (matches(rows[i], where)) {
          rows[i] = { ...rows[i], ...partial, updatedAt: new Date() };
          affected += 1;
        }
      }
      return { affected };
    },
    delete: async (where: AnyRow) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matches(rows[i], where)) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    },
  } as unknown as Repository<T>;
}

const SIGNING_SECRET = 'test-signing-secret-f78-min-32-chars-value!!';

const SAMPLE_PAYLOAD: CreateHygieneRunInput = {
  cronSchedule: '0 7 * * 1-5',
  pipelineSegment: 'Enterprise-NA',
  targetHygieneScorePct: 95,
  totalDealsAudited: 100,
  staleDealsDetected: 8,
  applyMode: 'DIGEST_PROPOSAL_ONLY',
  r38RulePackVersion: 'r38-hygiene-v2',
  proposedUpdates: [
    {
      dealId: 'deal-001',
      fieldName: 'closeDate',
      currentValue: '2026-11-01',
      proposedValue: '2027-01-15',
      confidencePct: 94,
      impactLevel: 'HIGH',
      rationale: 'No email activity in 21 days; legal review pending.',
    },
    {
      dealId: 'deal-002',
      fieldName: 'stage',
      currentValue: 'Discovery',
      proposedValue: 'Qualification',
      confidencePct: 88,
      impactLevel: 'MEDIUM',
      rationale: 'Champion call completed and mutual action plan shared.',
    },
    {
      dealId: 'deal-003',
      fieldName: 'nextStep',
      currentValue: '',
      proposedValue: 'Send revised security questionnaire',
      confidencePct: 97,
      impactLevel: 'LOW',
      rationale: 'Extracted from latest call transcript.',
    },
    {
      dealId: 'deal-004',
      fieldName: 'nextStep',
      currentValue: '',
      proposedValue: 'Confirm procurement owner',
      confidencePct: 92,
      impactLevel: 'LOW',
      rationale: 'Follow-up scheduled in calendar.',
    },
  ],
};

describe('R26-F78 Autonomous AI Revenue-Ops Copilot / Pipeline Hygiene Bot', () => {
  let controller: R26F78AiRevopsPipelineHygieneBotController;
  let service: R26F78AiRevopsPipelineHygieneBotService;
  let emittedEvents: Array<{ channel: string; event: unknown }>;
  let authGuard: R26ProdAuthGuard;

  const makeReq = (
    tenantId: string,
    actorId: string,
    role: 'viewer' | 'member' | 'operator',
  ): R26AuthRequestLike => ({
    headers: {
      'x-r26-tenant-id': tenantId,
      'x-r26-actor-id': actorId,
      'x-r26-role': role,
    },
  });

  beforeEach(() => {
    emittedEvents = [];
    const envService = {
      getValidatedConfig: () => ({
        signingSecret: SIGNING_SECRET,
        encryptionSecret: 'test-encryption-secret-f78-min-32-chars!!',
      }),
    } as unknown as R26ProdEnvService;

    const eventEmitter = {
      emit: (channel: string, event: unknown) => {
        emittedEvents.push({ channel, event });
        return true;
      },
    };
    const cloudEventBus = new R26CloudEventBusService(eventEmitter as never);

    const repo = new TypeOrmR26Batch16StateRepository(
      createInMemoryTypeOrmRepo<R26F76MobileFieldSalesCompanionStateEntity>(),
      createInMemoryTypeOrmRepo<R26F77HighScalePartitionedPostgresStateEntity>(),
      createInMemoryTypeOrmRepo<R26F78AiRevopsPipelineHygieneBotStateEntity>(),
      createInMemoryTypeOrmRepo<R26F79OpenWeightAiModelResearchStateEntity>(),
      createInMemoryTypeOrmRepo<R26F80AutonomousNlAiExecutionStateEntity>(),
      createInMemoryTypeOrmRepo<R26Batch16UsageLedgerEntity>(),
      createInMemoryTypeOrmRepo<R26Batch16CheckpointEntity>(),
    );

    authGuard = {
      authenticateRequest: async (
        req: R26AuthRequestLike,
        opts: { requiredRole: 'viewer' | 'member' | 'operator' },
      ) => {
        const headers = (req.headers ?? {}) as Record<string, string>;
        const tenantId = headers['x-r26-tenant-id'];
        const actorId = headers['x-r26-actor-id'];
        const role = headers['x-r26-role'] as
          | 'viewer'
          | 'member'
          | 'operator'
          | undefined;
        if (!tenantId || !actorId || !role) {
          throw new UnauthorizedException('Fail-closed: missing auth headers');
        }
        const rank: Record<string, number> = {
          viewer: 1,
          member: 2,
          operator: 3,
        };
        if (rank[role] < rank[opts.requiredRole]) {
          throw new ForbiddenException('Insufficient role');
        }
        return { tenantId, actorId, role };
      },
    } as unknown as R26ProdAuthGuard;

    service = new R26F78AiRevopsPipelineHygieneBotService(
      repo,
      envService,
      cloudEventBus,
    );
    controller = new R26F78AiRevopsPipelineHygieneBotController(
      authGuard,
      service,
    );
  });

  it('computes 95%+ pipeline hygiene projection accurately', () => {
    const evalResult = evaluatePipelineHygieneRun(
      'tenant-a',
      SAMPLE_PAYLOAD,
      SIGNING_SECRET,
    );
    expect(evalResult.baselineHygienePct).toBe(92);
    expect(evalResult.projectedHygienePct).toBe(96);
    expect(evalResult.meetsNinetyFivePctTarget).toBe(true);
    expect(evalResult.approvedUpdateCount).toBe(0);
    expect(evalResult.pendingDigestCount).toBe(4);
    expect(evalResult.auditDigestSha256).toHaveLength(64);
    expect(evalResult.attestationHmacSha256).toHaveLength(64);
  });

  it('blocks AUTO_APPLY_ALL when HIGH or MEDIUM impact updates are present', () => {
    expect(() =>
      evaluatePipelineHygieneRun(
        'tenant-a',
        { ...SAMPLE_PAYLOAD, applyMode: 'AUTO_APPLY_ALL' },
        SIGNING_SECRET,
      ),
    ).toThrow(BadRequestException);

    try {
      evaluatePipelineHygieneRun(
        'tenant-a',
        { ...SAMPLE_PAYLOAD, applyMode: 'AUTO_APPLY_ALL' },
        SIGNING_SECRET,
      );
    } catch (err) {
      const response = (err as BadRequestException).getResponse() as {
        code: string;
      };
      expect(response.code).toBe('HITL_DIGEST_APPROVAL_REQUIRED');
    }

    // Also block when only MEDIUM impact is present.
    expect(() =>
      evaluatePipelineHygieneRun(
        'tenant-a',
        {
          ...SAMPLE_PAYLOAD,
          applyMode: 'AUTO_APPLY_ALL',
          proposedUpdates: [
            {
              dealId: 'deal-010',
              fieldName: 'stage',
              currentValue: 'Discovery',
              proposedValue: 'Negotiation',
              confidencePct: 90,
              impactLevel: 'MEDIUM',
              rationale: 'Test medium impact block.',
            },
          ],
        },
        SIGNING_SECRET,
      ),
    ).toThrow(BadRequestException);
  });

  it('allows AUTO_APPLY_ALL only when all proposed updates are LOW impact', () => {
    const result = evaluatePipelineHygieneRun(
      'tenant-a',
      {
        ...SAMPLE_PAYLOAD,
        applyMode: 'AUTO_APPLY_ALL',
        proposedUpdates: SAMPLE_PAYLOAD.proposedUpdates.filter(
          (u) => u.impactLevel === 'LOW',
        ),
      },
      SIGNING_SECRET,
    );
    expect(result.approvedUpdateCount).toBe(2);
    expect(result.pendingDigestCount).toBe(0);
  });

  it('rejects HITL_APPROVED_APPLY without repDigestApprovedBy and accepts with reviewer', () => {
    expect(() =>
      evaluatePipelineHygieneRun(
        'tenant-a',
        { ...SAMPLE_PAYLOAD, applyMode: 'HITL_APPROVED_APPLY' },
        SIGNING_SECRET,
      ),
    ).toThrow(BadRequestException);

    const approved = evaluatePipelineHygieneRun(
      'tenant-a',
      {
        ...SAMPLE_PAYLOAD,
        applyMode: 'HITL_APPROVED_APPLY',
        repDigestApprovedBy: 'vp-sales@acme.test',
        repDigestApprovalSignature: 'sig-abc-123',
      },
      SIGNING_SECRET,
    );
    expect(approved.approvedUpdateCount).toBe(4);
    expect(approved.pendingDigestCount).toBe(0);
    expect(approved.repDigestApprovedBy).toBe('vp-sales@acme.test');
  });

  it('handles idempotent replay and 409 payload conflict', async () => {
    const req = makeReq('tenant-a', 'user-1', 'member');
    const first = (await controller.create(
      req,
      SAMPLE_PAYLOAD,
      'idem-f78-001',
    )) as { record: { id: string }; replayed: boolean };
    expect(first.replayed).toBe(false);

    const replay = (await controller.create(
      req,
      SAMPLE_PAYLOAD,
      'idem-f78-001',
    )) as { record: { id: string }; replayed: boolean };
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(first.record.id);

    await expect(
      controller.create(
        req,
        { ...SAMPLE_PAYLOAD, pipelineSegment: 'Mid-Market-EU' },
        'idem-f78-001',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('supports optimistic locking, HITL approval transition, SSE stream, and CloudEvents', async () => {
    const memberReq = makeReq('tenant-a', 'user-1', 'member');
    const viewerReq = makeReq('tenant-a', 'viewer-1', 'viewer');

    const created = (await controller.create(
      memberReq,
      SAMPLE_PAYLOAD,
      'idem-f78-002',
    )) as { record: { id: string; version: number } };

    // Transition from DIGEST_PROPOSAL_ONLY -> HITL_APPROVED_APPLY
    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: created.record.version,
      applyMode: 'HITL_APPROVED_APPLY',
      repDigestApprovedBy: 'revops-lead@acme.test',
    });
    expect(updated.record.version).toBe(2);
    expect(updated.record.status).toBe('COMPLETED');
    expect(updated.evaluation.approvedUpdateCount).toBe(4);

    // Stale expectedVersion -> 409 ConflictException
    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 1,
        cronSchedule: '0 8 * * 1-5',
      }),
    ).rejects.toThrow(ConflictException);

    // SSE stream contains both checkpoints
    const sse = await controller.stream(viewerReq, created.record.id);
    expect(sse).toContain('event: pipeline_hygiene_checkpoint');
    expect(sse).toContain('DIGEST_PROPOSAL_GENERATED');
    expect(sse).toContain('HITL_APPROVED_APPLIED');

    // CloudEvents dispatched for CREATE and UPDATE
    const f78Channels = emittedEvents.filter(
      (e) => e.channel === F78_EVENT_TYPE,
    );
    expect(f78Channels.length).toBe(2);
  });

  it('cascades checkpoint deletion while keeping immutable usage ledger', async () => {
    const memberReq = makeReq('tenant-a', 'user-1', 'member');
    const operatorReq = makeReq('tenant-a', 'op-1', 'operator');
    const viewerReq = makeReq('tenant-a', 'viewer-1', 'viewer');

    const created = (await controller.create(
      memberReq,
      SAMPLE_PAYLOAD,
      'idem-f78-003',
    )) as { record: { id: string } };

    const usageBefore = await controller.usage(viewerReq);
    expect(usageBefore.totalUnits).toBe(4);

    const deleted = await controller.remove(operatorReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(1);

    const usageAfter = await controller.usage(viewerReq);
    expect(usageAfter.totalUnits).toBe(4);
    expect(usageAfter.totalEvents).toBe(2);

    const deleteEvents = emittedEvents.filter(
      (e) => e.channel === `r26.cloudevent.${F78_FEATURE_CODE.toLowerCase()}`,
    );
    expect(deleteEvents.length).toBe(2);
  });

  it('enforces tenant isolation, degraded mode, and fail-closed auth', async () => {
    const tenantAMember = makeReq('tenant-a', 'user-a', 'member');
    const tenantBViewer = makeReq('tenant-b', 'viewer-b', 'viewer');
    const tenantAOperator = makeReq('tenant-a', 'op-a', 'operator');

    const created = (await controller.create(
      tenantAMember,
      SAMPLE_PAYLOAD,
      'idem-f78-004',
    )) as { record: { id: string } };

    // Cross-tenant read must fail with 404
    await expect(
      controller.getOne(tenantBViewer, created.record.id),
    ).rejects.toThrow(NotFoundException);

    // Tenant-scoped degraded mode returns SES2 fallback envelope
    await controller.setDegradedMode(tenantAOperator, { degraded: true });
    const fallback = (await controller.create(
      tenantAMember,
      SAMPLE_PAYLOAD,
      'idem-f78-005',
    )) as { degraded_fallback_used: boolean; code: string };
    expect(fallback.degraded_fallback_used).toBe(true);
    expect(fallback.code).toBe('OWN16_PROVIDER_UNAVAILABLE');

    // Fail-closed auth checks
    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      controller.remove(tenantAMember, created.record.id),
    ).rejects.toThrow(ForbiddenException);
  });
});
