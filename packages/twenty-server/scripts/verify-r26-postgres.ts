import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { DataSource, type EntityManager } from 'typeorm';

import { InstallR26FoundationFastInstanceCommand } from 'src/database/commands/upgrade-version-command/2-72/2-72-instance-command-fast-1797949407596-install-r26-foundation';
import { getRegisteredInstanceCommandMetadata } from 'src/engine/core-modules/upgrade/decorators/registered-instance-command.decorator';
import { R26FoundationModule } from 'src/engine/core-modules/r26-prod/r26-foundation.module';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26TenantResilienceGuard } from 'src/engine/core-modules/r26-prod/security/r26-resilience.service';
import {
  R26ProdAuthGuard,
  R26_WORKSPACE_SESSION,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { type R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';

const run = async () => {
  const url = process.env.R26_TEST_DATABASE_URL;
  if (!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname))
    throw new Error('Use a disposable local PostgreSQL 16 test server');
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
    CREATE TABLE core."apiKey"(id uuid PRIMARY KEY, "workspaceId" uuid, name text, "expiresAt" timestamptz, "revokedAt" timestamptz);
    CREATE TABLE core."userWorkspace"(id uuid PRIMARY KEY, "userId" uuid, "workspaceId" uuid, "deletedAt" timestamptz);
    CREATE TABLE core."roleTarget"("userWorkspaceId" uuid, "workspaceId" uuid, "roleId" uuid, "isSystemSideEffect" boolean);
    CREATE TABLE core."role"(id uuid PRIMARY KEY, "workspaceId" uuid, "canUpdateAllSettings" boolean,"canDestroyAllObjectRecords" boolean,"canCreateAllObjectRecords" boolean,"canUpdateAllObjectRecords" boolean,"canReadAllObjectRecords" boolean);
  `);
    const upgrade = new InstallR26FoundationFastInstanceCommand();
    assert.deepEqual(
      getRegisteredInstanceCommandMetadata(
        InstallR26FoundationFastInstanceCommand,
      ),
      {
        version: '2.72.0',
        type: 'fast',
        timestamp: 1797949407596,
      },
    );
    const command = async (action: 'up' | 'down') => {
      await owner.transaction(async (manager) => {
        assert.ok(manager.queryRunner);
        await upgrade[action](manager.queryRunner);
      });
    };
    const tableCount = async () => {
      const [row] = await owner.query(
        "SELECT count(*) FROM pg_tables WHERE schemaname='core' AND (tablename LIKE 'rj_twenty_salesforce_%' OR tablename LIKE 'r26_%')",
      );
      return Number(row.count);
    };
    // Exercise the host upgrade entry point and a failed upgrade in addition to the individual migrations.
    await owner.query('ALTER TABLE core."apiKey" RENAME TO "offlineKey"');
    await assert.rejects(command('up'), { code: '42P01' });
    assert.equal(await tableCount(), 0);
    await owner.query('ALTER TABLE core."offlineKey" RENAME TO "apiKey"');
    await command('up');
    assert.equal(await tableCount(), 115);
    await command('down');
    assert.equal(await tableCount(), 0);
    console.log(
      'PASS registered 2.72 instance upgrade, atomic failure rollback and reverse order',
    );
    assert.equal(owner.migrations.length, 18);
    assert.equal((await owner.runMigrations()).length, 18);
    for (let pending = owner.migrations.length; pending > 0; pending--)
      await owner.undoLastMigration({ transaction: 'all' });
    assert.equal((await owner.runMigrations()).length, 18);
    assert.equal((await owner.runMigrations()).length, 0);
    assert.equal(owner.entityMetadatas.length, 112);
    const [rls] = await owner.query(
      "SELECT count(*) FROM pg_class WHERE relnamespace='core'::regnamespace AND relkind='r' AND relrowsecurity AND relforcerowsecurity",
    );
    assert.equal(Number(rls.count), 114);
    const [indexes] = await owner.query(
      "SELECT count(*) FROM pg_indexes WHERE schemaname='core' AND indexdef LIKE '%jsonb_path_ops%'",
    );
    assert.equal(Number(indexes.count), 80);
    console.log(
      'PASS 18 migrations, rollback and reapply, 114 forced RLS tables, 80 payload indexes',
    );
    await owner.query(
      `GRANT USAGE ON SCHEMA core TO ${name}; GRANT SELECT ON ALL TABLES IN SCHEMA core TO ${name};`,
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
    console.log(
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
    for (let failure = 1; failure <= 5; failure++)
      assert.equal(await first.recordFailure(tenantId), failure === 5);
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
    console.log(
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
      await owner.query('UPDATE core."apiKey" SET "revokedAt"=now()');
      assert.equal((await request(headers)).status, 401);
      assert.equal((await request({ cookie: 'fixture=member' })).status, 200);
      await owner.query('UPDATE core."userWorkspace" SET "deletedAt"=now()');
      assert.equal((await request({ cookie: 'fixture=member' })).status, 401);
      console.log(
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
        ],
        { stdio: 'inherit', env },
      );
    }
  } finally {
    if (runtime.isInitialized) await runtime.destroy();
    if (owner.isInitialized) await owner.destroy();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS ${name}`);
    await admin.destroy();
  }
};
run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
