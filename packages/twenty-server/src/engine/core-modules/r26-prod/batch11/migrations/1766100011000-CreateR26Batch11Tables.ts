import { type MigrationInterface, type QueryRunner } from 'typeorm';

const BATCH11_TABLES = [
  {
    table: 'rj_twenty_salesforce_buyer_committee_graph_f51',
    prefix: 'IDX_R26_F51',
  },
  {
    table: 'rj_twenty_salesforce_mutual_action_plan_f52',
    prefix: 'IDX_R26_F52',
  },
  {
    table: 'rj_twenty_salesforce_competitive_win_loss_f53',
    prefix: 'IDX_R26_F53',
  },
  {
    table: 'rj_twenty_salesforce_relationship_decay_scorer_f54',
    prefix: 'IDX_R26_F54',
  },
  {
    table: 'rj_twenty_salesforce_cpq_quote_pricer_f55',
    prefix: 'IDX_R26_F55',
  },
] as const;

export class CreateR26Batch11Tables1766100011000 implements MigrationInterface {
  public readonly name = 'CreateR26Batch11Tables1766100011000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE SCHEMA IF NOT EXISTS core;');

    for (const entry of BATCH11_TABLES) {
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
      CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch11_usage_ledger (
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
      CREATE INDEX IF NOT EXISTS "IDX_R26_B11_LEDGER_TENANT_FEATURE"
        ON core.rj_twenty_salesforce_batch11_usage_ledger (tenant_id, feature_code);
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch11_checkpoints (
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
      CREATE INDEX IF NOT EXISTS "IDX_R26_B11_CKPT_TENANT_PARENT"
        ON core.rj_twenty_salesforce_batch11_checkpoints (tenant_id, feature_code, parent_state_id);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_batch11_checkpoints;',
    );
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_batch11_usage_ledger;',
    );
    for (const entry of BATCH11_TABLES) {
      await queryRunner.query(`DROP TABLE IF EXISTS core.${entry.table};`);
    }
  }
}
