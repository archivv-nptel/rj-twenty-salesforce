import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { type DataSource, type EntityManager } from 'typeorm';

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
    @InjectDataSource()
    private readonly dataSource: Pick<
      DataSource,
      'transaction' | 'createQueryRunner'
    >,
  ) {}

  private validateTenant(tenantId: string) {
    if (!tenantId || tenantId.trim() !== tenantId || tenantId.length > 128) {
      throw new BadRequestException('Invalid workspace');
    }
  }

  async runInTenantContext<TResult>(
    tenantId: string,
    work: (manager: EntityManager) => Promise<TResult>,
  ): Promise<TResult> {
    this.validateTenant(tenantId);
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const [role] = await manager.query<{ safe: boolean }[]>(
        "SELECT set_config('app.tenant_id',$1,true),NOT (rolsuper OR rolbypassrls) AS safe FROM pg_roles WHERE rolname=current_user",
        [tenantId],
      );
      if (!role?.safe) {
        throw new ServiceUnavailableException(
          'R26 requires a restricted database role',
        );
      }
      return work(manager);
    });
  }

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

    this.validateTenant(params.tenantId);
    if (!Number.isFinite(clampedTimeoutMs)) {
      throw new BadRequestException('Invalid timeout');
    }
    // Only bounded projections on RLS-protected state tables are supported on this connection.
    const projection =
      /^SELECT\s+(?:id|status|version|created_at|updated_at)(?:\s*,\s*(?:id|status|version|created_at|updated_at))*\s+FROM\s+core\.rj_twenty_salesforce_[a-z0-9_]+_f[0-9]{2}(?:\s+WHERE\s+id\s*=\s*\$1)?(?:\s+LIMIT\s+[1-9][0-9]{0,2})?$/i;
    if (params.sql.length > 2048 || !projection.test(params.sql.trim())) {
      throw new BadRequestException('Unsupported R26 read projection');
    }
    const queryRunner = this.dataSource.createQueryRunner('slave');
    try {
      await queryRunner.connect();
      await queryRunner.query('BEGIN TRANSACTION READ ONLY');
      await queryRunner.query(
        `SET LOCAL statement_timeout = '${clampedTimeoutMs}ms'`,
      );
      await queryRunner.query(`SELECT set_config('app.tenant_id', $1, true)`, [
        params.tenantId,
      ]);

      const [role] = (await queryRunner.query(
        'SELECT NOT (rolsuper OR rolbypassrls) AS safe FROM pg_roles WHERE rolname=current_user',
      )) as { safe: boolean }[];
      if (!role?.safe) {
        throw new ServiceUnavailableException(
          'R26 requires a restricted database role',
        );
      }
      const rawRows = (await queryRunner.query(
        'SELECT * FROM (' + params.sql.trim() + ') AS scoped_rows LIMIT 1000',
        params.parameters ?? [],
      )) as unknown;
      await queryRunner.query('COMMIT');

      if (!Array.isArray(rawRows)) {
        throw new ServiceUnavailableException('Unexpected replica response');
      }
      const rows = rawRows as Record<string, unknown>[];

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
