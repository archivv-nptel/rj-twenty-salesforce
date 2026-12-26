import * as b1 from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import * as b2 from 'src/engine/core-modules/r26-prod/batch2/entities/r26-batch2.entities';
import * as b3 from 'src/engine/core-modules/r26-prod/batch3/entities/r26-batch3.entities';
import * as b4 from 'src/engine/core-modules/r26-prod/batch4/entities/r26-batch4.entities';
import * as b5 from 'src/engine/core-modules/r26-prod/batch5/entities/r26-batch5.entities';
import * as b6 from 'src/engine/core-modules/r26-prod/batch6/entities/r26-batch6.entities';
import * as b7 from 'src/engine/core-modules/r26-prod/batch7/entities/r26-batch7.entities';
import * as b8 from 'src/engine/core-modules/r26-prod/batch8/entities/r26-batch8.entities';
import * as b9 from 'src/engine/core-modules/r26-prod/batch9/entities/r26-batch9.entities';
import * as b10 from 'src/engine/core-modules/r26-prod/batch10/entities/r26-batch10.entities';
import * as b11 from 'src/engine/core-modules/r26-prod/batch11/entities/r26-batch11.entities';
import * as b12 from 'src/engine/core-modules/r26-prod/batch12/entities/r26-batch12.entities';
import * as b13 from 'src/engine/core-modules/r26-prod/batch13/entities/r26-batch13.entities';
import * as b14 from 'src/engine/core-modules/r26-prod/batch14/entities/r26-batch14.entities';
import * as b15 from 'src/engine/core-modules/r26-prod/batch15/entities/r26-batch15.entities';
import * as b16 from 'src/engine/core-modules/r26-prod/batch16/entities/r26-batch16.entities';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource, type QueryRunner } from 'typeorm';
import { R26TenantResilienceGuard } from 'src/engine/core-modules/r26-prod/security/r26-resilience.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';

let database: DataSource;
let runner: QueryRunner;
let sessions: R26TenantRlsSessionService;

export function requireFixtureDatabase(url: string | undefined): string {
  const target = url ? URL.parse(url) : null;
  if (
    !target ||
    !['postgres:', 'postgresql:'].includes(target.protocol) ||
    !['localhost', '127.0.0.1'].includes(target.hostname) ||
    !/^\/r26_test_[a-f0-9]{16}$/.test(target.pathname) ||
    target.username !== target.pathname.slice(1) ||
    !target.password ||
    target.search ||
    target.hash
  ) {
    throw new Error(
      'Run feature tests through verify-r26-postgres.ts with --jest',
    );
  }
  return target.href;
}

export function registerFeatureFixture() {
  // pg needs real socket deadlines even when the host test config uses fake timers.
  jest.useRealTimers();
  beforeAll(async () => {
    const url = requireFixtureDatabase(process.env.R26_FIXTURE_DATABASE_URL);
    database = await new DataSource({
      url,
      type: 'postgres',
      schema: 'core',
      entities: [
        ...b1.R26_BATCH1_ENTITIES,
        ...b2.R26_BATCH2_ENTITIES,
        ...b3.R26_BATCH3_ENTITIES,
        ...b4.R26_BATCH4_ENTITIES,
        ...b5.R26_BATCH5_ENTITIES,
        ...Object.values(b6).filter((v) => typeof v === 'function'),
        ...Object.values(b7).filter((v) => typeof v === 'function'),
        ...Object.values(b8).filter((v) => typeof v === 'function'),
        ...Object.values(b9).filter((v) => typeof v === 'function'),
        ...Object.values(b10).filter((v) => typeof v === 'function'),
        ...Object.values(b11).filter((v) => typeof v === 'function'),
        ...b12.R26_BATCH12_ENTITIES,
        ...b13.R26_BATCH13_ENTITIES,
        ...b14.R26_BATCH14_ENTITIES,
        ...b15.R26_BATCH15_ENTITIES,
        ...b16.R26_BATCH16_ENTITIES,
      ],
      installExtensions: false,
    }).initialize();
  });
  // Nested repository transactions use real savepoints on this test connection.
  beforeEach(async () => {
    runner = database.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    sessions = new R26TenantRlsSessionService({
      transaction: runner.manager.transaction.bind(runner.manager),
      createQueryRunner: database.createQueryRunner.bind(database),
    });
  });
  afterEach(async () => {
    if (runner?.isTransactionActive) {
      await runner.rollbackTransaction();
    }
    if (runner && !runner.isReleased) {
      await runner.release();
    }
  });
  afterAll(async () => {
    if (database?.isInitialized) {
      await database.destroy();
    }
  });
}

export function featureStoreArgs() {
  return [sessions, new R26CloudEventBusService(new EventEmitter2())] as const;
}
export function featureGuard(burst = 120) {
  if (burst === 120) {
    return new R26TenantResilienceGuard(sessions);
  }
  return new (class extends R26TenantResilienceGuard {
    override async assertRateLimit(tenantId: string, cost = 1) {
      await sessions.runInTenantContext(tenantId, async (manager) => {
        await manager.query(
          "INSERT INTO core.r26_resilience(tenant_id,tokens,refilled_at) VALUES ($1,$2,clock_timestamp()+interval '1 hour') ON CONFLICT DO NOTHING",
          [tenantId, burst],
        );
      });
      return super.assertRateLimit(tenantId, cost);
    }
  })(sessions);
}
export async function freezeRefill(tenantId: string) {
  await sessions.runInTenantContext(tenantId, async (manager) => {
    await manager.query(
      "INSERT INTO core.r26_resilience(tenant_id,tokens,refilled_at) VALUES ($1,120,clock_timestamp()+interval '1 hour') ON CONFLICT (tenant_id) DO UPDATE SET refilled_at=excluded.refilled_at",
      [tenantId],
    );
  });
}
export function featureRepository(
  feature: number,
  kind: 'state' | 'usage_ledger' | 'checkpoints',
) {
  const suffix =
    kind === 'state'
      ? '_f' + String(feature).padStart(2, '0')
      : '_batch' + Math.ceil(feature / 5) + '_' + kind;
  const metadata = database.entityMetadatas.find((m) =>
    m.tableName.endsWith(suffix),
  );
  if (!metadata) {
    throw new Error('Unknown R26 fixture table ' + suffix);
  }
  return runner.manager.getRepository(metadata.target);
}
