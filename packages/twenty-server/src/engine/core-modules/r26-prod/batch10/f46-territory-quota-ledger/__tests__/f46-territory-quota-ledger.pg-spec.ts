import { EventEmitter2 } from '@nestjs/event-emitter';
import { TerritoryRecordListener } from '../territory-record.listener';
import {
  featureRepository,
  featureStoreArgs,
  featureGuard,
  registerFeatureFixture,
} from 'src/engine/core-modules/r26-prod/testing/r26-feature-fixture';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

registerFeatureFixture();

import { R26F46TerritoryQuotaLedgerController } from 'src/engine/core-modules/r26-prod/batch10/f46-territory-quota-ledger/f46-territory-quota-ledger.controller';
import {
  F46_ALIAS_ROUTE,
  F46_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch10/f46-territory-quota-ledger/f46-territory-quota-ledger.schema';
import {
  R26F46TerritoryQuotaLedgerService,
  validateTerritoryPriorityDag,
} from 'src/engine/core-modules/r26-prod/batch10/f46-territory-quota-ledger/f46-territory-quota-ledger.service';
import { TypeOrmR26Batch10StateRepository } from 'src/engine/core-modules/r26-prod/batch10/repositories/r26-batch10-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SIGNING_SECRET = 'r26-batch10-f46-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch10-f46-encryption-key-0123456789abcde';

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

describe('R26-F46 Dynamic Territory Assignment & Quota Attainment Ledger', () => {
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
    const repository = new TypeOrmR26Batch10StateRepository(
      ...featureStoreArgs(),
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
    const service = new R26F46TerritoryQuotaLedgerService(
      featureGuard(),
      repository,
      envService,
    );
    const controller = new R26F46TerritoryQuotaLedgerController(
      authGuard,
      service,
    );
    return { controller, repository, service };
  }

  it('registers primary and alias controller paths', () => {
    const pathMeta = Reflect.getMetadata(
      'path',
      R26F46TerritoryQuotaLedgerController,
    ) as string[];
    expect(pathMeta).toEqual([F46_PRIMARY_ROUTE, F46_ALIAS_ROUTE]);
  });

  it('validates priority DAG and rejects cyclic territory rules', () => {
    const rules = [
      {
        ruleId: 'r1',
        territoryCode: 'NA-WEST-ENT',
        geoMatch: 'US-WEST',
        segment: 'ENTERPRISE' as const,
        ownerRepId: 'rep-1',
        quotaUsd: 500_000,
        attainedUsd: 400_000,
      },
      {
        ruleId: 'r2',
        territoryCode: 'NA-ALL',
        geoMatch: 'US-WEST',
        segment: 'ENTERPRISE' as const,
        ownerRepId: 'rep-2',
        quotaUsd: 500_000,
        attainedUsd: 350_000,
      },
    ];
    expect(
      validateTerritoryPriorityDag(rules, [
        { higherPriorityRuleId: 'r1', lowerPriorityRuleId: 'r2' },
      ]),
    ).toEqual(['r1', 'r2']);

    expect(() =>
      validateTerritoryPriorityDag(rules, [
        { higherPriorityRuleId: 'r1', lowerPriorityRuleId: 'r2' },
        { higherPriorityRuleId: 'r2', lowerPriorityRuleId: 'r1' },
      ]),
    ).toThrow(BadRequestException);
  });

  it('supports CRUD, idempotency replay, optimistic lock 409, SSE stream, and cascading delete', async () => {
    const { controller } = setup();
    const req = buildReq('tenant-f46-1', 'user-1', ['operator', 'member']);

    const payload = {
      fiscalQuarter: 'FY27-Q2',
      rules: [
        {
          ruleId: 'west-ent',
          territoryCode: 'US-WEST-ENT',
          geoMatch: 'US-WEST',
          segment: 'ENTERPRISE',
          ownerRepId: 'ae-alice',
          quotaUsd: 600_000,
          attainedUsd: 480_000,
        },
        {
          ruleId: 'east-ent',
          territoryCode: 'US-EAST-ENT',
          geoMatch: 'US-EAST',
          segment: 'ENTERPRISE',
          ownerRepId: 'ae-bob',
          quotaUsd: 400_000,
          attainedUsd: 320_000,
        },
      ],
      precedenceEdges: [
        { higherPriorityRuleId: 'west-ent', lowerPriorityRuleId: 'east-ent' },
      ],
      sampleLeadGeo: 'US-WEST',
      sampleLeadSegment: 'ENTERPRISE',
    };

    const created = await controller.create(req, 'idem-f46-0001', payload);
    expect(created.replayed).toBe(false);
    expect(created.manifest?.matchedOwnerRepId).toBe('ae-alice');
    expect(created.manifest?.attainmentPct).toBe(80);
    expect(created.event.specversion).toBe('1.0');

    const replayed = await controller.create(req, 'idem-f46-0001', payload);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record?.id).toBe(created.record?.id);

    const id = created.record!.id;
    const updated = await controller.update(req, id, {
      expectedVersion: 1,
      status: 'COMPLETED',
    });
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(req, id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    const stream = await controller.stream(req, id);
    expect(stream).toContain('event: r26.f46.checkpoint');
    expect(stream).toContain('TERRITORY_LEDGER_UPDATED');

    const usageBefore = await controller.usage(req);
    expect(usageBefore.totalUnits).toBe(3);

    const removed = await controller.remove(req, id);
    expect(removed.deleted).toBe(true);
    expect(removed.checkpointsRemoved).toBe(2);
    expect(await featureRepository(46, 'checkpoints').find()).toHaveLength(0);

    const usageAfter = await controller.usage(req);
    expect(usageAfter.totalUnits).toBe(3);
    expect(await featureRepository(46, 'usage_ledger').find()).toHaveLength(3);
  });

  it('persists the posting, actor and reversal with the same optimistic write', async () => {
    const { controller } = setup();
    const request = buildReq('tenant-f46-credits', 'operator-id', [
      'operator',
      'member',
    ]);
    const created = await controller.create(request, 'ledger-credits', {
      fiscalQuarter: 'FY28-Q1',
      rules: [
        {
          ruleId: 'aa',
          territoryCode: 'west',
          ownerRepId: 'first',
          geoMatch: 'CA',
          segment: 'SMB',
          quotaUsd: 100,
        },
      ],
    });
    const id = created.record!.id;
    const credit = await controller.update(request, id, {
      expectedVersion: 1,
      posting: {
        kind: 'CREDIT',
        entryId: 'p1',
        cents: 1255,
        sourceId: 'deal',
        leadGeo: 'CA',
        leadSegment: 'SMB',
      },
    });
    expect(credit.manifest.totalAttainedUsd).toBe(12.55);
    const reversal = await controller.update(request, id, {
      expectedVersion: 2,
      posting: { kind: 'REVERSE', entryId: 'p2', reverses: 'p1' },
    });
    expect(reversal.manifest.totalAttainedUsd).toBe(0);
    expect(reversal.record.payloadJson.history).toMatchObject([
      { actorId: 'operator-id', cents: 1255 },
      { actorId: 'operator-id', cents: -1255 },
    ]);
  });
  it('binds native lead and won events to authorized workspace rows only', async () => {
    const { controller, repository, service } = setup();
    const workspaceId = 'native-territory';
    const bus = new EventEmitter2();
    const listener = new TerritoryRecordListener(
      bus,
      featureStoreArgs()[0],
      {
        findActiveMembership: async (userId, tenant) => ({
          userId,
          workspaceId: tenant,
          active: true,
          roles: userId === 'rep' ? ['operator'] : ['viewer'],
        }),
      },
      service,
    );
    listener.onModuleInit();
    const create = await controller.create(
      buildReq(workspaceId, 'rep', ['operator']),
      'native-ledger',
      {
        fiscalQuarter: 'FY28-Q1',
        rules: [
          {
            ruleId: 'aa',
            territoryCode: 'west',
            ownerRepId: 'first',
            geoMatch: 'CA',
            segment: 'SMB',
            quotaUsd: 100,
          },
        ],
      },
    );
    const read = () => service.getLedger(workspaceId, create.record!.id);
    const after = {
      createdAt: '2028-01-01',
      territoryGeo: 'CA',
      territorySegment: 'SMB',
      stage: 'CUSTOMER',
      normalizedBaseCents: 99999,
    };
    const send = (
      name: string,
      recordId: string,
      userId = 'rep',
      tenant = workspaceId,
    ) =>
      bus.emitAsync(name, {
        workspaceId: tenant,
        name,
        events: [
          {
            eventId: 'event-' + recordId,
            userId,
            recordId,
            properties: { before: { stage: 'NEW' }, after },
          },
        ],
      });
    await send('person.created', 'blocked', 'viewer');
    await send('company.created', 'foreign', 'rep', 'somewhere-else');
    expect((await read()).version).toBe(1);
    await send('company.created', 'company');
    await send('person.created', 'person');
    expect((await read()).payloadJson.assignments).toMatchObject([
      { leadId: 'company', ownerRepId: 'first' },
      { leadId: 'person', ownerRepId: 'first' },
    ]);
    await repository.createIdempotent('R26-F47', {
      tenantId: workspaceId,
      actorId: 'rep',
      idempotencyKey: 'source',
      status: 'COMPLETED',
      payloadJson: {
        dealId: 'opportunity',
        fxRateDate: '2028-02-01',
        baseCurrency: 'USD',
        normalizedBaseCents: 2350,
        lockedFxRate: 1.175,
      },
    });
    await send('opportunity.updated', 'other');
    await send('opportunity.updated', 'opportunity');
    await send('opportunity.updated', 'opportunity');
    expect((await read()).version).toBe(4);
    expect((await read()).payloadJson.history).toMatchObject([
      { sourceId: 'opportunity', cents: 2350, ownerRepId: 'first' },
    ]);
    listener.onModuleDestroy();
    expect(bus.listenerCount('person.created')).toBe(0);
  });
  it('routes closed allocations once and reverses the original cents after the source reopens', async () => {
    const { controller, repository } = setup();
    const tenantId = 'tenant-alloc';
    const request = buildReq(tenantId, 'rep', ['operator']);
    const create = await controller.create(request, 'alloc-ledger', {
      fiscalQuarter: 'FY28-Q1',
      rules: [
        {
          ruleId: 'aa',
          territoryCode: 'west',
          ownerRepId: 'first',
          geoMatch: 'CA',
          segment: 'SMB',
          quotaUsd: 100,
        },
      ],
    });
    const id = create.record!.id;
    const payloadJson = {
      dealId: 'opportunity-1',
      fxRateDate: '2028-03-31',
      baseCurrency: 'USD',
      normalizedBaseCents: 2350,
      lockedFxRate: 1.175,
    };
    const allocation = await repository.createIdempotent('R26-F47', {
      tenantId,
      actorId: 'rep',
      idempotencyKey: 'allocation',
      status: 'COMPLETED',
      payloadJson,
    });
    const closedDeal = {
      entryId: 'first',
      allocationId: allocation.record.id,
      allocationVersion: 1,
      leadGeo: 'ca',
      leadSegment: 'SMB',
    };
    await expect(
      controller.update(buildReq(tenantId, 'rep', ['member']), id, {
        expectedVersion: 1,
        closedDeal,
      }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.update(request, id, {
        expectedVersion: 1,
        closedDeal: { ...closedDeal, allocationVersion: 2 },
      }),
    ).rejects.toThrow(ConflictException);
    await expect(
      controller.update(request, id, {
        expectedVersion: 1,
        closedDeal: { ...closedDeal, cents: 1 },
      }),
    ).rejects.toThrow(BadRequestException);
    const credit = await controller.update(request, id, {
      expectedVersion: 1,
      closedDeal,
    });
    expect(credit.manifest.totalAttainedUsd).toBe(23.5);
    await expect(
      controller.update(request, id, {
        expectedVersion: 2,
        closedDeal: { ...closedDeal, entryId: 'second' },
      }),
    ).rejects.toThrow(ConflictException);
    await repository.updateOptimistic('R26-F47', {
      tenantId,
      id: allocation.record.id,
      actorId: 'rep',
      expectedVersion: 1,
      status: 'ACTIVE',
      payloadJson: { ...payloadJson, normalizedBaseCents: 500 },
    });
    const undo = await controller.update(request, id, {
      expectedVersion: 2,
      posting: { kind: 'REVERSE', entryId: 'undo', reverses: 'first' },
    });
    expect(undo.manifest.totalAttainedUsd).toBe(0);
    expect(undo.record.payloadJson.history).toMatchObject([
      { ownerRepId: 'first', cents: 2350, allocationVersion: 1 },
      { cents: -2350, lockedFxRate: 1.175 },
    ]);
  });
  it('persists lead assignments without granting credits or taking a caller-specified rep', async () => {
    const { controller } = setup();
    const req = buildReq('tenant-routing', 'rep', ['operator']);
    const created = await controller.create(req, 'lead-routing', {
      fiscalQuarter: 'FY28-Q1',
      rules: [
        {
          ruleId: 'west',
          territoryCode: 'CA',
          ownerRepId: 'alice',
          geoMatch: 'CA',
          segment: 'SMB',
          quotaUsd: 500,
        },
      ],
    });
    const id = created.record!.id;
    const lead = { leadId: 'lead-1', leadGeo: 'ca', leadSegment: 'SMB' };
    await expect(
      controller.update(req, id, {
        expectedVersion: 1,
        lead: { ...lead, ownerRepId: 'mallory' },
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.update(req, id, {
        expectedVersion: 1,
        lead: { ...lead, leadGeo: 'NY' },
      }),
    ).rejects.toThrow(BadRequestException);
    const assigned = await controller.update(req, id, {
      expectedVersion: 1,
      lead,
    });
    expect(assigned.manifest.totalAttainedUsd).toBe(0);
    await expect(
      controller.receiveEvent(req, id, { expectedVersion: 2, lead }),
    ).rejects.toThrow(ConflictException);
    await expect(
      controller.receiveEvent(req, id, {
        expectedVersion: 2,
        lead,
        status: 'COMPLETED',
      }),
    ).rejects.toThrow(BadRequestException);
    const next = await controller.receiveEvent(req, id, {
      expectedVersion: 2,
      lead: { ...lead, leadId: 'lead-2' },
    });
    expect(next.record.payloadJson.assignments).toHaveLength(2);
    expect(next.manifest.totalAttainedUsd).toBe(0);
    expect(assigned.record.payloadJson.assignments).toMatchObject([
      { ...lead, actorId: 'rep', ownerRepId: 'alice', version: 2 },
    ]);
    await expect(
      controller.update(req, id, { expectedVersion: 1, lead }),
    ).rejects.toThrow(ConflictException);
  });
  it('enforces auth, RBAC, tenant isolation, and degraded fallback', async () => {
    const { controller } = setup();
    const tenantAReq = buildReq('tenant-a', 'user-a', ['operator', 'member']);
    const tenantBReq = buildReq('tenant-b', 'user-b', ['viewer']);

    await expect(
      controller.create({ headers: {} }, 'idem-unauth', {}),
    ).rejects.toThrow(UnauthorizedException);

    const created = await controller.create(tenantAReq, 'idem-iso-f46', {
      fiscalQuarter: 'FY27-Q3',
      rules: [
        {
          ruleId: 'r-emea',
          territoryCode: 'EMEA-MM',
          geoMatch: 'EMEA',
          segment: 'MID_MARKET',
          ownerRepId: 'ae-claire',
          quotaUsd: 300_000,
          attainedUsd: 150_000,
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
    const degradedRes = await controller.create(tenantAReq, 'idem-deg-f46', {
      fiscalQuarter: 'FY27-Q4',
      rules: [
        {
          ruleId: 'r-emea',
          territoryCode: 'EMEA-MM',
          geoMatch: 'EMEA',
          segment: 'MID_MARKET',
          ownerRepId: 'ae-claire',
          quotaUsd: 300_000,
          attainedUsd: 150_000,
        },
      ],
    });
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
