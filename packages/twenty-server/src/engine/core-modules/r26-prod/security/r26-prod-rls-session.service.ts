import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { type DataSource } from 'typeorm';

export interface R26ReadOnlyQueryResult {
  readonly executedLive: boolean;
  readonly rows: Record<string, unknown>[];
  readonly rowCount: number;
  readonly appliedStatementTimeoutMs: number;
  readonly tenantRlsContext: string;
  readonly executionLatencyMs: number;
}

const MAX_READ_REPLICA_TIMEOUT_MS = 10_000;

/**
 * Production PostgreSQL Row-Level Security (RLS) & Read-Only Query Executor.
 * Executes tenant-scoped queries inside a PostgreSQL READ ONLY transaction with
 * mandatory `SET LOCAL statement_timeout` (<= 10s) and `SET LOCAL app.tenant_id`
 * so database-level RLS policies are strictly enforced on every execution.
 */
@Injectable()
export class R26TenantRlsSessionService {
  constructor(
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
  ) {}

  public async executeReadOnlyTenantQuery(params: {
    tenantId: string;
    sql: string;
    parameters?: unknown[];
    statementTimeoutMs?: number;
  }): Promise<R26ReadOnlyQueryResult> {
    const startMs = performance.now();
    const clampedTimeoutMs = Math.max(
      100,
      Math.min(
        MAX_READ_REPLICA_TIMEOUT_MS,
        Math.trunc(params.statementTimeoutMs ?? MAX_READ_REPLICA_TIMEOUT_MS),
      ),
    );

    if (
      !this.dataSource ||
      typeof this.dataSource.createQueryRunner !== 'function'
    ) {
      return {
        executedLive: false,
        rows: [],
        rowCount: 0,
        appliedStatementTimeoutMs: clampedTimeoutMs,
        tenantRlsContext: params.tenantId,
        executionLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const queryRunner = this.dataSource.createQueryRunner('slave');
    await queryRunner.connect();

    try {
      await queryRunner.query('BEGIN TRANSACTION READ ONLY');
      await queryRunner.query(
        `SET LOCAL statement_timeout = '${clampedTimeoutMs}ms'`,
      );
      await queryRunner.query(`SELECT set_config('app.tenant_id', $1, true)`, [
        params.tenantId,
      ]);

      const rawRows = (await queryRunner.query(
        params.sql,
        params.parameters ?? [],
      )) as unknown;
      await queryRunner.query('COMMIT');

      const rows = Array.isArray(rawRows)
        ? (rawRows as Record<string, unknown>[])
        : [];

      return {
        executedLive: true,
        rows,
        rowCount: rows.length,
        appliedStatementTimeoutMs: clampedTimeoutMs,
        tenantRlsContext: params.tenantId,
        executionLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    } catch (error) {
      try {
        await queryRunner.query('ROLLBACK');
      } catch {
        // Ignore rollback failure when transaction already aborted
      }
      throw error;
    } finally {
      await queryRunner.release();
    }
  }
}
