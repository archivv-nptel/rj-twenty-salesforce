import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class R26Runtime1766100018000 implements MigrationInterface {
  name = 'R26Runtime1766100018000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE core.r26_resilience (
        tenant_id varchar(128) PRIMARY KEY,
        degraded boolean NOT NULL DEFAULT false,
        failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
        opened_at timestamptz,
        tokens double precision NOT NULL CHECK (tokens >= 0),
        refilled_at timestamptz NOT NULL DEFAULT clock_timestamp()
      )
    `);
    await runner.query(`
      CREATE TABLE core.r26_idempotency (
        tenant_id varchar(128) NOT NULL,
        feature_code varchar(16) NOT NULL,
        idempotency_key varchar(256) NOT NULL,
        request_hash varchar(64) NOT NULL,
        resource_id uuid NOT NULL,
        PRIMARY KEY (tenant_id, feature_code, idempotency_key)
      )
    `);
    for (const table of ['r26_resilience', 'r26_idempotency']) {
      await runner.query(`ALTER TABLE core.${table} ENABLE ROW LEVEL SECURITY`);
      await runner.query(`ALTER TABLE core.${table} FORCE ROW LEVEL SECURITY`);
      await runner.query(`
        CREATE POLICY r26_tenant_isolation_policy ON core.${table}
        USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
        WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
      `);
    }
    await runner.query(`
      CREATE TABLE core.r26_api_key_grant (
        api_key_id uuid PRIMARY KEY REFERENCES core."apiKey"(id) ON DELETE CASCADE,
        workspace_id uuid NOT NULL,
        key_hash char(64) NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
        permission varchar(16) NOT NULL CHECK (permission IN ('viewer','member','operator'))
      )
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE core.r26_api_key_grant');
    await runner.query('DROP TABLE core.r26_idempotency');
    await runner.query('DROP TABLE core.r26_resilience');
  }
}
