import { type MigrationInterface, type QueryRunner } from 'typeorm';

const BATCH13_TABLES = [
  {
    table: 'rj_twenty_salesforce_multi_touch_attribution_f61',
    prefix: 'IDX_R26_F61',
  },
  {
    table: 'rj_twenty_salesforce_buying_intent_feed_f62',
    prefix: 'IDX_R26_F62',
  },
  {
    table: 'rj_twenty_salesforce_outbound_ab_testing_f63',
    prefix: 'IDX_R26_F63',
  },
  {
    table: 'rj_twenty_salesforce_account_hierarchy_whitespace_f64',
    prefix: 'IDX_R26_F64',
  },
  {
    table: 'rj_twenty_salesforce_support_health_sidebar_f65',
    prefix: 'IDX_R26_F65',
  },
] as const;

export class CreateR26Batch13Tables1765800061000 implements MigrationInterface {
  public readonly name = 'CreateR26Batch13Tables1765800061000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE SCHEMA IF NOT EXISTS core;');

    for (const entry of BATCH13_TABLES) {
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
      CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch13_usage_ledger (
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
      CREATE INDEX IF NOT EXISTS "IDX_R26_B13_LEDGER_TENANT_FEATURE"
        ON core.rj_twenty_salesforce_batch13_usage_ledger (tenant_id, feature_code);
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch13_checkpoints (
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
      CREATE INDEX IF NOT EXISTS "IDX_R26_B13_CKPT_TENANT_PARENT"
        ON core.rj_twenty_salesforce_batch13_checkpoints (tenant_id, feature_code, parent_state_id);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_batch13_checkpoints;',
    );
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_batch13_usage_ledger;',
    );
    for (const entry of BATCH13_TABLES) {
      await queryRunner.query(`DROP TABLE IF EXISTS core.${entry.table};`);
    }
  }
}
