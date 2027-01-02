import {
  featureStoreArgs,
  featureGuard,
  registerFeatureFixture,
} from 'src/engine/core-modules/r26-prod/testing/r26-feature-fixture';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { R26F64AccountHierarchyWhitespaceController } from 'src/engine/core-modules/r26-prod/batch13/f64-account-hierarchy-whitespace/f64-account-hierarchy-whitespace.controller';
import {
  R26_F64_EVENT_TYPE,
  R26_F64_FEATURE_CODE,
  type F64HierarchyComputationResult,
} from 'src/engine/core-modules/r26-prod/batch13/f64-account-hierarchy-whitespace/f64-account-hierarchy-whitespace.schema';
import { R26F64AccountHierarchyWhitespaceService } from 'src/engine/core-modules/r26-prod/batch13/f64-account-hierarchy-whitespace/f64-account-hierarchy-whitespace.service';
import { TypeOrmR26Batch13StateRepository } from 'src/engine/core-modules/r26-prod/batch13/repositories/r26-batch13-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
registerFeatureFixture();

const VALID_HIERARCHY_PAYLOAD = {
  hierarchyName: 'Acme Global Holdings',
  catalogProductLines: ['CRM', 'CPQ', 'Analytics', 'Billing'],
  currency: 'USD',
  accounts: [
    {
      accountId: 'acc-root',
      accountName: 'Acme Corp HQ',
      parentAccountId: null,
      annualRecurringRevenueUsd: 500_000,
      adoptedProductLines: ['CRM', 'Analytics'],
      region: 'NA',
    },
    {
      accountId: 'acc-l2',
      accountName: 'Acme EMEA',
      parentAccountId: 'acc-root',
      annualRecurringRevenueUsd: 300_000,
      adoptedProductLines: ['CRM'],
      region: 'EMEA',
    },
    {
      accountId: 'acc-l3',
      accountName: 'Acme DACH',
      parentAccountId: 'acc-l2',
      annualRecurringRevenueUsd: 200_000,
      arrVisibilityMasked: true,
      adoptedProductLines: ['CPQ'],
      region: 'EMEA',
    },
    {
      accountId: 'acc-l4',
      accountName: 'Acme Germany GmbH',
      parentAccountId: 'acc-l3',
      annualRecurringRevenueUsd: 100_000,
      adoptedProductLines: ['CRM', 'CPQ'],
      region: 'EMEA',
    },
    {
      accountId: 'acc-l5',
      accountName: 'Acme Munich Lab',
      parentAccountId: 'acc-l4',
      annualRecurringRevenueUsd: 50_000,
      adoptedProductLines: ['Billing'],
      region: 'EMEA',
    },
  ],
};

describe('R26-F64 Parent-Child Global Account Hierarchy & Whitespace Matrix', () => {
  let controller: R26F64AccountHierarchyWhitespaceController;
  let envService: R26ProdEnvService;
  let service: R26F64AccountHierarchyWhitespaceService;

  const makeAuthReq = (
    tenantId: string,
    actorId: string,
    roles: R26Role[],
  ): R26AuthRequestLike => {
    const cfg = envService.getValidatedConfig();
    const token = signR26Token(
      {
        sub: actorId,
        workspaceId: tenantId,
        roles,
        iss: cfg.issuer,
        aud: cfg.audience,
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      cfg.signingSecret,
    );
    return {
      headers: {
        authorization: `Bearer ${token}`,
      },
    };
  };

  beforeEach(() => {
    process.env.R26_SIGNING_SECRET =
      'r26-f64-test-signing-secret-must-be-32-plus-chars';
    process.env.R26_ENCRYPTION_KEY =
      'r26-f64-test-encryption-key-must-be-32-plus-chars';

    envService = new R26ProdEnvService();
    const authGuard = new R26ProdAuthGuard(envService, undefined, {
      findActiveMembership: async (userId: string, workspaceId: string) => ({
        userId,
        workspaceId,
        roles:
          userId === 'admin'
            ? ['admin']
            : userId.startsWith('viewer')
              ? ['viewer']
              : userId.startsWith('member')
                ? ['member']
                : ['operator'],
        active: true,
      }),
    });

    const repo = new TypeOrmR26Batch13StateRepository(...featureStoreArgs());

    service = new R26F64AccountHierarchyWhitespaceService(
      featureGuard(),
      repo,
      authGuard,
      envService,
    );
    controller = new R26F64AccountHierarchyWhitespaceController(service);
  });

  it('binds names to a live workspace Company and protects its ARR', async () => {
    const tenant = '11111111-1111-4111-8111-111111111111';
    const body = {
      ...VALID_HIERARCHY_PAYLOAD,
      bindCompanies: true,
      accounts: [
        {
          ...VALID_HIERARCHY_PAYLOAD.accounts[0],
          accountId: '22222222-2222-4222-8222-222222222222',
        },
      ],
    };
    const saved = await controller.create(
      makeAuthReq(tenant, 'admin', ['admin']),
      body,
      'bound-company',
    );
    expect(JSON.stringify(saved.result)).toContain('Bound Company');
    expect(JSON.stringify(saved.result)).not.toContain('123456');
    await expect(
      controller.create(
        makeAuthReq(tenant, 'member-1', ['member']),
        body,
        'reject-company',
      ),
    ).rejects.toThrow(ForbiddenException);
  });
  it('computes 5-level ARR rollup with masked subsidiary privacy, whitespace matrix, attestation, and idempotent replay', async () => {
    const req = makeAuthReq('tenant-a', 'member-1', ['member']);
    const first = await controller.create(
      req,
      VALID_HIERARCHY_PAYLOAD,
      'idem-f64-1',
    );
    expect(first.replayed).toBe(false);
    expect(first.version).toBe(1);
    expect(JSON.stringify(first.result)).not.toContain(
      '"annualRecurringRevenueUsd":200000',
    );
    expect(first.cloudEvent.type).toBe(R26_F64_EVENT_TYPE);

    const result = first.result as unknown as F64HierarchyComputationResult;
    expect(result.accountCount).toBe(5);
    expect(result.maxDepthObserved).toBe(5);
    // 500k + 300k + 0 (masked 200k) + 100k + 50k = 950k visible ARR
    expect(result.globalVisibleArrUsd).toBe(950_000);
    expect(result.totalMaskedAccounts).toBe(1);
    expect(result.slaWithin100ms).toBe(true);
    expect(result.hierarchyDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.attestationHmac).toMatch(/^[a-f0-9]{64}$/);

    const maskedNode = result.nodes.find((n) => n.accountId === 'acc-l3');
    expect(maskedNode?.directArrUsd).toBeNull();
    expect(maskedNode?.rolledUpArrUsd).toBe(150_000);
    expect(maskedNode?.maskedSubsidiaryCount).toBe(1);

    const rootWhitespace = result.whitespaceMatrix.find(
      (r) => r.accountId === 'acc-root',
    );
    expect(rootWhitespace?.whitespaceProductLines).toEqual(['Billing', 'CPQ']);
    expect(rootWhitespace?.adoptionCoveragePct).toBe(50);

    const replay = await controller.create(
      req,
      VALID_HIERARCHY_PAYLOAD,
      'idem-f64-1',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.id).toBe(first.id);
  });

  it('refreshes the graph after a move and rejects stale parents', async () => {
    const req = makeAuthReq('tenant-a', 'member-1', ['member']);
    const created = await controller.create(
      req,
      VALID_HIERARCHY_PAYLOAD,
      'move-64',
    );
    const move = (parentAccountId: string | null) =>
      controller.update(req, created.id, {
        expectedVersion: 1,
        accounts: VALID_HIERARCHY_PAYLOAD.accounts.map((account) =>
          account.accountId === 'acc-l5'
            ? { ...account, parentAccountId }
            : account,
        ),
      });
    const moved = await move(null);
    await expect(move('acc-root')).rejects.toThrow(ConflictException);
    expect(moved.record.payloadJson.maxDepthObserved).toBe(4);
  });
  it('rejects cycles, self-parents, duplicate IDs, missing parents, and depth > 5', async () => {
    const req = makeAuthReq('tenant-a', 'member-1', ['member']);

    await expect(
      controller.create(
        req,
        {
          ...VALID_HIERARCHY_PAYLOAD,
          accounts: [
            {
              accountId: 'a1',
              accountName: 'Self Loop',
              parentAccountId: 'a1',
              annualRecurringRevenueUsd: 100,
            },
          ],
        },
        'idem-self',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.create(
        req,
        {
          ...VALID_HIERARCHY_PAYLOAD,
          accounts: [
            {
              accountId: 'a1',
              accountName: 'Node 1',
              parentAccountId: 'a2',
              annualRecurringRevenueUsd: 100,
            },
            {
              accountId: 'a2',
              accountName: 'Node 2',
              parentAccountId: 'a1',
              annualRecurringRevenueUsd: 100,
            },
          ],
        },
        'idem-cycle',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.create(
        req,
        {
          ...VALID_HIERARCHY_PAYLOAD,
          accounts: [
            ...VALID_HIERARCHY_PAYLOAD.accounts,
            {
              accountId: 'acc-l6',
              accountName: 'Too Deep',
              parentAccountId: 'acc-l5',
              annualRecurringRevenueUsd: 10_000,
            },
          ],
        },
        'idem-depth-6',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.create(
        req,
        {
          ...VALID_HIERARCHY_PAYLOAD,
          accounts: [
            VALID_HIERARCHY_PAYLOAD.accounts[0],
            VALID_HIERARCHY_PAYLOAD.accounts[0],
          ],
        },
        'idem-dup',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.create(
        req,
        {
          ...VALID_HIERARCHY_PAYLOAD,
          accounts: [
            {
              accountId: 'orphan',
              accountName: 'Orphan',
              parentAccountId: 'missing-parent',
              annualRecurringRevenueUsd: 10_000,
            },
          ],
        },
        'idem-missing-parent',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('supports optimistic locking, SSE checkpoint streaming, degraded mode isolation, and non-refunded delete ledger', async () => {
    const memberReq = makeAuthReq('tenant-a', 'member-1', ['member']);
    const operatorReq = makeAuthReq('tenant-a', 'operator-1', ['operator']);
    const otherTenantReq = makeAuthReq('tenant-b', 'operator-2', ['operator']);

    const created = await controller.create(
      memberReq,
      VALID_HIERARCHY_PAYLOAD,
      'idem-life-1',
    );

    // Idempotency payload conflict
    await expect(
      controller.create(
        memberReq,
        {
          ...VALID_HIERARCHY_PAYLOAD,
          hierarchyName: 'Different Name',
        },
        'idem-life-1',
      ),
    ).rejects.toThrow(ConflictException);

    // Optimistic lock update
    const updated = await controller.update(memberReq, created.id, {
      expectedVersion: 1,
      status: 'DEGRADED',
      hierarchyName: 'Acme Global Holdings v2',
    });
    expect(updated.record.version).toBe(2);
    expect(updated.record.status).toBe('DEGRADED');

    // Stale version conflict
    await expect(
      controller.update(memberReq, created.id, {
        expectedVersion: 1,
        status: 'ACTIVE',
      }),
    ).rejects.toThrow(ConflictException);

    // SSE stream includes checkpoint digestSha256
    const sse = await controller.stream(memberReq, created.id);
    expect(sse).toContain('digestSha256');
    expect(sse).toContain('HIERARCHY_COMPUTED');
    expect(sse).toContain('HIERARCHY_UPDATED');

    // Degraded mode isolated to tenant-a
    await controller.setDegradedMode(operatorReq, {
      enabled: true,
      reason: 'maintenance',
    });
    await expect(
      controller.create(memberReq, VALID_HIERARCHY_PAYLOAD, 'idem-degraded'),
    ).rejects.toThrow(ServiceUnavailableException);

    const tenantBCreated = await controller.create(
      otherTenantReq,
      VALID_HIERARCHY_PAYLOAD,
      'idem-tenant-b',
    );
    expect(tenantBCreated.tenantId).toBe('tenant-b');

    // Cascading delete preserves non-refunded ledger usage
    const deleted = await controller.delete(operatorReq, created.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usage = await controller.getUsage(operatorReq);
    expect(usage.featureCode).toBe(R26_F64_FEATURE_CODE);
    expect(usage.totalUnits).toBe(2);
    expect(usage.totalEvents).toBe(3);
  });

  it('enforces authentication and RBAC roles', async () => {
    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );

    const viewerReq = makeAuthReq('tenant-a', 'viewer-1', ['viewer']);
    await expect(
      controller.create(viewerReq, VALID_HIERARCHY_PAYLOAD, 'idem-rbac-1'),
    ).rejects.toThrow(ForbiddenException);

    const memberReq = makeAuthReq('tenant-a', 'member-1', ['member']);
    await expect(controller.delete(memberReq, randomUUID())).rejects.toThrow(
      ForbiddenException,
    );

    expect(service).toBeDefined();
  });
});
