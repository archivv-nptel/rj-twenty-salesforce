import { type MigrationInterface, type QueryRunner } from 'typeorm';

const BATCH9_TABLES = [
  {
    table: 'rj_twenty_salesforce_polymorphic_object_rollups_f41',
    prefix: 'IDX_R26_F41',
  },
  {
    table: 'rj_twenty_salesforce_formula_dag_fields_f42',
    prefix: 'IDX_R26_F42',
  },
  {
    table: 'rj_twenty_salesforce_bitemporal_record_history_f43',
    prefix: 'IDX_R26_F43',
  },
  {
    table: 'rj_twenty_salesforce_sandbox_schema_promotions_f44',
    prefix: 'IDX_R26_F44',
  },
  {
    table: 'rj_twenty_salesforce_hierarchical_forecasts_f45',
    prefix: 'IDX_R26_F45',
  },
] as const;

export class CreateR26Batch9Tables1766100009000 implements MigrationInterface {
  public readonly name = 'CreateR26Batch9Tables1766100009000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE SCHEMA IF NOT EXISTS core;');

    for (const entry of BATCH9_TABLES) {
      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS core.${entry.table} (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id VARCHAR(128) NOT NULL,
          idempotency_key VARCHAR(256) NOT NULL,
          status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
          payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          audit_checksum VARCHAR(128) NOT NULL,
          created_by VARCHAR(128) NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await queryRunner.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS "${entry.prefix}_TENANT_IDEMPOTENCY"
          ON core.${entry.table} (tenant_id, idempotency_key);
      `);
      await queryRunner.query(`
        CREATE INDEX IF NOT EXISTS "${entry.prefix}_TENANT_STATUS"
          ON core.${entry.table} (tenant_id, status);
      `);
    }

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch9_usage_ledger (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id VARCHAR(128) NOT NULL,
        feature_code VARCHAR(16) NOT NULL,
        resource_id VARCHAR(128) NOT NULL,
        action VARCHAR(32) NOT NULL,
        units_consumed INTEGER NOT NULL DEFAULT 1,
        actor_id VARCHAR(128) NOT NULL,
        audit_checksum VARCHAR(128) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_R26_B9_LEDGER_TENANT_FEATURE"
        ON core.rj_twenty_salesforce_batch9_usage_ledger (tenant_id, feature_code);
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch9_checkpoints (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id VARCHAR(128) NOT NULL,
        feature_code VARCHAR(16) NOT NULL,
        parent_state_id VARCHAR(128) NOT NULL,
        sequence_no INTEGER NOT NULL DEFAULT 1,
        stage VARCHAR(64) NOT NULL,
        digest_sha256 VARCHAR(128) NOT NULL,
        metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_R26_B9_CKPT_TENANT_PARENT"
        ON core.rj_twenty_salesforce_batch9_checkpoints (tenant_id, feature_code, parent_state_id);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_batch9_checkpoints;',
    );
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_batch9_usage_ledger;',
    );
    for (const entry of BATCH9_TABLES) {
      await queryRunner.query(`DROP TABLE IF EXISTS core.${entry.table};`);
    }
  }
}
