import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import {
  type R26Batch11CheckpointEntity,
  type R26Batch11UsageLedgerEntity,
  type R26F51BuyerCommitteeGraphStateEntity,
  type R26F52MutualActionPlanStateEntity,
  type R26F53CompetitiveWinLossStateEntity,
  type R26F54RelationshipDecayScorerStateEntity,
  type R26F55CpqQuotePricerStateEntity,
} from 'src/engine/core-modules/r26-prod/batch11/entities/r26-batch11.entities';
import { R26F52MutualActionPlanController } from 'src/engine/core-modules/r26-prod/batch11/f52-mutual-action-plan/f52-mutual-action-plan.controller';
import {
  F52_ALIAS_ROUTE,
  F52_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch11/f52-mutual-action-plan/f52-mutual-action-plan.schema';
import {
  R26F52MutualActionPlanService,
  validateMilestoneDag,
} from 'src/engine/core-modules/r26-prod/batch11/f52-mutual-action-plan/f52-mutual-action-plan.service';
import { TypeOrmR26Batch11StateRepository } from 'src/engine/core-modules/r26-prod/batch11/repositories/r26-batch11-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockTypeOrmRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  const repo = {
    create: jest.fn((partial: Partial<T>) => ({ ...partial }) as unknown as T),
    save: jest.fn(async (entity: T) => {
      const now = new Date();
      const saved = {
        ...entity,
        id: entity.id ?? randomUUID(),
        createdAt: now,
        updatedAt: now,
      } as unknown as T;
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
      async (where: Record<string, unknown>, patch: Partial<T>) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i];
          const matches = Object.entries(where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          );
          if (matches) {
            rows[i] = { ...row, ...patch, updatedAt: new Date() };
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (where: Record<string, unknown>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const matches = Object.entries(where).every(
          ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
        );
        if (matches) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
  return { repo: repo as unknown as Repository<T>, rows };
}

const TEST_SIGNING_SECRET = 'r26-batch11-f52-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch11-f52-encryption-key-0123456789abcde';

function buildReq(tenantId: string, userId: string, roles: R26Role[]) {
  const token = signR26Token(
    {
      sub: userId,
      workspaceId: tenantId,
      roles,
      iss: 'rj-twenty-salesforce',
      aud: 'meridian-r26-api',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    TEST_SIGNING_SECRET,
  );
  return { headers: { authorization: `Bearer ${token}` } };
}

describe('R26-F52 Mutual Action Plan (MAP) & Shared Digital Deal Room', () => {
  const origSigning = process.env.R26_SIGNING_SECRET;
  const origEncryption = process.env.R26_ENCRYPTION_KEY;

  beforeAll(() => {
    process.env.R26_SIGNING_SECRET = TEST_SIGNING_SECRET;
    process.env.R26_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
  });

  afterAll(() => {
    process.env.R26_SIGNING_SECRET = origSigning;
    process.env.R26_ENCRYPTION_KEY = origEncryption;
  });

  function setup() {
    const f51 = createMockTypeOrmRepo<R26F51BuyerCommitteeGraphStateEntity>();
    const f52 = createMockTypeOrmRepo<R26F52MutualActionPlanStateEntity>();
    const f53 = createMockTypeOrmRepo<R26F53CompetitiveWinLossStateEntity>();
    const f54 =
      createMockTypeOrmRepo<R26F54RelationshipDecayScorerStateEntity>();
    const f55 = createMockTypeOrmRepo<R26F55CpqQuotePricerStateEntity>();
    const ledger = createMockTypeOrmRepo<R26Batch11UsageLedgerEntity>();
    const ckpt = createMockTypeOrmRepo<R26Batch11CheckpointEntity>();

    const repository = new TypeOrmR26Batch11StateRepository(
      f51.repo,
      f52.repo,
      f53.repo,
      f54.repo,
      f55.repo,
      ledger.repo,
      ckpt.repo,
    );
    const envService = new R26ProdEnvService();
    const authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: async () => null },
      {
        findActiveMembership: async (userId, workspaceId) => ({
          userId,
          workspaceId,
          roles:
            userId === 'user-b'
              ? ['viewer']
              : ['viewer', 'member', 'operator', 'admin'],
          active: true,
        }),
      },
    );
    const service = new R26F52MutualActionPlanService(repository, envService);
    const controller = new R26F52MutualActionPlanController(authGuard, service);
    return { controller, ledger, ckpt };
  }

  it('registers primary and alias controller paths', () => {
    const pathMeta = Reflect.getMetadata(
      'path',
      R26F52MutualActionPlanController,
    ) as string[];
    expect(pathMeta).toEqual([F52_PRIMARY_ROUTE, F52_ALIAS_ROUTE]);
  });

  it('validates milestone DAG and rejects duplicates, self-cycles, unknown IDs, and circular dependencies', () => {
    const milestones = [
      {
        milestoneId: 'm1',
        title: 'Security review',
        ownerSide: 'BUYER' as const,
        dueDate: '2026-12-22',
        status: 'COMPLETED' as const,
      },
      {
        milestoneId: 'm2',
        title: 'MSA redlines',
        ownerSide: 'JOINT' as const,
        dueDate: '2026-12-28',
        status: 'IN_PROGRESS' as const,
      },
    ];

    expect(
      validateMilestoneDag(milestones, [
        { prerequisiteMilestoneId: 'm1', dependentMilestoneId: 'm2' },
      ]),
    ).toEqual(['m1', 'm2']);

    expect(() =>
      validateMilestoneDag([...milestones, milestones[0]], []),
    ).toThrow(BadRequestException);

    expect(() =>
      validateMilestoneDag(milestones, [
        { prerequisiteMilestoneId: 'm1', dependentMilestoneId: 'm1' },
      ]),
    ).toThrow(BadRequestException);

    expect(() =>
      validateMilestoneDag(milestones, [
        { prerequisiteMilestoneId: 'm1', dependentMilestoneId: 'm-missing' },
      ]),
    ).toThrow(BadRequestException);

    expect(() =>
      validateMilestoneDag(milestones, [
        { prerequisiteMilestoneId: 'm1', dependentMilestoneId: 'm2' },
        { prerequisiteMilestoneId: 'm2', dependentMilestoneId: 'm1' },
      ]),
    ).toThrow(BadRequestException);
  });

  it('supports CRUD, idempotency replay, optimistic lock 409, SSE stream, and cascading delete', async () => {
    const { controller, ledger, ckpt } = setup();
    const req = buildReq('tenant-f52-1', 'user-1', ['operator', 'member']);

    const payload = {
      opportunityId: 'opp-acme-2026',
      dealRoomTitle: 'Acme Corp Enterprise Deal Room',
      targetCloseDate: '2027-01-31',
      milestones: [
        {
          milestoneId: 'm-discovery',
          title: 'Technical discovery sign-off',
          ownerSide: 'SELLER',
          dueDate: '2027-01-05',
          status: 'COMPLETED',
        },
        {
          milestoneId: 'm-security',
          title: 'InfoSec questionnaire approval',
          ownerSide: 'BUYER',
          dueDate: '2027-01-15',
          status: 'BLOCKED',
        },
      ],
      dependencies: [
        {
          prerequisiteMilestoneId: 'm-discovery',
          dependentMilestoneId: 'm-security',
        },
      ],
      guestBuyerEmails: ['cfo@acme.example.com', 'security@acme.example.com'],
      guestAclScope: 'COMMENT_AND_SIGN',
    };

    const created = await controller.create(req, 'idem-f52-0001', payload);
    expect(created.replayed).toBe(false);
    expect(created.manifest?.topologicalOrder).toEqual([
      'm-discovery',
      'm-security',
    ]);
    expect(created.manifest?.completionPct).toBe(50);
    expect(created.manifest?.blockedCount).toBe(1);
    expect(created.manifest?.guestBuyerCount).toBe(2);
    expect(created.manifest?.magicLinkTokenDigest).toHaveLength(64);
    expect(created.manifest?.magicLinkTokenDigest).not.toContain(
      TEST_SIGNING_SECRET,
    );
    expect(created.event.specversion).toBe('1.0');

    const replayed = await controller.create(req, 'idem-f52-0001', payload);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record?.id).toBe(created.record?.id);

    const id = created.record!.id;
    const updated = await controller.update(req, id, {
      expectedVersion: 1,
      status: 'COMPLETED',
      milestones: [
        {
          milestoneId: 'm-discovery',
          title: 'Technical discovery sign-off',
          ownerSide: 'SELLER',
          dueDate: '2027-01-05',
          status: 'COMPLETED',
        },
        {
          milestoneId: 'm-security',
          title: 'InfoSec questionnaire approval',
          ownerSide: 'BUYER',
          dueDate: '2027-01-15',
          status: 'COMPLETED',
        },
      ],
    });
    expect(updated.record.version).toBe(2);
    expect(updated.manifest.completionPct).toBe(100);
    expect(updated.manifest.blockedCount).toBe(0);

    await expect(
      controller.update(req, id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    const stream = await controller.stream(req, id);
    expect(stream).toContain('event: r26.f52.checkpoint');
    expect(stream).toContain('MAP_DEAL_ROOM_UPDATED');

    const usageBefore = await controller.usage(req);
    expect(usageBefore.totalUnits).toBe(3);

    const removed = await controller.remove(req, id);
    expect(removed.deleted).toBe(true);
    expect(removed.checkpointsRemoved).toBe(2);
    expect(ckpt.rows).toHaveLength(0);

    const usageAfter = await controller.usage(req);
    expect(usageAfter.totalUnits).toBe(3);
    expect(ledger.rows).toHaveLength(3);
  });

  it('enforces auth, RBAC, tenant isolation, and degraded fallback', async () => {
    const { controller } = setup();
    const tenantAReq = buildReq('tenant-a', 'user-a', ['operator', 'member']);
    const tenantBReq = buildReq('tenant-b', 'user-b', ['viewer']);

    await expect(
      controller.create({ headers: {} }, 'idem-unauth', {}),
    ).rejects.toThrow(UnauthorizedException);

    const created = await controller.create(tenantAReq, 'idem-iso-f52', {
      opportunityId: 'opp-iso-1',
      dealRoomTitle: 'Isolated Deal Room',
      targetCloseDate: '2027-02-15',
      milestones: [
        {
          milestoneId: 'm-legal',
          title: 'Legal review',
          ownerSide: 'JOINT',
          dueDate: '2027-02-01',
          status: 'PENDING',
        },
      ],
    });

    await expect(
      controller.getOne(tenantBReq, created.record!.id),
    ).rejects.toThrow(NotFoundException);

    await expect(
      controller.remove(tenantBReq, created.record!.id),
    ).rejects.toThrow(ForbiddenException);

    await controller.setDegradedMode(tenantAReq, { degraded: true });
    const degradedRes = await controller.create(tenantAReq, 'idem-deg-f52', {
      opportunityId: 'opp-deg-1',
      dealRoomTitle: 'Degraded Mode Deal Room',
      targetCloseDate: '2027-03-01',
      milestones: [
        {
          milestoneId: 'm-exec',
          title: 'Executive alignment',
          ownerSide: 'BUYER',
          dueDate: '2027-02-20',
          status: 'PENDING',
        },
      ],
    });
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
