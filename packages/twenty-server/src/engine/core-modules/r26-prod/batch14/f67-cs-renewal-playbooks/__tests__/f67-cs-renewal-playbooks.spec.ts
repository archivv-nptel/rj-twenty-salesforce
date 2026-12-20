import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { type Repository } from 'typeorm';

import {
  type R26Batch14CheckpointEntity,
  type R26Batch14UsageLedgerEntity,
  type R26F66PartnerPrmDealRegStateEntity,
  type R26F67CsRenewalPlaybooksStateEntity,
  type R26F68FuzzyDedupeMergeStateEntity,
  type R26F69WarehouseReverseEtlStateEntity,
  type R26F70AccountEnrichmentWorkerStateEntity,
} from 'src/engine/core-modules/r26-prod/batch14/entities/r26-batch14.entities';
import { R26F67CsRenewalPlaybooksController } from 'src/engine/core-modules/r26-prod/batch14/f67-cs-renewal-playbooks/f67-cs-renewal-playbooks.controller';
import {
  F67_ALIAS_ROUTE,
  F67_EVENT_TYPE,
  F67_FEATURE_CODE,
  F67_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch14/f67-cs-renewal-playbooks/f67-cs-renewal-playbooks.schema';
import { R26F67CsRenewalPlaybooksService } from 'src/engine/core-modules/r26-prod/batch14/f67-cs-renewal-playbooks/f67-cs-renewal-playbooks.service';
import { TypeOrmR26Batch14StateRepository } from 'src/engine/core-modules/r26-prod/batch14/repositories/r26-batch14-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  let seq = 1;
  return {
    rows,
    create: jest.fn((data: Partial<T>) => ({
      id: `id-${seq++}`,
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entity: T) => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = entity;
      } else {
        rows.push(entity);
      }
      return entity;
    }),
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      return (
        rows.find((row) =>
          Object.entries(opts.where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      if (!opts?.where) {
        return [...rows];
      }
      return rows.filter((row) =>
        Object.entries(opts.where ?? {}).every(
          ([k, v]) => (row as Record<string, unknown>)[k] === v,
        ),
      );
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        const target = rows.find((row) =>
          Object.entries(criteria).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        );
        if (!target) {
          return { affected: 0 };
        }
        Object.assign(target, patch);
        return { affected: 1 };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i] as Record<string, unknown>;
        if (Object.entries(criteria).every(([k, v]) => row[k] === v)) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
}

describe('R26-F67 Customer-Success Renewal Playbooks & Health Timeline', () => {
  const signingSecret = 'r26-test-signing-secret-f67-32bytes!!';

  function buildHarness() {
    process.env.R26_SIGNING_SECRET = signingSecret;
    process.env.R26_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const f66Repo = createMockRepo<R26F66PartnerPrmDealRegStateEntity>();
    const f67Repo = createMockRepo<R26F67CsRenewalPlaybooksStateEntity>();
    const f68Repo = createMockRepo<R26F68FuzzyDedupeMergeStateEntity>();
    const f69Repo = createMockRepo<R26F69WarehouseReverseEtlStateEntity>();
    const f70Repo = createMockRepo<R26F70AccountEnrichmentWorkerStateEntity>();
    const ledgerRepo = createMockRepo<R26Batch14UsageLedgerEntity>();
    const cpRepo = createMockRepo<R26Batch14CheckpointEntity>();

    const stateRepo = new TypeOrmR26Batch14StateRepository(
      f66Repo as unknown as Repository<R26F66PartnerPrmDealRegStateEntity>,
      f67Repo as unknown as Repository<R26F67CsRenewalPlaybooksStateEntity>,
      f68Repo as unknown as Repository<R26F68FuzzyDedupeMergeStateEntity>,
      f69Repo as unknown as Repository<R26F69WarehouseReverseEtlStateEntity>,
      f70Repo as unknown as Repository<R26F70AccountEnrichmentWorkerStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch14UsageLedgerEntity>,
      cpRepo as unknown as Repository<R26Batch14CheckpointEntity>,
    );

    const envService = new R26ProdEnvService();
    const resolveRoles = (userId: string): R26Role[] =>
      userId.includes('viewer')
        ? ['viewer']
        : userId.includes('operator')
          ? ['operator']
          : ['member'];

    const authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles: resolveRoles(userId),
          }),
        ),
      },
    );

    const service = new R26F67CsRenewalPlaybooksService(stateRepo, envService);
    const controller = new R26F67CsRenewalPlaybooksController(
      authGuard,
      service,
    );

    const cfg = envService.getValidatedConfig();
    const makeReq = (
      userId: string,
      workspaceId: string,
    ): R26AuthRequestLike => ({
      headers: {
        authorization: `Bearer ${signR26Token(
          {
            sub: userId,
            workspaceId,
            roles: resolveRoles(userId),
            iss: cfg.issuer,
            aud: cfg.audience,
            exp: Math.floor(Date.now() / 1000) + 3600,
          },
          signingSecret,
        )}`,
      },
    });

    return { controller, service, f67Repo, ledgerRepo, cpRepo, makeReq };
  }

  const atRiskPayload = {
    accountId: 'ACC-6701',
    accountName: 'Northstar Logistics',
    contractId: 'CTR-2027-01',
    daysToRenewal: 75,
    renewalArrUsd: 240_000,
    r21SupportHealthScore: 42,
    r07ProductUsageScore: 48,
    featureAdoptionPct: 55,
    execSponsorEngagementScore: 35,
    npsScore: -20,
    sharedAclRoles: ['CSM', 'ACCOUNT_EXECUTIVE', 'CS_DIRECTOR'],
    playbooksEngaged: true,
    timelineNotes: ['Escalated ticket spike in Q4'],
  };

  it('registers both primary and alias routes on controller metadata', () => {
    const controllerPaths = Reflect.getMetadata(
      PATH_METADATA,
      R26F67CsRenewalPlaybooksController,
    );
    expect(controllerPaths).toEqual([F67_PRIMARY_ROUTE, F67_ALIAS_ROUTE]);
  });

  it('handles CRUD lifecycle, composite health index, R03 triggers, QBR risk brief, 409 conflicts, tenant isolation, SSE stream, cascading delete, and immutable usage ledger', async () => {
    const { controller, f67Repo, ledgerRepo, cpRepo, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    const created = await controller.create(
      memberReq,
      atRiskPayload,
      'idem-f67-001',
    );
    expect(created.feature).toBe(F67_FEATURE_CODE);
    expect(created.replayed).toBe(false);
    expect(created.cloudEvent.type).toBe(F67_EVENT_TYPE);
    expect(created.evaluation.healthBand).toBe('AT_RISK');
    expect(created.evaluation.compositeHealthIndex).toBeGreaterThanOrEqual(35);
    expect(created.evaluation.compositeHealthIndex).toBeLessThan(55);
    expect(created.evaluation.projectedNrrLiftPct).toBeGreaterThanOrEqual(6);
    expect(created.evaluation.sharedAclRoles).toEqual(
      atRiskPayload.sharedAclRoles,
    );
    expect(created.evaluation.healthDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(created.evaluation.attestationHmac).toMatch(/^[a-f0-9]{64}$/);
    expect(created.measuredLatencyMs).toBeGreaterThanOrEqual(0);

    const triggerTypes = created.evaluation.r03Triggers.map(
      (t) => t.playbookType,
    );
    expect(triggerTypes).toContain('CHURN_SAVE_WAR_ROOM');
    expect(triggerTypes).toContain('EXEC_SPONSOR_OUTREACH');
    expect(triggerTypes).toContain('QBR_RISK_BRIEF');
    expect(created.evaluation.qbrRiskBrief.riskLevel).toBe('AT_RISK');
    expect(created.evaluation.qbrRiskBrief.headline).toContain(
      'Northstar Logistics',
    );
    expect(f67Repo.save).toHaveBeenCalled();

    // Idempotency replay
    const replay = await controller.create(
      memberReq,
      atRiskPayload,
      'idem-f67-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    // 409 idempotency payload conflict
    await expect(
      controller.create(
        memberReq,
        { ...atRiskPayload, renewalArrUsd: 350_000 },
        'idem-f67-001',
      ),
    ).rejects.toThrow(ConflictException);

    // Tenant isolation
    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    // Optimistic update -> healthy with expansion workshop
    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      r21SupportHealthScore: 88,
      r07ProductUsageScore: 90,
      featureAdoptionPct: 82,
      execSponsorEngagementScore: 85,
      npsScore: 60,
    });
    expect(updated.evaluation.healthBand).toBe('HEALTHY');
    expect(updated.evaluation.r03Triggers.map((t) => t.playbookType)).toContain(
      'EXPANSION_WORKSHOP',
    );
    expect(updated.evaluation.projectedNrrLiftPct).toBeGreaterThanOrEqual(6);

    // 409 optimistic lock version conflict
    await expect(
      controller.update(memberReq, created.record.id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    // SSE stream output
    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: PLAYBOOK_EVALUATED_AT_RISK');
    expect(sse).toContain('event: PLAYBOOK_REEVALUATED_HEALTHY');

    // Usage before delete
    const usageBefore = await controller.usage(memberReq);
    const unitsBefore = usageBefore.totalUnits;
    expect(unitsBefore).toBeGreaterThan(0);

    // Cascading delete + immutable usage ledger (never refunds)
    const deleted = await controller.remove(operatorReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);
    expect(
      cpRepo.rows.filter((c) => c.parentStateId === created.record.id),
    ).toHaveLength(0);

    const usageAfter = await controller.usage(memberReq);
    expect(usageAfter.totalUnits).toBe(unitsBefore);
    expect(ledgerRepo.rows).toHaveLength(3);
  });

  it('suppresses noisy single-signal alerts when composite health stays >= 60', async () => {
    const { controller, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');

    const res = await controller.create(
      memberReq,
      {
        accountId: 'ACC-6702',
        contractId: 'CTR-2027-02',
        daysToRenewal: 180,
        renewalArrUsd: 120_000,
        r21SupportHealthScore: 30, // single noisy blip
        r07ProductUsageScore: 92,
        featureAdoptionPct: 85,
        execSponsorEngagementScore: 88,
        npsScore: 60,
        playbooksEngaged: true,
      },
      'idem-f67-noise-1',
    );
    expect(res.evaluation.weakSignalCount).toBe(1);
    expect(res.evaluation.compositeHealthIndex).toBe(72.7);
    expect(res.evaluation.alertNoiseSuppressed).toBe(true);
    expect(res.evaluation.healthBand).toBe('WATCH');
  });

  it('enforces 401/403 auth guards, isolates degraded mode fallback, and trips circuit breaker on non-4xx errors', async () => {
    const { controller, f67Repo, makeReq } = buildHarness();
    const viewerReq = makeReq('viewer-1', 'ws-alpha');
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');

    // 401 unauthenticated
    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    // 403 viewer mutation
    await expect(
      controller.create(viewerReq, atRiskPayload, 'idem-f67-v1'),
    ).rejects.toThrow(ForbiddenException);
    // 403 member on operator-only degraded-mode & delete
    await expect(
      controller.setDegradedMode(memberReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);
    await expect(controller.remove(memberReq, 'id-1')).rejects.toThrow(
      ForbiddenException,
    );
    // 400 missing idempotency key
    await expect(controller.create(memberReq, atRiskPayload)).rejects.toThrow(
      BadRequestException,
    );

    // Degraded mode fallback envelope
    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      atRiskPayload,
      'idem-f67-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.fallback?.degraded_fallback_used).toBe(true);

    // Circuit breaker opens after 5 consecutive non-HttpException failures for isolated tenant
    const cbTenantReq = makeReq('member-cb', 'ws-gamma');
    f67Repo.save.mockRejectedValue(new Error('DB connection lost'));
    for (let i = 0; i < 5; i += 1) {
      await expect(
        controller.create(cbTenantReq, atRiskPayload, `idem-f67-cb-${i}`),
      ).rejects.toThrow('DB connection lost');
    }
    f67Repo.save.mockImplementation(async (entity) => {
      f67Repo.rows.push(entity);
      return entity;
    });
    const afterOpen = await controller.create(
      cbTenantReq,
      atRiskPayload,
      'idem-f67-cb-after',
    );
    expect(afterOpen.record.status).toBe('DEGRADED');
    expect(afterOpen.fallback?.degraded_fallback_used).toBe(true);
  });
});
