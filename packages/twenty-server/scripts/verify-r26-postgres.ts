import { consentMessage } from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/intent-delivery';
import { CreateBuyingIntentFeedSchema } from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/f62-buying-intent-feed.schema';
import { MaterializeR26FormulasSlowInstanceCommand } from 'src/database/commands/upgrade-version-command/2-72/2-72-instance-command-slow-1798800000120-materialize-r26-formulas';
import { ProjectR26AttributionTouchesSlowInstanceCommand } from 'src/database/commands/upgrade-version-command/2-72/2-72-instance-command-slow-1798800000123-project-r26-attribution-touches';
import 'reflect-metadata';
import { CANDIDATE_LOOKUP_SQL } from 'src/engine/core-modules/r26-prod/batch14/repositories/r26-batch14-state.repository';
import { format } from 'node:util';
import { verifyR26Upgrade } from './__tests__/r26-upgrade.assertions';
import { MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { attributionReceiptMessage } from 'src/engine/core-modules/r26-prod/batch13/f61-multi-touch-attribution/attribution-receipt';
import { createHmac, createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { globSync, readFileSync } from 'node:fs';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { DataSource, type EntityManager } from 'typeorm';

import { R26FoundationModule } from 'src/engine/core-modules/r26-prod/r26-foundation.module';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26TenantResilienceGuard } from 'src/engine/core-modules/r26-prod/security/r26-resilience.service';
import {
  R26ProdAuthGuard,
  R26_WORKSPACE_SESSION,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { type R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';

function report(...parts: unknown[]) {
  process.stdout.write(format(...parts) + '\n');
}

const run = async () => {
  const attributionSecret = randomBytes(32).toString('hex');
  process.env.R26_ATTRIBUTION_RECEIPT_SECRET = attributionSecret;
  process.env.R26_SIGNING_SECRET = randomBytes(32).toString('hex');
  process.env.R26_ENCRYPTION_KEY = randomBytes(32).toString('hex');
  const intentKey = randomBytes(32).toString('hex');
  process.env.R26_INTENT_CONSENT_SECRET = intentKey;
  process.env.R26_INTENT_WEBHOOK_G2_SECRET = randomBytes(32).toString('hex');
  let intentReceipt = '';
  const url = process.env.R26_TEST_DATABASE_URL;
  if (!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) {
    throw new Error('Use a disposable local PostgreSQL 16 test server');
  }
  const admin = new DataSource({ type: 'postgres', url });
  await admin.initialize();
  const name = 'r26_test_' + randomBytes(8).toString('hex');
  const password = randomBytes(24).toString('hex');
  const dbUrl = new URL(url);
  dbUrl.pathname = '/' + name;
  const base = join(process.cwd(), 'src/engine/core-modules/r26-prod');
  const options = {
    type: 'postgres' as const,
    schema: 'core',
    entities: [base + '/batch*/entities/*.entities.ts'],
    migrations: [base + '/batch*/migrations/*.ts'],
    installExtensions: false,
  };
  const owner = new DataSource({ ...options, url: dbUrl.href });
  dbUrl.username = name;
  dbUrl.password = password;
  const runtime = new DataSource({
    ...options,
    url: dbUrl.href,
    extra: { max: 5 },
  });
  try {
    const [version] = await admin.query('show server_version_num');
    assert.equal(Math.floor(Number(version.server_version_num) / 10000), 16);
    await admin.query(
      `CREATE ROLE ${name} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`,
    );
    await admin.query(`CREATE DATABASE ${name}`);
    await owner.initialize();
    await owner.query('CREATE SCHEMA core');
    // Only the upstream columns used by the auth adapters are required in the disposable database.
    await owner.query(`
    CREATE TABLE core.workspace(id uuid PRIMARY KEY, "databaseSchema" text NOT NULL);
    CREATE SCHEMA workspace_fixture;
    INSERT INTO core.workspace VALUES ('11111111-1111-4111-8111-111111111111','workspace_fixture');
    CREATE TABLE workspace_fixture.company(id uuid PRIMARY KEY, name text, "deletedAt" timestamptz, "annualRecurringRevenueAmountMicros" bigint, "annualRecurringRevenueCurrencyCode" text);
    INSERT INTO workspace_fixture.company VALUES ('22222222-2222-4222-8222-222222222222','Bound Company',null,123456000000,'USD'),('33333333-3333-4333-8333-333333333333','Other Company',null,0,'USD');
    CREATE TABLE workspace_fixture.person(id uuid PRIMARY KEY,"companyId" uuid REFERENCES workspace_fixture.company(id),"updatedAt" timestamptz,"deletedAt" timestamptz);
    CREATE TABLE workspace_fixture.opportunity(id uuid PRIMARY KEY,"companyId" uuid REFERENCES workspace_fixture.company(id),"pointOfContactId" uuid REFERENCES workspace_fixture.person(id),"updatedAt" timestamptz);
    INSERT INTO workspace_fixture.person(id,"companyId") SELECT gen_random_uuid(),id FROM workspace_fixture.company;
    INSERT INTO workspace_fixture.opportunity(id,"companyId") SELECT gen_random_uuid(),id FROM workspace_fixture.company;
    GRANT USAGE ON SCHEMA workspace_fixture TO ${name};
    GRANT SELECT,UPDATE ON ALL TABLES IN SCHEMA workspace_fixture TO ${name};
    CREATE TABLE core."apiKey" (id uuid PRIMARY KEY, "workspaceId" uuid, name text, "expiresAt" timestamptz, "revokedAt" timestamptz);
    CREATE TABLE core."userWorkspace"(id uuid PRIMARY KEY, "userId" uuid, "workspaceId" uuid, "deletedAt" timestamptz);
    CREATE TABLE core."roleTarget"("userWorkspaceId" uuid, "workspaceId" uuid, "roleId" uuid, "isSystemSideEffect" boolean);
    CREATE TABLE core."role"(id uuid PRIMARY KEY, "workspaceId" uuid, "canUpdateAllSettings" boolean,"canDestroyAllObjectRecords" boolean,"canCreateAllObjectRecords" boolean,"canUpdateAllObjectRecords" boolean,"canReadAllObjectRecords" boolean);
  `);
    await verifyR26Upgrade(owner, report);
    const pending = await owner.driver.createSchemaBuilder().log();
    assert.deepEqual(
      pending.upQueries.map((step) => step.query),
      [],
    );
    report('PASS zero pending TypeORM changes after R26 upgrade');
    assert.equal(owner.entityMetadatas.length, 112);
    const [rls] = await owner.query(
      "SELECT count(*) FROM pg_class WHERE relnamespace='core'::regnamespace AND relkind='r' AND relrowsecurity AND relforcerowsecurity",
    );
    assert.equal(Number(rls.count), 118);
    const [indexes] = await owner.query(
      "SELECT count(*) FROM pg_indexes WHERE schemaname='core' AND indexdef LIKE '%jsonb_path_ops%'",
    );
    assert.equal(Number(indexes.count), 80);
    report(
      'PASS 18 migrations, rollback and reapply, 118 forced RLS tables, 80 payload indexes',
    );
    await owner.query(
      `GRANT USAGE ON SCHEMA core TO ${name}; GRANT INSERT ON core.r26_fx_rates TO ${name}; GRANT INSERT,DELETE ON core.r26_formula_outputs,core.r26_attribution_touches TO ${name}; GRANT SELECT ON ALL TABLES IN SCHEMA core TO ${name};`,
    );
    for (const table of [
      ...owner.entityMetadatas.map((m) => m.tableName),
      'r26_resilience',
      'r26_idempotency',
    ]) {
      assert.match(table, /^[a-z0-9_]+$/);
      const grants =
        table.endsWith('_usage_ledger') || table === 'r26_idempotency'
          ? 'INSERT'
          : 'INSERT,UPDATE,DELETE';
      await owner.query(`GRANT ${grants} ON core."${table}" TO ${name}`);
    }
    await owner.query(`GRANT INSERT ON core.r26_pricebooks TO ${name}`);
    await runtime.initialize();
    const sessions = new R26TenantRlsSessionService(runtime);
    const emitter = new EventEmitter2();
    let eventCount = 0;
    emitter.on('r26.cloudevent', () => {
      eventCount += 1;
    });
    const bus = new R26CloudEventBusService(emitter);
    const tenantId = randomUUID();
    const other = randomUUID();
    const actorId = randomUUID();
    const input = {
      tenantId,
      actorId,
      status: 'ACTIVE' as const,
      payloadJson: { value: 1 },
      idempotencyKey: 'create-1',
    };
    for (let batch = 1; batch <= 16; batch++) {
      const source = await import(
        join(
          base,
          `batch${batch}/repositories/r26-batch${batch}-state.repository.ts`,
        )
      );
      const Store = source[`TypeOrmR26Batch${batch}StateRepository`];
      const repository: R26StateRepository<string, { sequenceNo: number }> =
        new Store(sessions, bus);
      for (let offset = 1; offset <= 5; offset++) {
        const code =
          'R26-F' + String(5 * (batch - 1) + offset).padStart(2, '0');
        if (batch === 1 && offset === 1) {
          for (const payloadJson of [
            { invalid: BigInt(1) },
            [] as unknown as Record<string, unknown>,
          ]) {
            await assert.rejects(
              repository.createIdempotent(code, { ...input, payloadJson }),
              { status: 400 },
            );
          }
        }
        const results = await Promise.all([
          repository.createIdempotent(code, input),
          repository.createIdempotent(code, input),
        ]);
        assert.equal(results.filter((row) => row.replayed).length, 1);
        const { id } = results[0].record;
        assert.equal(results[1].record.id, id);
        assert.equal(await repository.findById(code, other, id), null);
        assert.equal((await repository.listByTenant(code, tenantId)).length, 1);
        await assert.rejects(
          repository.createIdempotent(code, {
            ...input,
            payloadJson: { value: 2 },
          }),
          { status: 409 },
        );
        await assert.rejects(
          repository.deleteCascading(code, other, id, actorId),
          { status: 404 },
        );
        const update = {
          tenantId,
          id,
          actorId,
          expectedVersion: 1,
          payloadJson: { value: 3 },
        };
        const mutations = await Promise.allSettled([
          repository.updateOptimistic(code, update),
          repository.updateOptimistic(code, update),
        ]);
        assert.equal(
          mutations.filter((result) => result.status === 'fulfilled').length,
          1,
        );
        assert.ok(
          mutations.some(
            (result) =>
              result.status === 'rejected' && result.reason.status === 409,
          ),
        );
        assert.equal(
          (await repository.createIdempotent(code, input)).record.version,
          2,
        );
        assert.deepEqual(
          (await repository.listCheckpoints(code, tenantId, id)).map(
            (row) => row.sequenceNo,
          ),
          [1, 2],
        );
        assert.equal(
          (await repository.deleteCascading(code, tenantId, id, actorId))
            .checkpointsRemoved,
          2,
        );
        assert.equal(
          (await repository.listCheckpoints(code, tenantId, id)).length,
          0,
        );
        await assert.rejects(repository.createIdempotent(code, input), {
          status: 409,
        });
        assert.deepEqual(await repository.getUsageSummary(code, tenantId), {
          totalUnits: 2,
          totalEvents: 3,
        });
        assert.deepEqual(await repository.getUsageSummary(code, other), {
          totalUnits: 0,
          totalEvents: 0,
        });
      }
      const feature = 'R26-F' + String(batch * 5).padStart(2, '0');
      await assert.rejects(
        repository.createIdempotent(feature, {
          ...input,
          unitsConsumed: -1,
          idempotencyKey: 'reject',
        }),
        { status: 400 },
      );
      assert.equal(
        (await repository.listByTenant(feature, tenantId)).length,
        0,
      );
      const orphan = await sessions.runInTenantContext(
        tenantId,
        (manager: EntityManager) =>
          manager.query(
            "SELECT * FROM core.r26_idempotency WHERE idempotency_key='reject'",
          ),
      );
      assert.equal(orphan.length, 0);
      assert.equal(
        (
          await runtime.query(
            `SELECT * FROM core.rj_twenty_salesforce_batch${batch}_usage_ledger`,
          )
        ).length,
        0,
      );
      const foreign = await sessions.runInTenantContext(other, (manager) =>
        manager.query(
          `SELECT * FROM core.rj_twenty_salesforce_batch${batch}_usage_ledger`,
        ),
      );
      assert.equal(foreign.length, 0);
    }
    assert.equal(eventCount, 240);
    await assert.rejects(
      sessions.runInTenantContext(other, (manager) =>
        manager.query(
          'INSERT INTO core.r26_resilience(tenant_id,tokens) VALUES ($1,1)',
          [tenantId],
        ),
      ),
      { code: '42501' },
    );
    report(
      'PASS 80 feature stores, RLS reads/writes, concurrent replay and edit, rollback, deletion, ledger and 240 post-commit events',
    );
    await assert.rejects(
      new R26TenantRlsSessionService(owner).runInTenantContext(
        tenantId,
        async () => true,
      ),
      { status: 503 },
    );
    const read = await sessions.executeReadOnlyTenantQuery({
      tenantId,
      sql: 'SELECT id FROM core.rj_twenty_salesforce_core_f01_state_f01 LIMIT 5',
    });
    assert.equal(read.rowCount, 0);
    const first = new R26TenantResilienceGuard(sessions);
    const second = new R26TenantResilienceGuard(sessions);
    for (let failure = 1; failure <= 5; failure++) {
      assert.equal(await first.recordFailure(tenantId), failure === 5);
    }
    assert.equal(await second.isTenantDegraded(tenantId), true);
    assert.equal(await second.isTenantDegraded(other), false);
    await owner.query(
      "UPDATE core.r26_resilience SET opened_at=now()-interval '31 seconds'",
    );
    assert.equal(await first.isTenantDegraded(tenantId), false);
    await first.setTenantDegraded(tenantId, true);
    assert.equal(await second.assertRateLimit(tenantId), true);
    await second.recordSuccess(tenantId);
    assert.equal(await second.isTenantDegraded(tenantId), true);
    await first.setTenantDegraded(tenantId, false);
    assert.equal(await second.assertRateLimit(tenantId), false);
    await owner.query(
      'UPDATE core.r26_resilience SET tokens=120, refilled_at=clock_timestamp() WHERE tenant_id=$1',
      [tenantId],
    );
    const charges = await Promise.allSettled([
      first.assertRateLimit(tenantId, 120),
      second.assertRateLimit(tenantId, 120),
    ]);
    assert.equal(
      charges.filter((result) => result.status === 'fulfilled').length,
      1,
    );
    assert.ok(
      charges.some(
        (result) =>
          result.status === 'rejected' && result.reason.status === 429,
      ),
    );
    report(
      'PASS shared breaker, expiry, manual degradation and concurrent token limit',
    );
    const key = randomBytes(32).toString('hex');
    const keyId = randomUUID();
    const workspaceUser = randomUUID(),
      role = randomUUID();
    await owner.query(
      `INSERT INTO core."apiKey" VALUES($1,$2,'test',now()+interval '1 hour',null)`,
      [keyId, other],
    );
    await owner.query(
      "INSERT INTO core.r26_api_key_grant VALUES ($1,$2,$3,'viewer')",
      [keyId, other, createHash('sha256').update(key).digest('hex')],
    );
    await owner.query(
      'INSERT INTO core."userWorkspace" VALUES($1,$2,$3,null)',
      [workspaceUser, actorId, other],
    );
    await owner.query(
      'INSERT INTO core."role" VALUES($1,$2,false,false,false,false,true)',
      [role, other],
    );
    await owner.query('INSERT INTO core."roleTarget" VALUES($1,$2,$3,false)', [
      workspaceUser,
      other,
      role,
    ]);
    const module = await Test.createTestingModule({
      imports: [
        R26FoundationModule.register({
          providers: [
            { provide: DataSource, useValue: runtime },
            { provide: EventEmitter2, useValue: emitter },
            {
              provide: R26_WORKSPACE_SESSION,
              useValue: async (req: { headers: Record<string, string> }) =>
                req.headers.cookie === 'fixture=member'
                  ? { userId: actorId, workspaceId: other }
                  : null,
            },
          ],
        }),
      ],
    }).compile();
    const app = module.createNestApplication();
    try {
      await app.listen(0, '127.0.0.1');
      const url = (await app.getUrl()) + '/api/v2/r26/runtime';
      const request = (headers: Record<string, string>) =>
        fetch(url, { headers });
      assert.equal((await request({})).status, 401);
      const headers = { 'x-api-key': key };
      const response = await request(headers);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), {
        roles: ['viewer'],
        degraded: false,
      });
      await assert.rejects(
        module
          .get(R26ProdAuthGuard)
          .authenticateRequest({ headers }, { requiredRole: 'operator' }),
        { status: 403 },
      );
      assert.equal(
        (await request({ ...headers, 'x-tenant-id': tenantId })).status,
        403,
      );
      // Each migrated feature has two list paths. Exercise the real client catalog when its controller is installed.
      const registered: Function[] = Reflect.getMetadata(
        MODULE_METADATA.CONTROLLERS,
        R26FoundationModule,
      );
      const routes = new Set(
        registered.flatMap((controller) => {
          const route: string | string[] = Reflect.getMetadata(
            PATH_METADATA,
            controller,
          );
          return [route].flat().map((value) => '/' + value.replace(/^\//, ''));
        }),
      );
      routes.delete('/api/v2/r26/runtime');
      const clientPath = join(
        process.cwd(),
        '../twenty-front/src/modules/r26-prod/api/r26Endpoints.json',
      );
      const R26_ENDPOINTS = JSON.parse(
        readFileSync(clientPath, 'utf8'),
      ) as Record<string, { primary: string; alias: string }>;
      const catalog = Object.values(R26_ENDPOINTS);
      assert.equal(catalog.length, 80);
      const allPaths = catalog.flatMap(({ primary, alias }) => [
        primary,
        alias,
      ]);
      assert.equal(new Set(allPaths).size, 160);
      for (const path of routes) {
        assert.ok(allPaths.includes(path), 'No client for ' + path);
      }
      const requiredInputs: Record<string, string[]> = {
        'R26-F12': [
          'capabilityToken.expiresAtEpochSec',
          'capabilityToken.signatureHex',
          'capabilityToken.subject',
          'capabilityToken.tenantId',
          'capabilityToken.tokenId',
        ],
        'R26-F18': ['plaintextSecret'],
        'R26-F40': ['zedToken'],
        'R26-F61': ['consentReceiptId'],
        'R26-F62': ['consentReceiptId'],
        'R26-F71': ['transientOAuthToken'],
      };
      let validated = 0;
      for (const [code, { primary }] of Object.entries(R26_ENDPOINTS)) {
        const feature = code.slice(-3).toLowerCase();
        const batch = 'batch' + Math.ceil(Number(feature.slice(1)) / 5);
        const templates = JSON.parse(
          readFileSync(
            join(
              process.cwd(),
              '../twenty-front/src/modules/r26-prod/templates',
              batch + '.json',
            ),
            'utf8',
          ),
        );
        const example = templates[code];
        assert.ok(
          example && Object.keys(example).length,
          'Missing form template for ' + code,
        );
        for (const field of requiredInputs[code] ?? []) {
          assert.equal(
            field.split('.').reduce((value, key) => value[key], example),
            field.endsWith('expiresAtEpochSec') ? 0 : '',
            'Unexpected credential in ' + code,
          );
        }
        if (!routes.has(primary)) {
          continue;
        }
        const paths = globSync(batch + '/' + feature + '-*/*.schema.ts', {
          cwd: base,
        });
        assert.equal(paths.length, 1, 'Expected one schema module for ' + code);
        const schemas = await import(join(base, paths[0]));
        const names = Object.keys(schemas).filter(
          (name) =>
            (/create/i.test(name) ||
              name === 'ExecuteReadReplicaQuerySchema') &&
            typeof schemas[name]?.safeParse === 'function',
        );
        assert.equal(
          names.length,
          1,
          'Expected one creation schema for ' + code,
        );
        const parsed = schemas[names[0]].safeParse(example);
        const invalid: string[] = parsed.success
          ? []
          : parsed.error.issues.map((issue: { path: PropertyKey[] }) =>
              issue.path.join('.'),
            );
        assert.deepEqual(
          invalid.sort(),
          requiredInputs[code] ?? [],
          'Form no longer matches ' + code,
        );
        validated++;
      }
      assert.equal(validated * 2, routes.size);
      report(
        'PASS 80 client templates and ' +
          validated +
          ' installed request schemas',
      );
      const first = R26_ENDPOINTS['R26-F01'];
      const baseUrl = await app.getUrl();
      let checked = 0;
      for (const { primary, alias } of catalog) {
        if (!routes.has(primary) && !routes.has(alias)) {
          continue;
        }
        for (const path of [primary, alias]) {
          assert.ok(routes.has(path), 'Unregistered route ' + path);
          // Separate quota assertions above cover exhaustion. Keep this catalog walk independent.
          if (checked % 60 === 0) {
            await owner.query(
              'UPDATE core.r26_resilience SET tokens=120 WHERE tenant_id=$1',
              [other],
            );
          }
          const result = await fetch(baseUrl + path + '?limit=1', { headers });
          await result.arrayBuffer();
          assert.equal(result.status, 200, path);
          checked++;
        }
      }
      assert.equal(checked, routes.size);
      report(
        'PASS 160 unique client paths and ' +
          checked +
          ' authenticated list endpoints on registered features',
      );
      if (routes.has(first.primary)) {
        const call = async (
          path: string,
          method: string,
          status: number,
          body?: unknown,
        ) => {
          const res = await fetch(baseUrl + path, {
            method,
            headers: {
              ...headers,
              'Content-Type': 'application/json',
              'Idempotency-Key': 'r26-territory-smoke',
            },
            body: body ? JSON.stringify(body) : undefined,
          });
          const raw = await res.text();
          assert.equal(res.status, status, method + ' ' + path);
          return raw;
        };
        const input = {
          policyName: 'Access policy',
          objectName: 'Opportunity',
          nodes: [
            {
              id: 'global',
              region: 'GLOBAL',
              allowedFields: ['amount', 'stage'],
              deniedFields: ['margin'],
            },
          ],
          edges: [],
        };
        await call(first.primary, 'POST', 403, input);
        await owner.query(
          "UPDATE core.r26_api_key_grant SET permission='operator' WHERE workspace_id=$1",
          [other],
        );
        await call(first.primary, 'POST', 400, {});
        const created = JSON.parse(
          await call(first.primary, 'POST', 201, input),
        );
        const id = created.record.id;
        const again = JSON.parse(await call(first.alias, 'POST', 200, input));
        assert.equal(again.record.id, id);
        assert.equal(again.replayed, true);
        await call(first.alias, 'POST', 409, {
          ...input,
          policyName: 'Different request',
        });
        const path = first.primary + '/' + id,
          alias = first.alias + '/' + id;
        await call(alias, 'GET', 200);
        assert.match(await call(path + '/stream', 'GET', 200), /event:/);
        await call(path, 'PATCH', 200, {
          expectedVersion: 1,
          policyName: 'Approved',
        });
        await call(alias, 'PATCH', 409, {
          expectedVersion: 1,
          policyName: 'Stale',
        });
        await call(alias, 'DELETE', 200);
        await call(path, 'GET', 404);
        await owner.query(
          "UPDATE core.r26_api_key_grant SET permission='viewer' WHERE workspace_id=$1",
          [other],
        );
        report(
          'PASS F01 authenticated CRUD, 201 creation, 200 alias replay, 409 mismatch and stale version, stream, delete and 404',
        );
      }
      const contracts = [
        'R26-F42',
        'R26-F46',
        'R26-F47',
        'R26-F55',
        'R26-F61',
        'R26-F62',
        'R26-F63',
        'R26-F64',
        'R26-F66',
        'R26-F68',
      ];
      const foreignKey = randomBytes(32).toString('hex');
      const foreignId = randomUUID();
      const foreignTenant = randomUUID();
      await owner.query(
        `INSERT INTO core."apiKey" VALUES($1,$2,'second',now()+interval '1 hour',null)`,
        [foreignId, foreignTenant],
      );
      await owner.query(
        "INSERT INTO core.r26_api_key_grant VALUES ($1,$2,$3,'operator')",
        [
          foreignId,
          foreignTenant,
          createHash('sha256').update(foreignKey).digest('hex'),
        ],
      );
      let browserReceipt = '';
      for (const code of contracts) {
        const pair = R26_ENDPOINTS[code];
        assert.ok(routes.has(pair.primary), code + ' missing controller');
        const body = JSON.parse(
          readFileSync(
            join(
              process.cwd(),
              '../twenty-front/src/modules/r26-prod/templates',
              'batch' + Math.ceil(Number(code.slice(-2)) / 5) + '.json',
            ),
            'utf8',
          ),
        )[code];
        if (code === 'R26-F68') {
          body.relationships = [
            { relationshipId: 'deal-a', recordId: 'rec-acme-1' },
            { relationshipId: 'deal-b', recordId: 'rec-acme-2' },
          ];
        }
        if (code === 'R26-F61') {
          const expires = Math.floor(Date.now() / 1000) + 3600;
          browserReceipt =
            'v1.' +
            expires +
            '.' +
            createHmac('sha256', attributionSecret)
              .update(attributionReceiptMessage(other, body, expires))
              .digest('hex');
          body.consentReceiptId = browserReceipt;
          browserReceipt =
            'v1.' +
            (expires + 1) +
            '.' +
            createHmac('sha256', attributionSecret)
              .update(attributionReceiptMessage(other, body, expires + 1))
              .digest('hex');
        }
        if (code === 'R26-F62') {
          const issued = Math.floor(Date.now() / 1000) - 1;
          const expires = issued + 3600;
          const input = CreateBuyingIntentFeedSchema.parse({
            ...body,
            consentReceiptId: randomUUID(),
          });
          const signature = createHmac('sha256', intentKey)
            .update(consentMessage(other, input, issued, expires))
            .digest('hex');
          intentReceipt = ['v1', issued, expires, signature].join('.');
          body.consentReceiptId = intentReceipt;
        }
        const key = randomUUID();
        const call = async (
          method: string,
          path: string,
          data?: unknown,
          credentials: Record<string, string> = headers,
        ) => {
          const response = await fetch(baseUrl + path, {
            method,
            headers: {
              ...credentials,
              'Content-Type': 'application/json',
              'Idempotency-Key': key,
            },
            body: data === undefined ? undefined : JSON.stringify(data),
            signal: AbortSignal.timeout(8000),
          });
          return { status: response.status, raw: await response.text() };
        };
        await owner.query(
          'UPDATE core.r26_resilience SET tokens=120 WHERE tenant_id=$1',
          [other],
        );
        assert.equal(
          (await call('POST', pair.primary, body, {})).status,
          401,
          code,
        );
        assert.equal(
          (await call('POST', pair.primary, body)).status,
          403,
          code,
        );
        await owner.query(
          "UPDATE core.r26_api_key_grant SET permission='operator' WHERE workspace_id=$1",
          [other],
        );
        assert.equal((await call('POST', pair.alias, {})).status, 400, code);
        if (code === 'R26-F55') {
          const book = {
            pricebookVersion: body.pricebookVersion,
            currency: body.currency,
            products: body.lineItems,
          };
          assert.equal(
            (await call('POST', pair.alias + '/catalog', book)).status,
            403,
          );
          await owner.query(
            'UPDATE core."role" SET "canCreateAllObjectRecords"=true, "canUpdateAllObjectRecords"=true, "canDestroyAllObjectRecords"=true, "canUpdateAllSettings"=true WHERE id=$1',
            [role],
          );
          assert.equal(
            (
              await call('POST', pair.alias + '/catalog', book, {
                cookie: 'fixture=member',
                'x-r26-request': '1',
              })
            ).status,
            201,
          );
          await owner.query(
            'UPDATE core."role" SET "canCreateAllObjectRecords"=false, "canUpdateAllObjectRecords"=false, "canDestroyAllObjectRecords"=false, "canUpdateAllSettings"=false WHERE id=$1',
            [role],
          );
          const lookup =
            pair.primary +
            '/catalog?pricebookVersion=' +
            book.pricebookVersion +
            '&currency=' +
            book.currency;
          assert.equal((await call('GET', lookup)).status, 200);
          assert.equal(
            (await call('GET', lookup, undefined, { 'x-api-key': foreignKey }))
              .status,
            404,
          );
          const cheap = {
            ...body.lineItems[0],
            tiers: [{ upToUnits: null, unitPriceCents: 1 }],
          };
          assert.equal(
            (await call('POST', pair.alias, { ...body, lineItems: [cheap] }))
              .status,
            409,
          );
        }
        if (code === 'R26-F61') {
          assert.equal(
            (
              await call('POST', pair.primary, {
                ...body,
                consentReceiptId: randomUUID(),
              })
            ).status,
            403,
          );
        }
        if (code === 'R26-F62') {
          assert.equal(
            (
              await call('POST', pair.alias, {
                ...body,
                accountId: 'wrong-account',
              })
            ).status,
            403,
          );
          assert.equal(
            (
              await call('POST', pair.alias + '/stream/import', {
                entryId: '-',
                key: foreignTenant,
              })
            ).status,
            400,
          );
          const signals = body.signals.map(
            (signal: Record<string, unknown>) => ({
              ...signal,
              source: 'g2',
              occurredAt: new Date(Date.now() - 60000).toISOString(),
            }),
          );
          assert.equal(
            (
              await call(
                'POST',
                pair.primary + '/webhook',
                {
                  provider: 'g2',
                  eventId: randomUUID(),
                  sentAt: Math.floor(Date.now() / 1000),
                  feed: { ...body, signals },
                },
                { ...headers, 'x-r26-signature': '0'.repeat(64) },
              )
            ).status,
            403,
          );
        }
        const race = await Promise.all([
          call('POST', pair.primary, body),
          call('POST', pair.alias, body),
        ]);
        assert.deepEqual(
          race.map((result) => result.status).sort(),
          [200, 201],
          code,
        );
        const resource = (raw: string) => {
          const result = JSON.parse(raw);
          return result.record ?? result;
        };
        const id = resource(race[0].raw).id;
        assert.ok(id);
        assert.equal(resource(race[1].raw).id, id);
        if (code === 'R26-F61') {
          const backfill =
            new ProjectR26AttributionTouchesSlowInstanceCommand();
          await owner.query(
            'DELETE FROM core.r26_attribution_touches WHERE ledger_id=$1',
            [id],
          );
          await backfill.runDataMigration(owner);
          await backfill.runDataMigration(owner);
          const tally = async (workspace: string) =>
            sessions.runInTenantContext(workspace, (manager) =>
              manager.query(
                'SELECT count(*)::int AS count,sum(revenue_cents)::bigint AS total FROM core.r26_attribution_touches WHERE ledger_id=$1',
                [id],
              ),
            );
          assert.deepEqual(await tally(other), [
            {
              count: body.touchpoints.length,
              total: String(body.revenueCents),
            },
          ]);
          assert.deepEqual(await tally(foreignTenant), [
            { count: 0, total: null },
          ]);
          await assert.rejects(
            owner.query(
              "UPDATE core.rj_twenty_salesforce_multi_touch_attribution_f61 SET payload_json=jsonb_set(payload_json,'{revenueCents}','0') WHERE id=$1",
              [id],
            ),
            { code: '23514' },
          );
          assert.deepEqual(await tally(other), [
            {
              count: body.touchpoints.length,
              total: String(body.revenueCents),
            },
          ]);
        }
        if (code === 'R26-F42') {
          const step = new MaterializeR26FormulasSlowInstanceCommand();
          await owner.query(
            'DELETE FROM core.r26_formula_outputs WHERE formula_id=$1',
            [id],
          );
          await step.runDataMigration(owner);
          await step.runDataMigration(owner);
          const output = async (tenant: string) =>
            sessions.runInTenantContext(tenant, (manager) =>
              manager.query(
                'SELECT computed,revision FROM core.r26_formula_outputs WHERE formula_id=$1',
                [id],
              ),
            );
          assert.deepEqual(await output(foreignTenant), []);
          const [{ payload_json: payload }] = await owner.query(
            'SELECT payload_json FROM core.rj_twenty_salesforce_formula_dag_fields_f42 WHERE id=$1',
            [id],
          );
          assert.deepEqual(await output(other), [
            { computed: payload.values, revision: 1 },
          ]);
          await assert.rejects(
            owner.query(
              "UPDATE core.rj_twenty_salesforce_formula_dag_fields_f42 SET payload_json=jsonb_set(payload_json,'{values}','{}') WHERE id=$1",
              [id],
            ),
            { code: '23514' },
          );
          assert.deepEqual(await output(other), [
            { computed: payload.values, revision: 1 },
          ]);
        }
        const path = pair.primary + '/' + id;
        if (code === 'R26-F66') {
          const raceClaim = async (domain: string) => {
            const response = await fetch(baseUrl + pair.alias, {
              method: 'POST',
              headers: {
                ...headers,
                'Idempotency-Key': randomUUID(),
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ ...body, prospectDomain: domain }),
            });
            return { status: response.status, raw: await response.text() };
          };
          const claims = await Promise.all([
            raceClaim('concurrent.example'),
            raceClaim('https://www.concurrent.example/'),
          ]);
          assert.deepEqual(claims.map((row) => row.status).sort(), [201, 409]);
          const winner = claims.find((row) => row.status === 201);
          assert.ok(winner);
          assert.equal(
            (await call('DELETE', pair.primary + '/' + resource(winner.raw).id))
              .status,
            200,
          );
          const competitor = await fetch(baseUrl + pair.alias, {
            method: 'POST',
            headers: {
              ...headers,
              'Idempotency-Key': randomUUID(),
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              ...body,
              partnerId: 'different',
              prospectDomain: 'GLOBEX.example.com.',
            }),
          });
          assert.equal(competitor.status, 409, 'Overlapping normalized domain');
          await competitor.arrayBuffer();
          await assert.rejects(
            sessions.runInTenantContext(other, async (manager) => {
              await manager.query(
                `INSERT INTO core.rj_twenty_salesforce_partner_prm_deal_reg_f66(id,tenant_id,idempotency_key,status,payload_json,audit_checksum,created_by,version)
   SELECT $1,tenant_id,$2,status,payload_json,audit_checksum,created_by,version FROM core.rj_twenty_salesforce_partner_prm_deal_reg_f66 WHERE id=$3`,
                [randomUUID(), randomUUID(), id],
              );
            }),
            { code: '23P01' },
          );
          report(
            'PASS duplicate domain rejected through alias and PG16 exclusion constraint',
          );
        }
        if (code === 'R26-F64') {
          const read = await call('GET', path);
          assert.equal(read.status, 200);
          assert.ok(!read.raw.includes('"annualRecurringRevenueUsd":200000'));
          await assert.rejects(
            sessions.runInTenantContext(other, async (manager) => {
              await manager.query(
                "UPDATE core.rj_twenty_salesforce_account_hierarchy_whitespace_f64 SET payload_json=jsonb_set(payload_json,'{rawInput,accounts,0,parentAccountId}',to_jsonb($2::text)) WHERE id=$1",
                [id, 'acc-l2'],
              );
            }),
            { code: '23514' },
          );
          report(
            'PASS PG16 direct hierarchy cycle rejected and masked input removed',
          );
        }
        const alias = pair.alias + '/' + id;
        const foreign = { 'x-api-key': foreignKey };
        if (code === 'R26-F47') {
          const daily = {
            fxRateSource: 'FED',
            fxRateDate: '2026-12-17',
            pairs: [{ sourceCurrency: 'USD', baseCurrency: 'USD' }],
          };
          const sync = await call('POST', pair.alias + '/rates/sync', daily);
          assert.equal(sync.status, 200);
          assert.equal(JSON.parse(sync.raw)[0].lockedFxRate, 1);
          assert.equal(
            (
              await call('POST', pair.primary + '/rates/sync', {
                ...daily,
                fxRateDate: '2026-02-30',
              })
            ).status,
            400,
          );
          assert.equal(
            (
              await call('POST', pair.primary + '/rates/sync', {
                ...daily,
                pairs: [{ ...daily.pairs[0], rate: 8 }],
              })
            ).status,
            400,
          );
          const query = {
            query:
              'query Read($id:ID!) { fxCredit(id:$id) { id version dealId normalizedBaseCents allocations { repId allocatedBaseCents } } }',
            variables: { id },
          };
          const read = await call('POST', pair.primary + '/graphql', query);
          assert.equal(read.status, 200);
          const record = JSON.parse(read.raw).data.fxCredit;
          assert.equal(record.id, id);
          assert.equal(record.dealId, body.dealId);
          assert.equal(
            record.normalizedBaseCents,
            record.allocations.reduce(
              (total: number, row: { allocatedBaseCents: number }) =>
                total + row.allocatedBaseCents,
              0,
            ),
          );
          const denied = await call(
            'POST',
            pair.alias + '/graphql',
            query,
            foreign,
          );
          assert.deepEqual(JSON.parse(denied.raw), {
            data: { fxCredit: null },
          });
          assert.equal(
            (await call('POST', pair.alias + '/graphql', query, {})).status,
            401,
          );
          const secret = await call('POST', pair.alias + '/graphql', {
            ...query,
            query: '{ fxCredit(id:"x") { attestationSignature } }',
          });
          assert.ok(JSON.parse(secret.raw).errors.length);
          const mutation = await call('POST', pair.primary + '/graphql', {
            query: 'mutation { delete }',
          });
          assert.equal(mutation.status, 400);
          report('PASS fxCredit scoped GraphQL and foreign record denial');
        }
        if (code === 'R26-F55') {
          const query = {
            query:
              'query Read($id:ID!) { cpqQuote(id:$id) { id version opportunityId manifest { netTcvCents quoteDigestSha256 } } }',
            variables: { id },
          };
          const read = await call('POST', pair.primary + '/graphql', query);
          assert.equal(read.status, 200);
          const record = JSON.parse(read.raw).data.cpqQuote;
          assert.equal(record.id, id);
          assert.equal(record.opportunityId, body.opportunityId);
          assert.equal(
            record.manifest.quoteDigestSha256,
            resource(race[0].raw).payloadJson.manifest.quoteDigestSha256,
          );
          assert.equal((await call('GET', path + '/pdf')).status, 409);
          assert.equal(
            (await call('GET', path + '/pdf', undefined, foreign)).status,
            404,
          );
          const denied = await call(
            'POST',
            pair.alias + '/graphql',
            query,
            foreign,
          );
          assert.deepEqual(JSON.parse(denied.raw), {
            data: { cpqQuote: null },
          });
          assert.equal(
            (await call('POST', pair.alias + '/graphql', query, {})).status,
            401,
          );
          const secret = await call('POST', pair.alias + '/graphql', {
            ...query,
            query: '{ cpqQuote(id:"x") { attestationSignature } }',
          });
          assert.ok(JSON.parse(secret.raw).errors.length);
          const mutation = await call('POST', pair.primary + '/graphql', {
            query: 'mutation { delete }',
          });
          assert.equal(mutation.status, 400);
          report('PASS cpqQuote scoped GraphQL and foreign record denial');
        }
        assert.equal(
          (await call('GET', alias, undefined, foreign)).status,
          404,
          code,
        );
        assert.equal(
          (await call('GET', path + '/stream', undefined, foreign)).status,
          404,
          code,
        );
        assert.equal(
          (await call('DELETE', alias, undefined, foreign)).status,
          404,
          code,
        );
        assert.equal((await call('GET', alias)).status, 200, code);
        assert.match((await call('GET', path + '/stream')).raw, /event:/);
        const edit = { ...body, expectedVersion: 1 };
        const save = await (async () => {
          if (code !== 'R26-F64') {
            return call('PATCH', alias, edit);
          }
          const move = (parentAccountId: string | null) =>
            call('PATCH', alias, {
              expectedVersion: 1,
              accounts: body.accounts.map((account: { accountId: string }) =>
                account.accountId === 'acc-l5'
                  ? { ...account, parentAccountId }
                  : account,
              ),
            });
          const results = await Promise.all([move(null), move('acc-root')]);
          assert.deepEqual(
            results.map((item) => item.status).sort(),
            [200, 409],
          );
          const winner = results.find((item) => item.status === 200);
          assert.ok(winner);
          assert.equal(resource(winner.raw).payloadJson.maxDepthObserved, 4);
          report('PASS concurrent reparent over two HTTP requests');
          return winner;
        })();
        assert.equal(save.status, 200, code + ' edit');
        assert.equal(resource(save.raw).version, 2);
        assert.equal((await call('PATCH', path, edit)).status, 409, code);
        if (code === 'R26-F68') {
          const ambiguous = await fetch(baseUrl + pair.alias, {
            method: 'POST',
            headers: {
              ...headers,
              'Content-Type': 'application/json',
              'Idempotency-Key': randomUUID(),
            },
            body: JSON.stringify({
              entityType: 'CONTACT',
              candidates: [
                'lee@east.example',
                undefined,
                'lee@west.example',
              ].map((email, i) => ({
                email,
                recordId: String(i),
                name: 'Lee Smith',
                updatedAtIso: '2026-01-01T00:00:00Z',
              })),
            }),
          });
          assert.equal(ambiguous.status, 201);
          const review = resource(await ambiguous.text());
          assert.equal(review.payloadJson.activeRecords.length, 3);
          assert.equal(review.payloadJson.dedupe.reviewPairCount, 3);
          assert.equal(
            (
              await call('POST', pair.primary + '/' + review.id + '/unmerge', {
                expectedVersion: 1,
              })
            ).status,
            409,
          );
          assert.equal(
            (await call('DELETE', pair.alias + '/' + review.id)).status,
            200,
          );
          const search = pair.primary + '/candidates?name=Acme';
          const matches = await call('GET', search);
          assert.equal(matches.status, 200, matches.raw);
          assert.deepEqual(
            JSON.parse(matches.raw)
              .items.map((m: { recordId: string }) => m.recordId)
              .sort(),
            ['rec-acme-1', 'rec-acme-2'],
          );
          assert.deepEqual(
            JSON.parse((await call('GET', search, undefined, foreign)).raw)
              .items,
            [],
          );
          assert.equal(
            (await call('GET', pair.alias + '/candidates?name=%20')).status,
            400,
          );
          await owner.transaction(async (manager) => {
            await manager.query(
              `INSERT INTO core.rj_twenty_salesforce_fuzzy_dedupe_merge_f68
            (id, tenant_id, idempotency_key, status, payload_json, audit_checksum, created_by, version)
            SELECT gen_random_uuid(),$1,'plan-'||i,'ACTIVE',
              jsonb_build_object('candidates',jsonb_build_array(jsonb_build_object('recordId',i,'name','Customer '||i))),
              'plan','query-plan',1 FROM generate_series(1,3000) AS i`,
              [other],
            );
            await manager.query(
              'ANALYZE core.rj_twenty_salesforce_fuzzy_dedupe_merge_f68',
            );
            await manager.query(`SET LOCAL ROLE ${name}`);
            await manager.query("SELECT set_config('app.tenant_id',$1,true)", [
              other,
            ]);
            await manager.query(
              'SET LOCAL pg_trgm.word_similarity_threshold = 0.45',
            );
            const plan = await manager.query(
              'EXPLAIN (ANALYZE, FORMAT JSON) ' + CANDIDATE_LOOKUP_SQL,
              [other, 'Acme'],
            );
            assert.match(JSON.stringify(plan), /IDX_R26_F68_NAME_LOOKUP/);
            assert.equal(plan[0]['QUERY PLAN'][0].Plan['Actual Rows'], 2);
            report(
              'PASS restricted PG16 candidate query used index across 3000 background rows, ms',
              plan[0]['QUERY PLAN'][0]['Execution Time'],
            );
            await manager.query('RESET ROLE');
            await manager.query(
              "DELETE FROM core.rj_twenty_salesforce_fuzzy_dedupe_merge_f68 WHERE tenant_id=$1 AND created_by='query-plan'",
              [other],
            );
          });
          const edited = resource(save.raw).payloadJson;
          assert.equal(edited.activeRecords.length, 2);
          assert.equal(
            edited.activeRelationships[0].recordId,
            edited.activeRelationships[1].recordId,
          );
          assert.equal(
            (
              await call('PATCH', path, {
                expectedVersion: 2,
                revertMerge: true,
                unmergeTokenSha256: '0'.repeat(64),
              })
            ).status,
            400,
          );
          const restore = await Promise.all([
            call('POST', alias + '/unmerge', { expectedVersion: 2 }),
            call('PATCH', path, { expectedVersion: 2, revertMerge: true }),
          ]);
          assert.deepEqual(restore.map((row) => row.status).sort(), [200, 409]);
          const restored = resource((await call('GET', path)).raw);
          assert.equal(restored.version, 3);
          assert.deepEqual(
            restored.payloadJson.activeRelationships,
            body.relationships,
          );
          assert.deepEqual(restored.payloadJson.activeRecords, body.candidates);
          assert.equal(
            (await call('POST', path + '/unmerge', { expectedVersion: 3 }))
              .status,
            409,
          );
          report(
            'PASS PG16 trigram lookup, tenant lookup and concurrent undo with restored relationships',
          );
        }
        if (code === 'R26-F61') {
          const [revision] = await owner.query(
            'SELECT DISTINCT revision FROM core.r26_attribution_touches WHERE ledger_id=$1',
            [id],
          );
          assert.equal(revision.revision, 2);
          assert.equal(
            (await call('POST', path + '/revoke', { expectedVersion: 2 }))
              .status,
            200,
          );
          assert.deepEqual(
            await owner.query(
              'SELECT touch_id FROM core.r26_attribution_touches WHERE ledger_id=$1',
              [id],
            ),
            [],
          );
          report(
            'PASS attributed touch conservation, foreign workspace denial, rollback and consent erasure',
          );
        }
        assert.equal((await call('DELETE', alias)).status, 200, code);
        assert.equal((await call('GET', path)).status, 404, code);
        assert.equal(
          (await call('POST', pair.primary, body)).status,
          409,
          code,
        );
        await owner.query(
          "UPDATE core.r26_api_key_grant SET permission='viewer' WHERE workspace_id=$1",
          [other],
        );
        report(
          'PASS',
          code,
          'dual-route CRUD, concurrent replay, SSE, isolation, stale edit and tombstone',
        );
      }
      await owner.query('UPDATE core."apiKey" SET "revokedAt"=now()');
      assert.equal((await request(headers)).status, 401);
      assert.equal((await request({ cookie: 'fixture=member' })).status, 200);
      // Higher R26 roles inherit every member write capability.
      for (const [create, update, remove, settings, expected] of [
        [false, false, true, true, 'viewer'],
        [true, false, true, false, 'viewer'],
        [false, true, true, true, 'viewer'],
        [true, true, false, true, 'member'],
        [true, true, true, false, 'operator'],
        [true, true, true, true, 'admin'],
      ] as const) {
        await owner.query(
          'UPDATE core."role" SET "canCreateAllObjectRecords"=$2, "canUpdateAllObjectRecords"=$3, "canDestroyAllObjectRecords"=$4, "canUpdateAllSettings"=$5 WHERE id=$1',
          [role, create, update, remove, settings],
        );
        const session = { cookie: 'fixture=member', 'x-r26-request': '1' };
        const access = await request(session);
        assert.equal(access.status, 200);
        assert.deepEqual((await access.json()).roles, [expected]);
        if (expected === 'viewer') {
          const denied = await fetch(baseUrl + R26_ENDPOINTS['R26-F42'].alias, {
            method: 'POST',
            headers: session,
          });
          assert.equal(denied.status, 403);
        }
      }
      report('PASS role inheritance and incomplete write grants denied');
      if (process.env.R26_LIVE_BROWSER === '1') {
        await owner.query(
          "INSERT INTO core.r26_fx_rates(tenant_id,provider,source_ccy,base_ccy,rate_date,rate) VALUES ($1,'ECB','GBP','USD','2026-12-18',1.29)",
          [other],
        );
        await owner.query(
          'UPDATE core.r26_resilience SET tokens=120 WHERE tenant_id=$1',
          [other],
        );
        await new Promise<void>((resolve, reject) => {
          const browser = spawn(
            process.execPath,
            [
              '../twenty-e2e-testing/scripts/verify-r26-live.mjs',
              baseUrl,
              ...contracts,
            ],
            {
              stdio: 'inherit',
              env: {
                ...process.env,
                R26_BROWSER_RECEIPT: browserReceipt,
                R26_FIXTURE_INTENT_RECEIPT: intentReceipt,
              },
            },
          );
          browser.on('error', reject);
          browser.on('exit', (status) =>
            status === 0
              ? resolve()
              : reject(new Error('Live browser check failed')),
          );
        });
      }
      await owner.query('UPDATE core."userWorkspace" SET "deletedAt"=now()');
      assert.equal((await request({ cookie: 'fixture=member' })).status, 401);
      report(
        'PASS Nest HTTP and PG16 key grant, membership, no-store, revoked key, deleted member, 401/403',
      );
    } finally {
      await app.close();
    }
    if (process.argv[2] === '--jest') {
      const env = { ...process.env, R26_FIXTURE_DATABASE_URL: dbUrl.href };
      Reflect.deleteProperty(env, 'R26_TEST_DATABASE_URL');
      const resolve = createRequire(
        join(process.cwd(), 'package.json'),
      ).resolve;
      execFileSync(
        process.execPath,
        [
          resolve('jest/bin/jest'),
          '--runInBand',
          '--no-cache',
          ...process.argv.slice(3),
          '--testRegex',
          '.*\\.(pg-spec|spec)\\.ts$',
        ],
        { stdio: 'inherit', env },
      );
    }
  } finally {
    if (runtime.isInitialized) {
      await runtime.destroy();
    }
    if (owner.isInitialized) {
      await owner.destroy();
    }
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS ${name}`);
    await admin.destroy();
  }
};
run().catch((error: unknown) => {
  process.stderr.write(format(error) + '\n');
  process.exitCode = 1;
});
