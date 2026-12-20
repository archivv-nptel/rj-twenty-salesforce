import { type EventEmitter2 } from '@nestjs/event-emitter';
import { type DataSource, type QueryRunner } from 'typeorm';

import { buildCloudEvent } from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import { HardenR26Batches1To15RlsTrgmGin1765800075500 } from 'src/engine/core-modules/r26-prod/batch15/migrations/1765800075500-harden-r26-batches1-15-rls-trgm-gin.migration';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { type TwentyConfigService } from 'src/engine/core-modules/twenty-config/twenty-config.service';

describe('R26 Production Hardening Foundation (TwentyConfigService, EventEmitter2, RLS Session, 105-Table RLS/GIN/pg_trgm Migration)', () => {
  describe('R26ProdEnvService with TwentyConfigService', () => {
    it('resolves signing secret from TwentyConfigService when injected', () => {
      const mockConfig = {
        get: jest.fn((key: string) =>
          key === 'APP_SECRET'
            ? 'twenty-config-super-secret-value-at-least-32-chars'
            : undefined,
        ),
      } as unknown as TwentyConfigService;

      const envService = new R26ProdEnvService(mockConfig);
      expect(envService.getValidatedConfig().signingSecret).toBe(
        'twenty-config-super-secret-value-at-least-32-chars',
      );
      expect(mockConfig.get).toHaveBeenCalledWith('APP_SECRET');
    });

    it('falls back to validated process.env when TwentyConfigService is not injected', () => {
      const originalSigning = process.env.R26_SIGNING_SECRET;
      const originalEnc = process.env.R26_ENCRYPTION_KEY;
      process.env.R26_SIGNING_SECRET =
        'env-fallback-super-secret-value-32-chars-minimum';
      process.env.R26_ENCRYPTION_KEY =
        'env-fallback-super-encrypt-value-32-chars-minimum';
      try {
        const envService = new R26ProdEnvService();
        expect(envService.getValidatedConfig().signingSecret).toBe(
          'env-fallback-super-secret-value-32-chars-minimum',
        );
      } finally {
        if (originalSigning === undefined) {
          delete process.env.R26_SIGNING_SECRET;
        } else {
          process.env.R26_SIGNING_SECRET = originalSigning;
        }
        if (originalEnc === undefined) {
          delete process.env.R26_ENCRYPTION_KEY;
        } else {
          process.env.R26_ENCRYPTION_KEY = originalEnc;
        }
      }
    });
  });

  describe('R26CloudEventBusService', () => {
    it('dispatches CloudEvents 1.0 live onto EventEmitter2 across global, feature, and type channels', () => {
      const emitted: Array<{ channel: string; payload: unknown }> = [];
      const mockEmitter = {
        emit: jest.fn((channel: string, payload: unknown) => {
          emitted.push({ channel, payload });
          return true;
        }),
      } as unknown as EventEmitter2;

      const bus = new R26CloudEventBusService(mockEmitter);
      const event = buildCloudEvent({
        eventType: 'com.twenty.r26.f73.mcp.called',
        source: '/r26/f73',
        subject: 'tenant-a/rec-1',
        data: { tenantId: 'tenant-a', toolName: 'crm_read_pipeline' },
      });

      const receipt = bus.publish('R26-F73', event);

      expect(receipt.emittedLive).toBe(true);
      expect(receipt.channel).toBe('r26.cloudevent.r26-f73');
      expect(emitted.map((e) => e.channel)).toEqual([
        'r26.cloudevent',
        'r26.cloudevent.r26-f73',
        'com.twenty.r26.f73.mcp.called',
      ]);
    });

    it('gracefully reports emittedLive=false when EventEmitter2 is unavailable', () => {
      const bus = new R26CloudEventBusService();
      const event = buildCloudEvent({
        eventType: 'com.twenty.r26.f71.migration.started',
        source: '/r26/f71',
        subject: 'tenant-a/job-1',
        data: { tenantId: 'tenant-a' },
      });

      const receipt = bus.publish('R26-F71', event);
      expect(receipt.emittedLive).toBe(false);
    });
  });

  describe('R26TenantRlsSessionService', () => {
    it('executes READ ONLY transaction with clamped statement_timeout and app.tenant_id RLS context on slave runner', async () => {
      const executedQueries: Array<{ sql: string; params?: unknown[] }> = [];
      const mockQueryRunner = {
        connect: jest.fn(async () => undefined),
        query: jest.fn(async (sql: string, params?: unknown[]) => {
          executedQueries.push({ sql, params });
          if (sql.startsWith('SELECT id, amount')) {
            return [{ id: 'deal-1', amount: 42000 }];
          }
          return [];
        }),
        release: jest.fn(async () => undefined),
      } as unknown as QueryRunner;

      const mockDataSource = {
        createQueryRunner: jest.fn(() => mockQueryRunner),
      } as unknown as DataSource;

      const service = new R26TenantRlsSessionService(mockDataSource);
      const result = await service.executeReadOnlyTenantQuery({
        tenantId: 'tenant-rls-123',
        sql: 'SELECT id, amount FROM core.r26_f74_graphql_sql_read_replica LIMIT 10',
        statementTimeoutMs: 45_000,
      });

      expect(mockDataSource.createQueryRunner).toHaveBeenCalledWith('slave');
      expect(result.executedLive).toBe(true);
      expect(result.appliedStatementTimeoutMs).toBe(10_000);
      expect(result.tenantRlsContext).toBe('tenant-rls-123');
      expect(result.rowCount).toBe(1);
      expect(result.rows).toEqual([{ id: 'deal-1', amount: 42000 }]);
      expect(executedQueries[0].sql).toBe('BEGIN TRANSACTION READ ONLY');
      expect(executedQueries[1].sql).toBe(
        `SET LOCAL statement_timeout = '10000ms'`,
      );
      expect(executedQueries[2]).toEqual({
        sql: `SELECT set_config('app.tenant_id', $1, true)`,
        params: ['tenant-rls-123'],
      });
      expect(executedQueries[4].sql).toBe('COMMIT');
      expect(mockQueryRunner.release).toHaveBeenCalledTimes(1);
    });

    it('rolls back and releases queryRunner if query throws', async () => {
      const executedSql: string[] = [];
      const mockQueryRunner = {
        connect: jest.fn(async () => undefined),
        query: jest.fn(async (sql: string) => {
          executedSql.push(sql);
          if (sql.startsWith('SELECT broken')) {
            throw new Error('syntax error');
          }
          return [];
        }),
        release: jest.fn(async () => undefined),
      } as unknown as QueryRunner;

      const mockDataSource = {
        createQueryRunner: jest.fn(() => mockQueryRunner),
      } as unknown as DataSource;

      const service = new R26TenantRlsSessionService(mockDataSource);
      await expect(
        service.executeReadOnlyTenantQuery({
          tenantId: 'tenant-err',
          sql: 'SELECT broken FROM core.missing_table',
        }),
      ).rejects.toThrow('syntax error');

      expect(executedSql).toContain('ROLLBACK');
      expect(mockQueryRunner.release).toHaveBeenCalledTimes(1);
    });
  });

  describe('Migration 1765800075500 (pg_trgm, 105-table RLS, 75 GIN jsonb_path_ops, F68 trigram index)', () => {
    it('enables pg_trgm, enforces RLS on all 105 tables, and creates GIN + trigram indexes', async () => {
      const queries: string[] = [];
      const mockQueryRunner = {
        query: jest.fn(async (sql: string) => {
          queries.push(sql);
        }),
      } as unknown as QueryRunner;

      const migration = new HardenR26Batches1To15RlsTrgmGin1765800075500();
      await migration.up(mockQueryRunner);

      expect(queries[0]).toContain('CREATE EXTENSION IF NOT EXISTS pg_trgm');
      const rlsEnableCount = queries.filter((q) =>
        q.includes('ENABLE ROW LEVEL SECURITY'),
      ).length;
      const rlsForceCount = queries.filter((q) =>
        q.includes('FORCE ROW LEVEL SECURITY'),
      ).length;
      const ginIndexCount = queries.filter((q) =>
        q.includes('jsonb_path_ops'),
      ).length;
      const trgmIndexCount = queries.filter((q) =>
        q.includes('IDX_R26_F68_TRGM_PAYLOAD'),
      ).length;

      expect(rlsEnableCount).toBe(105);
      expect(rlsForceCount).toBe(105);
      expect(ginIndexCount).toBe(75);
      expect(trgmIndexCount).toBe(1);

      const downQueries: string[] = [];
      await migration.down({
        query: jest.fn(async (sql: string) => {
          downQueries.push(sql);
        }),
      } as unknown as QueryRunner);
      expect(downQueries.length).toBeGreaterThan(105);
    });
  });
});
