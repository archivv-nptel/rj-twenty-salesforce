import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import {
  type R26Batch9CheckpointEntity,
  type R26Batch9FeatureCode,
  type R26Batch9UsageLedgerEntity,
  type R26F43BitemporalRecordHistoryStateEntity,
} from 'src/engine/core-modules/r26-prod/batch9/entities/r26-batch9.entities';
import { R26F43BitemporalPipelineReplayController } from 'src/engine/core-modules/r26-prod/batch9/f43-bitemporal-pipeline-replay/f43-bitemporal-pipeline-replay.controller';
import {
  F43_EVENT_TYPE,
  F43_FEATURE_CODE,
  F43_HISTORICAL_QUERY_SLA_MS,
  replayBitemporalPipeline,
  type BitemporalSlice,
} from 'src/engine/core-modules/r26-prod/batch9/f43-bitemporal-pipeline-replay/f43-bitemporal-pipeline-replay.schema';
import { R26F43BitemporalPipelineReplayService } from 'src/engine/core-modules/r26-prod/batch9/f43-bitemporal-pipeline-replay/f43-bitemporal-pipeline-replay.service';
import { TypeOrmR26Batch9StateRepository } from 'src/engine/core-modules/r26-prod/batch9/repositories/r26-batch9-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26MembershipLookupPort,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SIGNING_SECRET = 'f43-test-signing-secret-must-be-at-least-32-chars';
const TEST_ISSUER = 'rj-twenty-salesforce';
const TEST_AUDIENCE = 'meridian-r26-api';

const SAMPLE_SLICES: BitemporalSlice[] = [
  {
    recordId: 'opp-001',
    stage: 'QUALIFICATION',
    amountUsd: 120000,
    validFrom: '2026-01-01T00:00:00.000Z',
    validTo: '2026-03-31T23:59:59.000Z',
    systemFrom: '2026-01-02T00:00:00.000Z',
    systemTo: '2026-06-30T23:59:59.000Z',
  },
  {
    recordId: 'opp-002',
    stage: 'PROPOSAL',
    amountUsd: 80000,
    validFrom: '2026-02-01T00:00:00.000Z',
    validTo: '2026-04-30T23:59:59.000Z',
    systemFrom: '2026-02-01T00:00:00.000Z',
    systemTo: '2026-02-20T00:00:00.000Z',
  },
  {
    recordId: 'opp-003',
    stage: 'PROPOSAL',
    amountUsd: 50000,
    validFrom: '2026-02-01T00:00:00.000Z',
    validTo: '2026-05-01T00:00:00.000Z',
    systemFrom: '2026-02-05T00:00:00.000Z',
    systemTo: '2026-12-31T23:59:59.000Z',
  },
];

function createInMemoryRepo() {
  const rows = new Map<string, R26F43BitemporalRecordHistoryStateEntity>();
  const checkpoints: R26Batch9CheckpointEntity[] = [];
  const ledger: R26Batch9UsageLedgerEntity[] = [];
  let seq = 1;

  const mockRepo = {
    findOne: async ({ where }: { where: Record<string, unknown> }) => {
      for (const row of rows.values()) {
        if (
          (where.id === undefined || row.id === where.id) &&
          (where.tenantId === undefined || row.tenantId === where.tenantId) &&
          (where.idempotencyKey === undefined ||
            row.idempotencyKey === where.idempotencyKey)
        ) {
          return row;
        }
      }
      return null;
    },
    find: async ({ where }: { where: Record<string, unknown> }) => {
      return Array.from(rows.values()).filter(
        (row) =>
          where.tenantId === undefined || row.tenantId === where.tenantId,
      );
    },
    create: (data: Partial<R26F43BitemporalRecordHistoryStateEntity>) =>
      Object.assign(
        {
          id: `f43-rec-${seq++}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          version: 1,
        },
        data,
      ) as R26F43BitemporalRecordHistoryStateEntity,
    save: async (entity: R26F43BitemporalRecordHistoryStateEntity) => {
      rows.set(entity.id, entity);
      return entity;
    },
    update: async (
      where: { id: string; tenantId: string; version: number },
      patch: Partial<R26F43BitemporalRecordHistoryStateEntity>,
    ) => {
      const existing = rows.get(where.id);
      if (
        !existing ||
        existing.tenantId !== where.tenantId ||
        existing.version !== where.version
      ) {
        return { affected: 0 };
      }
      rows.set(where.id, Object.assign({}, existing, patch));
      return { affected: 1 };
    },
    delete: async (where: { id: string; tenantId: string }) => {
      const existing = rows.get(where.id);
      if (existing && existing.tenantId === where.tenantId) {
        rows.delete(where.id);
        return { affected: 1 };
      }
      return { affected: 0 };
    },
  };

  const mockCheckpointRepo = {
    create: (data: Partial<R26Batch9CheckpointEntity>) =>
      Object.assign(
        { id: `ckpt-${seq++}`, createdAt: new Date() },
        data,
      ) as R26Batch9CheckpointEntity,
    save: async (entity: R26Batch9CheckpointEntity) => {
      checkpoints.push(entity);
      return entity;
    },
    find: async ({
      where,
    }: {
      where: {
        tenantId: string;
        featureCode: R26Batch9FeatureCode;
        parentStateId: string;
      };
    }) =>
      checkpoints
        .filter(
          (c) =>
            c.tenantId === where.tenantId &&
            c.featureCode === where.featureCode &&
            c.parentStateId === where.parentStateId,
        )
        .sort((a, b) => a.sequenceNo - b.sequenceNo),
    delete: async (where: {
      tenantId: string;
      featureCode: R26Batch9FeatureCode;
      parentStateId: string;
    }) => {
      const before = checkpoints.length;
      for (let i = checkpoints.length - 1; i >= 0; i--) {
        const c = checkpoints[i];
        if (
          c.tenantId === where.tenantId &&
          c.featureCode === where.featureCode &&
          c.parentStateId === where.parentStateId
        ) {
          checkpoints.splice(i, 1);
        }
      }
      return { affected: before - checkpoints.length };
    },
  };

  const mockLedgerRepo = {
    create: (data: Partial<R26Batch9UsageLedgerEntity>) =>
      Object.assign(
        { id: `led-${seq++}`, createdAt: new Date() },
        data,
      ) as R26Batch9UsageLedgerEntity,
    save: async (entity: R26Batch9UsageLedgerEntity) => {
      ledger.push(entity);
      return entity;
    },
    find: async ({
      where,
    }: {
      where: { tenantId: string; featureCode: R26Batch9FeatureCode };
    }) =>
      ledger.filter(
        (l) =>
          l.tenantId === where.tenantId && l.featureCode === where.featureCode,
      ),
  };

  return new TypeOrmR26Batch9StateRepository(
    mockRepo as never,
    mockRepo as never,
    mockRepo as never,
    mockRepo as never,
    mockRepo as never,
    mockLedgerRepo as never,
    mockCheckpointRepo as never,
  );
}

function makeHarness(rolesByUser: Record<string, readonly R26Role[]>) {
  const envService = new R26ProdEnvService({
    get: (key: string) => {
      if (key === 'R26_SIGNING_SECRET' || key === 'R26_ENCRYPTION_KEY') {
        return TEST_SIGNING_SECRET;
      }
      if (key === 'R26_AUTH_ISSUER') {
        return TEST_ISSUER;
      }
      if (key === 'R26_AUTH_AUDIENCE') {
        return TEST_AUDIENCE;
      }
      return undefined;
    },
  });

  const membershipLookup: R26MembershipLookupPort = {
    findActiveMembership: async (userId: string, workspaceId: string) => {
      const roles = rolesByUser[userId];
      if (!roles) {
        return null;
      }
      return {
        userId,
        workspaceId,
        roles,
        active: true,
      };
    },
  };

  const authGuard = new R26ProdAuthGuard(
    envService,
    undefined,
    membershipLookup,
  );
  const stateRepo = createInMemoryRepo();
  const service = new R26F43BitemporalPipelineReplayService(
    stateRepo,
    envService,
  );
  const controller = new R26F43BitemporalPipelineReplayController(
    service,
    authGuard,
  );

  const buildRequest = (userId: string, workspaceId = 'tenant-a') => {
    const token = signR26Token(
      {
        sub: userId,
        workspaceId,
        roles: [...(rolesByUser[userId] ?? ['viewer'])],
        iss: TEST_ISSUER,
        aud: TEST_AUDIENCE,
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      TEST_SIGNING_SECRET,
    );
    return {
      headers: {
        authorization: `Bearer ${token}`,
      },
    };
  };

  return { controller, service, buildRequest };
}

describe('R26-F43 Bi-Temporal Record History & Point-in-Time Pipeline Replay', () => {
  it('deterministically replays active slices at both valid-time and system-time', () => {
    const res = replayBitemporalPipeline(
      SAMPLE_SLICES,
      '2026-02-15T00:00:00.000Z',
      '2026-02-25T00:00:00.000Z',
      TEST_SIGNING_SECRET,
    );

    expect(res.activeRecordCount).toBe(2);
    expect(res.activeRecordIds).toEqual(['opp-001', 'opp-003']);
    expect(res.totalPipelineUsd).toBe(170000);
    expect(res.stageTotals).toEqual({
      QUALIFICATION: 120000,
      PROPOSAL: 50000,
    });
    expect(res.snapshotDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(res.attestationHmacSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects inverted valid-time and system-time intervals', () => {
    const badValid: BitemporalSlice[] = [
      {
        recordId: 'bad-valid',
        stage: 'DISCOVERY',
        amountUsd: 1000,
        validFrom: '2026-05-01T00:00:00.000Z',
        validTo: '2026-04-01T00:00:00.000Z',
        systemFrom: '2026-01-01T00:00:00.000Z',
        systemTo: '2026-02-01T00:00:00.000Z',
      },
    ];
    expect(() =>
      replayBitemporalPipeline(
        badValid,
        '2026-04-15T00:00:00.000Z',
        '2026-01-15T00:00:00.000Z',
      ),
    ).toThrow(BadRequestException);

    const badSystem: BitemporalSlice[] = [
      {
        recordId: 'bad-system',
        stage: 'DISCOVERY',
        amountUsd: 1000,
        validFrom: '2026-01-01T00:00:00.000Z',
        validTo: '2026-05-01T00:00:00.000Z',
        systemFrom: '2026-06-01T00:00:00.000Z',
        systemTo: '2026-05-01T00:00:00.000Z',
      },
    ];
    expect(() =>
      replayBitemporalPipeline(
        badSystem,
        '2026-04-15T00:00:00.000Z',
        '2026-05-15T00:00:00.000Z',
      ),
    ).toThrow(BadRequestException);
  });

  it('supports idempotent create, optimistic update, SSE stream, usage ledger, and cascading delete', async () => {
    const { controller, buildRequest } = makeHarness({
      memberUser: ['member'],
      operatorUser: ['operator'],
      viewerUser: ['viewer'],
    });

    const memberReq = buildRequest('memberUser');
    const opReq = buildRequest('operatorUser');
    const body = {
      pipelineId: 'pipe-emea-q1',
      asOfValidAt: '2026-02-15T00:00:00.000Z',
      asOfSystemAt: '2026-02-10T00:00:00.000Z',
      slices: SAMPLE_SLICES,
      partitionMonth: '2026-02',
    };

    const created = await controller.create(memberReq, 'idem-f43-0001', body);
    expect(
      'fallback' in created && created.fallback?.degraded_fallback_used,
    ).toBe(false);
    if ('fallback' in created) {
      throw new Error('Expected non-degraded response');
    }

    expect(created.featureCode).toBe(F43_FEATURE_CODE);
    expect(created.event.type).toBe(F43_EVENT_TYPE);
    expect(created.replayed).toBe(false);
    expect(created.slaMet).toBe(true);
    expect(created.slaQueryMs).toBe(F43_HISTORICAL_QUERY_SLA_MS);
    expect(created.replay.activeRecordCount).toBe(3);

    const replayed = await controller.create(memberReq, 'idem-f43-0001', body);
    if ('fallback' in replayed) {
      throw new Error('Expected non-degraded response');
    }
    expect(replayed.id).toBe(created.id);
    expect(replayed.replayed).toBe(true);

    const updated = await controller.update(memberReq, created.id, {
      expectedVersion: 1,
      asOfSystemAt: '2026-02-25T00:00:00.000Z',
    });
    expect(updated.record.version).toBe(2);
    expect(updated.replay.activeRecordCount).toBe(2);

    await expect(
      controller.update(memberReq, created.id, {
        expectedVersion: 1,
        asOfSystemAt: '2026-02-25T00:00:00.000Z',
      }),
    ).rejects.toThrow(ConflictException);

    const stream = await controller.stream(
      buildRequest('viewerUser'),
      created.id,
    );
    expect(stream).toContain(`event: ${F43_EVENT_TYPE}`);
    expect(stream).toContain('REPLAY_COMPLETED');
    expect(stream).toContain('REPLAY_UPDATED');

    const usageBeforeDelete = await controller.getUsage(memberReq);
    expect(usageBeforeDelete.totalUnits).toBeGreaterThan(0);

    const deleted = await controller.remove(opReq, created.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usageAfterDelete = await controller.getUsage(memberReq);
    expect(usageAfterDelete.totalUnits).toBe(usageBeforeDelete.totalUnits);
  });

  it('enforces RBAC for viewer role on mutating routes and supports degraded fallback mode', async () => {
    const { controller, buildRequest } = makeHarness({
      viewerUser: ['viewer'],
      operatorUser: ['operator'],
    });

    const viewerReq = buildRequest('viewerUser');
    const opReq = buildRequest('operatorUser');

    await expect(
      controller.create(viewerReq, 'idem-viewer-01', {
        pipelineId: 'pipe-denied',
        asOfValidAt: '2026-02-15T00:00:00.000Z',
        asOfSystemAt: '2026-02-15T00:00:00.000Z',
        slices: SAMPLE_SLICES,
        partitionMonth: '2026-02',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.setDegradedMode(viewerReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);

    const mode = await controller.setDegradedMode(opReq, { degraded: true });
    expect(mode.degraded).toBe(true);

    const degradedRes = await controller.create(opReq, 'idem-degraded-01', {
      pipelineId: 'pipe-degraded',
      asOfValidAt: '2026-02-15T00:00:00.000Z',
      asOfSystemAt: '2026-02-15T00:00:00.000Z',
      slices: SAMPLE_SLICES,
      partitionMonth: '2026-02',
    });
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
