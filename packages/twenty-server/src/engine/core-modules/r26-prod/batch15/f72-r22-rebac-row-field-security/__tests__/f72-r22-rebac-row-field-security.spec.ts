import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { lastValueFrom, of } from 'rxjs';
import { type Repository } from 'typeorm';

import {
  type R26Batch15CheckpointEntity,
  type R26Batch15UsageLedgerEntity,
  type R26F71SfdcHubspotMigratorStateEntity,
  type R26F72R22RebacRowFieldSecurityStateEntity,
  type R26F73RevenueMcpServerStateEntity,
  type R26F74GraphqlSqlReadReplicaStateEntity,
  type R26F75SovereignResidencyShardsStateEntity,
} from 'src/engine/core-modules/r26-prod/batch15/entities/r26-batch15.entities';
import {
  maskSensitiveFieldsDeep,
  R26F72FieldMaskingInterceptor,
} from 'src/engine/core-modules/r26-prod/batch15/f72-r22-rebac-row-field-security/f72-field-masking.interceptor';
import { R26F72R22RebacRowFieldSecurityController } from 'src/engine/core-modules/r26-prod/batch15/f72-r22-rebac-row-field-security/f72-r22-rebac-row-field-security.controller';
import {
  F72_ALIAS_ROUTE,
  F72_EVENT_TYPE,
  F72_FEATURE_CODE,
  F72_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch15/f72-r22-rebac-row-field-security/f72-r22-rebac-row-field-security.schema';
import { R26F72R22RebacRowFieldSecurityService } from 'src/engine/core-modules/r26-prod/batch15/f72-r22-rebac-row-field-security/f72-r22-rebac-row-field-security.service';
import { TypeOrmR26Batch15StateRepository } from 'src/engine/core-modules/r26-prod/batch15/repositories/r26-batch15-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { type R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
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

describe('R26-F72 Granular R22 ReBAC Row, Field & Territory Security', () => {
  const signingSecret = 'r26-test-signing-secret-f72-32bytes!!';

  function buildHarness(cloudEventBus?: R26CloudEventBusService) {
    process.env.R26_SIGNING_SECRET = signingSecret;
    process.env.R26_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const f71Repo = createMockRepo<R26F71SfdcHubspotMigratorStateEntity>();
    const f72Repo = createMockRepo<R26F72R22RebacRowFieldSecurityStateEntity>();
    const f73Repo = createMockRepo<R26F73RevenueMcpServerStateEntity>();
    const f74Repo = createMockRepo<R26F74GraphqlSqlReadReplicaStateEntity>();
    const f75Repo = createMockRepo<R26F75SovereignResidencyShardsStateEntity>();
    const ledgerRepo = createMockRepo<R26Batch15UsageLedgerEntity>();
    const cpRepo = createMockRepo<R26Batch15CheckpointEntity>();

    const stateRepo = new TypeOrmR26Batch15StateRepository(
      f71Repo as unknown as Repository<R26F71SfdcHubspotMigratorStateEntity>,
      f72Repo as unknown as Repository<R26F72R22RebacRowFieldSecurityStateEntity>,
      f73Repo as unknown as Repository<R26F73RevenueMcpServerStateEntity>,
      f74Repo as unknown as Repository<R26F74GraphqlSqlReadReplicaStateEntity>,
      f75Repo as unknown as Repository<R26F75SovereignResidencyShardsStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch15UsageLedgerEntity>,
      cpRepo as unknown as Repository<R26Batch15CheckpointEntity>,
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

    const service = new R26F72R22RebacRowFieldSecurityService(
      stateRepo,
      envService,
      cloudEventBus,
    );
    const controller = new R26F72R22RebacRowFieldSecurityController(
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
            iss: 'rj-twenty-salesforce',
            aud: 'meridian-r26-api',
            exp: Math.floor(Date.now() / 1000) + 3600,
          },
          signingSecret,
        )}`,
      },
    });

    // Keep cfg referenced so env validation is asserted in harness setup
    expect(cfg.issuer).toBe('rj-twenty-salesforce');

    return { controller, service, f72Repo, ledgerRepo, cpRepo, makeReq };
  }

  const basePayload = {
    policyName: 'soc2_hipaa_territory_guard',
    tableName: 'crm_accounts',
    actorRelations: ['viewer', 'editor'],
    actorTerritories: ['NA/US'],
    enforceStrictMasking: true,
    requireTerritoryScope: true,
    rows: [
      {
        rowId: 'ROW-001',
        territoryPath: 'NA/US/WEST',
        fields: {
          accountName: 'Acme Corp',
          ssn: '123-45-6789',
          salary: 185000,
          taxId: '98-7654321',
          medicalNotes: 'Annual wellness cleared',
          bankAccount: 'ACCT-99887766',
        },
      },
      {
        rowId: 'ROW-002',
        territoryPath: 'EMEA/UK/LONDON',
        fields: {
          accountName: 'Britannia Ltd',
          ssn: '999-88-7766',
          compensation: 210000,
        },
      },
    ],
  };

  it('registers both primary and alias routes on controller metadata', () => {
    const controllerPaths = Reflect.getMetadata(
      PATH_METADATA,
      R26F72R22RebacRowFieldSecurityController,
    );
    expect(controllerPaths).toEqual([F72_PRIMARY_ROUTE, F72_ALIAS_ROUTE]);
  });

  it('evaluates batched R22 checks (eliminating N+1), masks SOC2/HIPAA fields, denies cross-territory rows, generates PG RLS SQL, and handles full CRUD lifecycle', async () => {
    const { controller, f72Repo, ledgerRepo, cpRepo, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    const created = await controller.create(
      memberReq,
      basePayload,
      'idem-f72-001',
    );
    expect(created.feature).toBe(F72_FEATURE_CODE);
    expect(created.replayed).toBe(false);
    expect(created.cloudEvent.type).toBe(F72_EVENT_TYPE);
    expect(created.evaluation.batchedCheckCount).toBe(1);
    expect(created.evaluation.naiveNPlusOneQueries).toBe(9);
    expect(created.evaluation.queriesEliminated).toBe(8);
    expect(created.evaluation.checkLatencyMs).toBeLessThan(10);
    expect(created.evaluation.withinLatencyBudget).toBe(true);
    expect(created.evaluation.allowedRowCount).toBe(1);
    expect(created.evaluation.deniedRowCount).toBe(1);
    expect(created.evaluation.maskedFieldCount).toBe(5);
    expect(created.evaluation.decisionDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(created.evaluation.attestationHmac).toMatch(/^[a-f0-9]{64}$/);

    // Verify deterministic SOC2/HIPAA masking — never leaks raw sensitive values
    const row1 = created.evaluation.decisions.find(
      (d) => d.rowId === 'ROW-001',
    );
    expect(row1?.allowed).toBe(true);
    expect(row1?.fields?.accountName).toBe('Acme Corp');
    expect(row1?.fields?.ssn).toBe('***-**-6789');
    expect(row1?.fields?.taxId).toBe('***-**-4321');
    expect(row1?.fields?.salary).toBe('[REDACTED_SOC2_HIPAA]');
    expect(row1?.fields?.medicalNotes).toBe('[REDACTED_SOC2_HIPAA]');
    expect(row1?.fields?.bankAccount).toBe('[REDACTED_SOC2_HIPAA]');

    // Verify cross-territory row denial
    const row2 = created.evaluation.decisions.find(
      (d) => d.rowId === 'ROW-002',
    );
    expect(row2?.allowed).toBe(false);
    expect(row2?.denialReason).toBe('CROSS_TERRITORY_SCOPE_DENIED');
    expect(row2?.fields).toBeUndefined();

    // Verify PG RLS SQL preview
    expect(created.evaluation.rlsPolicySqlPreview).toContain('CREATE POLICY');
    expect(created.evaluation.rlsPolicySqlPreview).toContain(
      "current_setting('app.tenant_id', true)",
    );
    expect(created.evaluation.rlsPolicySqlPreview).toContain(
      "current_setting('app.territory_scope', true)",
    );
    expect(f72Repo.save).toHaveBeenCalled();

    // Idempotency replay
    const replay = await controller.create(
      memberReq,
      basePayload,
      'idem-f72-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    // 409 idempotency payload conflict
    await expect(
      controller.create(
        memberReq,
        { ...basePayload, tableName: 'crm_opportunities' },
        'idem-f72-001',
      ),
    ).rejects.toThrow(ConflictException);

    // Tenant isolation
    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    // Optimistic update with field_unmask + admin relations -> unmasks and allows cross-territory
    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      actorRelations: ['viewer', 'field_unmask', 'admin'],
      rows: basePayload.rows,
    });
    expect(updated.evaluation.canUnmaskSensitiveFields).toBe(true);
    expect(updated.evaluation.hasTerritoryAdminOverride).toBe(true);
    expect(updated.evaluation.allowedRowCount).toBe(2);
    expect(updated.evaluation.deniedRowCount).toBe(0);
    expect(updated.evaluation.maskedFieldCount).toBe(0);
    expect(
      updated.evaluation.decisions.find((d) => d.rowId === 'ROW-001')?.fields
        ?.ssn,
    ).toBe('123-45-6789');
    expect(
      updated.evaluation.decisions.find((d) => d.rowId === 'ROW-001')?.fields
        ?.salary,
    ).toBe(185000);

    // 409 optimistic lock conflict
    await expect(
      controller.update(memberReq, created.record.id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    // SSE stream output
    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: REBAC_EVALUATED_PARTIAL_DENY');
    expect(sse).toContain('event: REBAC_REEVALUATED_ALLOW');

    // Usage before delete
    const usageBefore = await controller.usage(memberReq);
    const unitsBefore = usageBefore.totalUnits;
    expect(unitsBefore).toBe(4);

    // Cascading delete + immutable usage ledger (never refunds)
    const deleted = await controller.remove(operatorReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);
    expect(
      cpRepo.rows.filter((c) => c.resourceId === created.record.id),
    ).toHaveLength(0);

    const usageAfter = await controller.usage(memberReq);
    expect(usageAfter.totalUnits).toBe(unitsBefore);
    expect(ledgerRepo.rows).toHaveLength(3);
  });

  it('allows compliance_auditor relation to unmask sensitive SOC2/HIPAA fields', async () => {
    const { controller, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');

    const res = await controller.create(
      memberReq,
      {
        ...basePayload,
        actorRelations: ['compliance_auditor'],
        actorTerritories: ['NA/US', 'EMEA'],
      },
      'idem-f72-audit-1',
    );
    expect(res.evaluation.canUnmaskSensitiveFields).toBe(true);
    expect(res.evaluation.maskedFieldCount).toBe(0);
    expect(res.evaluation.allowedRowCount).toBe(2);
    expect(res.evaluation.decisions[0].fields?.ssn).toBe('123-45-6789');
  });

  it('enforces 401/403 auth guards, isolates degraded mode fallback, and trips circuit breaker on non-4xx errors', async () => {
    const { controller, f72Repo, makeReq } = buildHarness();
    const viewerReq = makeReq('viewer-1', 'ws-alpha');
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');

    // 401 unauthenticated
    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    // 403 viewer mutation
    await expect(
      controller.create(viewerReq, basePayload, 'idem-f72-v1'),
    ).rejects.toThrow(ForbiddenException);
    // 403 member on operator-only degraded-mode & delete
    await expect(
      controller.setDegradedMode(memberReq, { degraded: true }),
    ).rejects.toThrow(ForbiddenException);
    await expect(controller.remove(memberReq, 'id-1')).rejects.toThrow(
      ForbiddenException,
    );
    // 400 missing idempotency key
    await expect(controller.create(memberReq, basePayload)).rejects.toThrow(
      BadRequestException,
    );

    // Degraded mode fallback envelope
    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      basePayload,
      'idem-f72-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.fallback?.degraded_fallback_used).toBe(true);

    // Circuit breaker opens after 5 consecutive non-4xx failures for isolated tenant
    const cbTenantReq = makeReq('member-cb', 'ws-gamma');
    f72Repo.save.mockRejectedValue(new Error('DB connection lost'));
    for (let i = 0; i < 5; i += 1) {
      await expect(
        controller.create(cbTenantReq, basePayload, `idem-f72-cb-${i}`),
      ).rejects.toThrow('DB connection lost');
    }
    f72Repo.save.mockImplementation(async (entity) => {
      f72Repo.rows.push(entity);
      return entity;
    });
    const afterOpen = await controller.create(
      cbTenantReq,
      basePayload,
      'idem-f72-cb-after',
    );
    expect(afterOpen.record.status).toBe('DEGRADED');
    expect(afterOpen.fallback?.degraded_fallback_used).toBe(true);
  });

  it('publishes CloudEvent via optional R26CloudEventBusService when creating a security policy', async () => {
    const publishMock = jest.fn();
    const mockBus = {
      publish: publishMock,
    } as unknown as R26CloudEventBusService;
    const { controller, makeReq } = buildHarness(mockBus);
    const memberReq = makeReq('member-1', 'ws-alpha');

    const created = await controller.create(
      memberReq,
      basePayload,
      'idem-f72-event-bus',
    );

    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(publishMock).toHaveBeenCalledWith(
      F72_FEATURE_CODE,
      created.cloudEvent,
    );
  });

  it('masks nested SOC2/HIPAA fields in R26F72FieldMaskingInterceptor for standard reps, unmasks for compliance_auditor, and handles arrays/nulls/cycles safely', async () => {
    const interceptor = new R26F72FieldMaskingInterceptor();
    const sampleResponse = {
      accountName: 'Acme Corp',
      ssn: '123-45-6789',
      compensation: {
        salary: 180000,
      },
      contacts: [
        {
          name: 'Jane',
          SocialSecurityNumber: '987-65-4321',
          taxId: '12-3456789',
          EIN: '99-1234567',
          medicalNotes: 'Confidential',
          healthRecord: 'HR-001',
          bankAccount: 'ACCT-111',
          routingNumber: '021000021',
          IBAN: 'DE89370400440532013000',
        },
        null,
      ],
    };

    const makeCtx = (r26Principal?: {
      tenantId: string;
      actorId: string;
      roles: readonly string[];
      permissions?: readonly string[];
      authMethod: 'bearer_token';
    }): ExecutionContext =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({ r26Principal }),
        }),
      }) as unknown as ExecutionContext;

    const makeHandler = (value: unknown): CallHandler => ({
      handle: () => of(value),
    });

    // Standard rep -> masked
    const maskedOut = (await lastValueFrom(
      interceptor.intercept(
        makeCtx({
          tenantId: 'ws-alpha',
          actorId: 'rep-1',
          roles: ['member'],
          authMethod: 'bearer_token',
        }),
        makeHandler(sampleResponse),
      ),
    )) as Record<string, unknown>;

    expect(maskedOut.accountName).toBe('Acme Corp');
    expect(maskedOut.ssn).toBe('[REDACTED_SOC2_HIPAA]');
    expect(maskedOut.compensation).toBe('[REDACTED_SOC2_HIPAA]');
    const maskedContacts = maskedOut.contacts as Array<Record<
      string,
      unknown
    > | null>;
    expect(maskedContacts[0]?.name).toBe('Jane');
    expect(maskedContacts[0]?.SocialSecurityNumber).toBe(
      '[REDACTED_SOC2_HIPAA]',
    );
    expect(maskedContacts[0]?.taxId).toBe('[REDACTED_SOC2_HIPAA]');
    expect(maskedContacts[0]?.EIN).toBe('[REDACTED_SOC2_HIPAA]');
    expect(maskedContacts[0]?.medicalNotes).toBe('[REDACTED_SOC2_HIPAA]');
    expect(maskedContacts[0]?.healthRecord).toBe('[REDACTED_SOC2_HIPAA]');
    expect(maskedContacts[0]?.bankAccount).toBe('[REDACTED_SOC2_HIPAA]');
    expect(maskedContacts[0]?.routingNumber).toBe('[REDACTED_SOC2_HIPAA]');
    expect(maskedContacts[0]?.IBAN).toBe('[REDACTED_SOC2_HIPAA]');
    expect(maskedContacts[1]).toBeNull();

    // compliance_auditor -> unmasked
    const auditorOut = await lastValueFrom(
      interceptor.intercept(
        makeCtx({
          tenantId: 'ws-alpha',
          actorId: 'auditor-1',
          roles: ['compliance_auditor'],
          authMethod: 'bearer_token',
        }),
        makeHandler(sampleResponse),
      ),
    );
    expect(auditorOut).toBe(sampleResponse);

    // permission r26:field:unmask -> unmasked
    const permOut = await lastValueFrom(
      interceptor.intercept(
        makeCtx({
          tenantId: 'ws-alpha',
          actorId: 'priv-1',
          roles: ['member'],
          permissions: ['r26:field:unmask'],
          authMethod: 'bearer_token',
        }),
        makeHandler(sampleResponse),
      ),
    );
    expect(permOut).toBe(sampleResponse);

    // Cycle safety + null handling via maskSensitiveFieldsDeep
    const cyclic: Record<string, unknown> = {
      safe: 'ok',
      ssn: '111-22-3333',
    };
    cyclic.self = cyclic;
    const cyclicOut = maskSensitiveFieldsDeep(cyclic, false) as Record<
      string,
      unknown
    >;
    expect(cyclicOut.safe).toBe('ok');
    expect(cyclicOut.ssn).toBe('[REDACTED_SOC2_HIPAA]');
    expect(cyclicOut.self).toBe(cyclic);
    expect(maskSensitiveFieldsDeep(null, false)).toBeNull();
  });
});
