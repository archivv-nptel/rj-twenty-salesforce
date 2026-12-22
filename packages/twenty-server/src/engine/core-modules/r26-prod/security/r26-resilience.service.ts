import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';

import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';

export type R26Bucket = { tokens: number; elapsed: number };
export const consumeR26Tokens = (
  { tokens, elapsed }: R26Bucket,
  cost: number,
) => {
  if (!Number.isFinite(cost) || cost <= 0 || cost > 120) {
    throw new BadRequestException('Invalid rate cost');
  }
  const available = Math.min(120, tokens + Math.max(0, elapsed) * 20);
  if (available < cost) {
    throw new HttpException(
      {
        code: 'RATE_LIMITED',
        retryAfterSec: Math.ceil((cost - available) / 20),
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
  return available - cost;
};

@Injectable()
export class R26TenantResilienceGuard {
  constructor(
    @Inject(R26TenantRlsSessionService)
    private readonly sessions: R26TenantRlsSessionService,
  ) {}

  private run<TResult>(
    tenantId: string,
    work: (manager: import('typeorm').EntityManager) => Promise<TResult>,
  ) {
    return this.sessions.runInTenantContext(tenantId, async (manager) => {
      await manager.query(
        `INSERT INTO core.r26_resilience (tenant_id,tokens) VALUES ($1,120)
        ON CONFLICT (tenant_id) DO NOTHING`,
        [tenantId],
      );
      return work(manager);
    });
  }

  async assertRateLimit(tenantId: string, cost = 1) {
    return this.run(tenantId, async (manager) => {
      const [bucket] = await manager.query<
        (R26Bucket & { observed: string; degraded: boolean })[]
      >(
        `
        SELECT tokens, EXTRACT(EPOCH FROM (moment-refilled_at))::float8 AS elapsed, moment::text AS observed,
          degraded OR COALESCE(opened_at > moment - interval '30 seconds',false) AS degraded
        FROM (SELECT tokens, refilled_at, degraded, opened_at, clock_timestamp() AS moment FROM core.r26_resilience
        WHERE tenant_id=$1 FOR UPDATE) AS locked`,
        [tenantId],
      );
      const remaining = consumeR26Tokens(bucket, cost);
      await manager.query(
        'UPDATE core.r26_resilience SET tokens=$2, refilled_at=GREATEST(refilled_at,$3::timestamptz) WHERE tenant_id=$1',
        [tenantId, remaining, bucket.observed],
      );
      return bucket.degraded;
    });
  }

  async setTenantDegraded(tenantId: string, degraded: boolean) {
    await this.run(tenantId, (manager) =>
      manager.query(
        'UPDATE core.r26_resilience SET degraded=$2 WHERE tenant_id=$1',
        [tenantId, degraded],
      ),
    );
  }

  async isTenantDegraded(tenantId: string): Promise<boolean> {
    return this.run(tenantId, async (manager) => {
      const [state] = await manager.query<{ degraded: boolean }[]>(
        `SELECT degraded OR COALESCE(opened_at > clock_timestamp() - interval '30 seconds',false) AS degraded
         FROM core.r26_resilience WHERE tenant_id=$1`,
        [tenantId],
      );
      return state.degraded;
    });
  }

  async recordFailure(tenantId: string): Promise<boolean> {
    return this.run(tenantId, async (manager) => {
      await manager.query(
        `UPDATE core.r26_resilience SET failures=0,opened_at=NULL
        WHERE tenant_id=$1 AND opened_at <= clock_timestamp() - interval '30 seconds'`,
        [tenantId],
      );
      await manager.query(
        `UPDATE core.r26_resilience SET failures=LEAST(failures+1,5),
        opened_at=CASE WHEN failures>=4 THEN COALESCE(opened_at,clock_timestamp()) END WHERE tenant_id=$1`,
        [tenantId],
      );
      const [row] = await manager.query<{ open: boolean }[]>(
        'SELECT opened_at IS NOT NULL AS open FROM core.r26_resilience WHERE tenant_id=$1',
        [tenantId],
      );
      return row.open;
    });
  }

  async recordSuccess(tenantId: string) {
    await this.run(tenantId, (manager) =>
      manager.query(
        'UPDATE core.r26_resilience SET failures=0, opened_at=NULL WHERE tenant_id=$1',
        [tenantId],
      ),
    );
  }
}
