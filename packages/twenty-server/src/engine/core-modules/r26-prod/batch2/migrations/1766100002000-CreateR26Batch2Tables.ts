import { type MigrationInterface, type QueryRunner } from 'typeorm';

const BATCH2_TABLES = [
  { table: 'rj_twenty_salesforce_core_f06_state_f06', code: 'f06' },
  { table: 'rj_twenty_salesforce_core_f07_state_f07', code: 'f07' },
  { table: 'rj_twenty_salesforce_core_f08_state_f08', code: 'f08' },
  { table: 'rj_twenty_salesforce_reliability_incidents_f09', code: 'f09' },
  { table: 'rj_twenty_salesforce_ai_routing_traces_f10', code: 'f10' },
] as const;

export class CreateR26Batch2Tables1766100002000 implements MigrationInterface {
  public readonly name = 'CreateR26Batch2Tables1766100002000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE SCHEMA IF NOT EXISTS core`);

    for (const { table, code } of BATCH2_TABLES) {
      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS core.${table} (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id varchar(128) NOT NULL,
          idempotency_key varchar(256) NOT NULL,
          status varchar(32) NOT NULL DEFAULT 'ACTIVE',
          payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
          audit_checksum varchar(128) NOT NULL,
          version integer NOT NULL DEFAULT 1,
          created_by varchar(128) NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await queryRunner.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_${code}_tenant_idempotency"
          ON core.${table} (tenant_id, idempotency_key)
      `);
      await queryRunner.query(`
        CREATE INDEX IF NOT EXISTS "IDX_r26_${code}_tenant_status"
          ON core.${table} (tenant_id, status)
      `);
    }

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch2_usage_ledger (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id varchar(128) NOT NULL,
        feature_code varchar(16) NOT NULL,
        resource_id uuid NOT NULL,
        action varchar(32) NOT NULL,
        units_consumed integer NOT NULL DEFAULT 1,
        actor_id varchar(128) NOT NULL,
        audit_checksum varchar(128) NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_r26_b2_ledger_tenant_feature"
        ON core.rj_twenty_salesforce_batch2_usage_ledger (tenant_id, feature_code)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_r26_b2_ledger_resource"
        ON core.rj_twenty_salesforce_batch2_usage_ledger (tenant_id, resource_id)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch2_checkpoints (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id varchar(128) NOT NULL,
        feature_code varchar(16) NOT NULL,
        parent_state_id uuid NOT NULL,
        sequence_no integer NOT NULL DEFAULT 1,
        stage varchar(64) NOT NULL,
        digest_sha256 varchar(128) NOT NULL,
        metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_r26_b2_ckpt_tenant_parent"
        ON core.rj_twenty_salesforce_batch2_checkpoints (tenant_id, parent_state_id)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TABLE IF EXISTS core.rj_twenty_salesforce_batch2_checkpoints`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS core.rj_twenty_salesforce_batch2_usage_ledger`,
    );
    for (const { table } of BATCH2_TABLES) {
      await queryRunner.query(`DROP TABLE IF EXISTS core.${table}`);
    }
  }
}
