import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { type Repository } from 'typeorm';

import {
  type R26Batch16CheckpointEntity,
  type R26Batch16UsageLedgerEntity,
  type R26F80AutonomousNlAiExecutionStateEntity,
} from 'src/engine/core-modules/r26-prod/batch16/entities/r26-batch16.entities';
import { R26F80AutonomousNlAiExecutionController } from 'src/engine/core-modules/r26-prod/batch16/f80-autonomous-nl-ai-execution/f80-autonomous-nl-ai-execution.controller';
import {
  F80_ALIAS_ROUTE,
  F80_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch16/f80-autonomous-nl-ai-execution/f80-autonomous-nl-ai-execution.schema';
import { R26F80AutonomousNlAiExecutionService } from 'src/engine/core-modules/r26-prod/batch16/f80-autonomous-nl-ai-execution/f80-autonomous-nl-ai-execution.service';
import { TypeOrmR26Batch16StateRepository } from 'src/engine/core-modules/r26-prod/batch16/repositories/r26-batch16-state.repository';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  let seq = 0;
  return {
    rows,
    create: jest.fn((partial: Partial<T>) => ({ ...partial }) as T),
    save: jest.fn(async (entity: T) => {
      const next = {
        ...entity,
        id:
          entity.id ??
          `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
        version: (entity as { version?: number }).version ?? 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(next);
      return next;
    }),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return (
        rows.find((row) =>
          Object.entries(where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return rows.filter((row) =>
        Object.entries(where).every(
          ([k, v]) => (row as Record<string, unknown>)[k] === v,
        ),
      );
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        partial: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (const row of rows) {
          const matches = Object.entries(criteria).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          );
          if (matches) {
            Object.assign(row, partial, { updatedAt: new Date() });
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const matches = Object.entries(criteria).every(
          ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
        );
        if (matches) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };
}

function buildSignedJwt(
  payload: Record<string, unknown>,
  secret: string,
): string {
  const header = Buffer.from(
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
  ).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

describe('R26-F80 Autonomous Natural-Language AI Execution', () => {
  const secret = 'r26-batch16-f80-test-signing-secret-32-chars-minimum!';
  const encSecret = 'r26-batch16-f80-test-encryption-secret-32-chars-min!';

  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let stateRepo: TypeOrmR26Batch16StateRepository;
  let emittedEvents: Array<{ channel: string; event: unknown }>;
  let service: R26F80AutonomousNlAiExecutionService;
  let controller: R26F80AutonomousNlAiExecutionController;

  const makeAuthReq = (
    tenantId: string,
    actorId: string,
    role: 'viewer' | 'member' | 'operator' | 'admin',
  ): R26AuthRequestLike => ({
    headers: {
      authorization: `Bearer ${buildSignedJwt(
        {
          sub: actorId,
          workspaceId: tenantId,
          roles: [role],
          iss: envService.getValidatedConfig().issuer,
          aud: envService.getValidatedConfig().audience,
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        envService.getValidatedConfig().signingSecret,
      )}`,
    },
  });

  beforeEach(() => {
    process.env.R26_SIGNING_SECRET = secret;
    process.env.R26_ENCRYPTION_KEY = encSecret;
    envService = new R26ProdEnvService();
    authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles: (userId.startsWith('viewer')
              ? ['viewer']
              : ['operator', 'member', 'viewer']) as Array<
              'viewer' | 'member' | 'operator'
            >,
          }),
        ),
      },
    );

    const f80Mock = createMockRepo<R26F80AutonomousNlAiExecutionStateEntity>();
    const ledgerMock = createMockRepo<R26Batch16UsageLedgerEntity>();
    const ckptMock = createMockRepo<R26Batch16CheckpointEntity>();
    const unusedMock = createMockRepo<{ id?: string }>();

    stateRepo = new TypeOrmR26Batch16StateRepository(
      unusedMock as unknown as never,
      unusedMock as unknown as never,
      unusedMock as unknown as never,
      unusedMock as unknown as never,
      f80Mock as unknown as Repository<R26F80AutonomousNlAiExecutionStateEntity>,
      ledgerMock as unknown as Repository<R26Batch16UsageLedgerEntity>,
      ckptMock as unknown as Repository<R26Batch16CheckpointEntity>,
    );

    emittedEvents = [];
    const cloudEventBus = new R26CloudEventBusService({
      emit: (channel: string, event: unknown) => {
        emittedEvents.push({ channel, event });
        return true;
      },
    } as never);

    service = new R26F80AutonomousNlAiExecutionService(
      stateRepo,
      envService,
      cloudEventBus,
    );
    controller = new R26F80AutonomousNlAiExecutionController(
      authGuard,
      service,
    );
  });

  const highImpactDiffPreviewBody = {
    naturalLanguagePrompt:
      'Add RenewalRiskScore field to Opportunity, clean up 40 stale Q4 deals, and forecast weighted pipeline.',
    executionMode: 'DIFF_PREVIEW_ONLY' as const,
    rollbackSnapshotEnabled: true,
    guardrails: {
      schemaMigrationDryRun: true,
      noBulkDeleteWithoutHitl: true,
      auditActorRequired: true,
    },
    steps: [
      {
        stepId: 'step-schema',
        toolName: 'mutate_custom_object_schema' as const,
        targetObject: 'opportunity',
        estimatedAffectedRecords: 0,
        mutatesSchema: true,
        sendsCustomerEmail: false,
        isBulkDelete: false,
        dependsOn: [],
        parametersSummary: 'Add decimal column renewal_risk_score',
      },
      {
        stepId: 'step-hygiene',
        toolName: 'run_pipeline_hygiene' as const,
        targetObject: 'opportunity',
        estimatedAffectedRecords: 40,
        mutatesSchema: false,
        sendsCustomerEmail: false,
        isBulkDelete: false,
        dependsOn: ['step-schema'],
        parametersSummary: 'Flag 40 stale Q4 opportunities',
      },
      {
        stepId: 'step-forecast',
        toolName: 'forecast_weighted_pipeline' as const,
        targetObject: 'opportunity',
        estimatedAffectedRecords: 40,
        mutatesSchema: false,
        sendsCustomerEmail: false,
        isBulkDelete: false,
        dependsOn: ['step-hygiene'],
        parametersSummary: 'Compute Q4 weighted rollup',
      },
    ],
  };

  it('registers exact primary and alias routes', () => {
    expect(F80_PRIMARY_ROUTE).toBe(
      'api/v2/rj_twenty_salesforce/autonomous-natural-language-ai-execution',
    );
    expect(F80_ALIAS_ROUTE).toBe('api/v2/r26/f80/autonomous-nl-ai-execution');
  });

  it('creates topological diff preview plan, emits CloudEvent, and supports idempotent replay + 409 conflict', async () => {
    const req = makeAuthReq('tenant-alpha', 'revops-1', 'member');
    const created = (await controller.create(
      req,
      highImpactDiffPreviewBody,
      'idem-f80-plan-001',
    )) as unknown as {
      record: R26F80AutonomousNlAiExecutionStateEntity;
      replayed: boolean;
      executionPlan: {
        topologicalStepOrder: string[];
        requiresHitlDiffPreview: boolean;
        hitlTriggers: string[];
        rollbackTokenSha256: string;
      };
    };

    expect(created.replayed).toBe(false);
    expect(created.executionPlan.topologicalStepOrder).toEqual([
      'step-schema',
      'step-hygiene',
      'step-forecast',
    ]);
    expect(created.executionPlan.requiresHitlDiffPreview).toBe(true);
    expect(created.executionPlan.hitlTriggers).toContain(
      'SCHEMA_MUTATION:step-schema',
    );
    expect(created.executionPlan.hitlTriggers).toContain(
      'BULK_UPDATE_OVER_25:step-hygiene',
    );
    expect(created.executionPlan.rollbackTokenSha256).toHaveLength(64);
    expect(
      emittedEvents.some((e) => e.channel === 'r26.cloudevent.r26-f80'),
    ).toBe(true);

    const replay = (await controller.create(
      req,
      highImpactDiffPreviewBody,
      'idem-f80-plan-001',
    )) as { replayed: boolean; record: { id: string } };
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    await expect(
      controller.create(
        req,
        {
          ...highImpactDiffPreviewBody,
          naturalLanguagePrompt: 'Mutated prompt with same idempotency key',
        },
        'idem-f80-plan-001',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('blocks unapproved AUTONOMOUS_EXECUTE on high-impact steps, DAG cycles, and disabled R38 guardrails with 400', async () => {
    const req = makeAuthReq('tenant-alpha', 'revops-1', 'member');

    await expect(
      controller.create(
        req,
        {
          ...highImpactDiffPreviewBody,
          executionMode: 'AUTONOMOUS_EXECUTE',
        },
        'idem-f80-block-auto',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.create(
        req,
        {
          ...highImpactDiffPreviewBody,
          guardrails: {
            schemaMigrationDryRun: false,
            noBulkDeleteWithoutHitl: true,
            auditActorRequired: true,
          },
        },
        'idem-f80-block-guardrail',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.create(
        req,
        {
          ...highImpactDiffPreviewBody,
          steps: [
            {
              ...highImpactDiffPreviewBody.steps[0],
              dependsOn: ['step-hygiene'],
            },
            {
              ...highImpactDiffPreviewBody.steps[1],
              dependsOn: ['step-schema'],
            },
          ],
        },
        'idem-f80-block-cycle',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('supports HITL approval transition, transactional rollback, optimistic locking (409), tenant isolation (404), SSE, and immutable usage ledger', async () => {
    const reqA = makeAuthReq('tenant-alpha', 'op-1', 'operator');
    const reqB = makeAuthReq('tenant-beta', 'op-2', 'operator');

    const created = (await controller.create(
      reqA,
      highImpactDiffPreviewBody,
      'idem-f80-lifecycle',
    )) as { record: { id: string; version: number } };

    await expect(controller.getOne(reqB, created.record.id)).rejects.toThrow(
      NotFoundException,
    );

    await expect(
      controller.update(reqA, created.record.id, {
        expectedVersion: 42,
        executionMode: 'HITL_APPROVED_EXECUTE',
        hitlApprovedBy: 'vp-revops@acme.io',
        diffPreviewAcknowledged: true,
      }),
    ).rejects.toThrow(ConflictException);

    const approved = await controller.update(reqA, created.record.id, {
      expectedVersion: 1,
      executionMode: 'HITL_APPROVED_EXECUTE',
      hitlApprovedBy: 'vp-revops@acme.io',
      diffPreviewAcknowledged: true,
      status: 'COMPLETED',
    });
    expect(approved.record.version).toBe(2);

    const rolledBack = await controller.update(reqA, created.record.id, {
      expectedVersion: 2,
      rollbackRequested: true,
      status: 'PAUSED',
    });
    expect(rolledBack.record.version).toBe(3);
    expect(rolledBack.executionPlan.rolledBack).toBe(true);

    const sse = await controller.stream(reqA, created.record.id);
    expect(sse).toContain('TRANSACTIONAL_ROLLBACK_COMPLETED');

    const usageBefore = await controller.usage(reqA);
    expect(usageBefore.totalUnits).toBeGreaterThanOrEqual(5);

    const deleted = await controller.remove(reqA, created.record.id);
    expect(deleted.deleted).toBe(true);

    const usageAfter = await controller.usage(reqA);
    expect(usageAfter.totalUnits).toBe(usageBefore.totalUnits);
  });

  it('enforces fail-closed auth (401/403) and tenant-scoped degraded mode', async () => {
    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );

    const viewerReq = makeAuthReq('tenant-alpha', 'viewer-1', 'viewer');
    await expect(
      controller.setDegradedMode(viewerReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);

    const opReq = makeAuthReq('tenant-alpha', 'op-1', 'operator');
    const deg = await controller.setDegradedMode(opReq, { degraded: true });
    expect(deg.degradedMode).toBe(true);

    const fallback = (await controller.create(
      opReq,
      highImpactDiffPreviewBody,
      'idem-f80-degraded',
    )) as { degraded_fallback_used: boolean; code: string };
    expect(fallback.degraded_fallback_used).toBe(true);
    expect(fallback.code).toBe('OWN16_PROVIDER_UNAVAILABLE');
  });
});
