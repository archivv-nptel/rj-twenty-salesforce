import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class CreateR26Batch4Tables1766100004000 implements MigrationInterface {
  name = 'CreateR26Batch4Tables1766100004000';

  private readonly featureTables = [
    { table: 'rj_twenty_salesforce_api_key_grants_f16', prefix: 'f16' },
    {
      table: 'rj_twenty_salesforce_storage_partition_catalog_f17',
      prefix: 'f17',
    },
    { table: 'rj_twenty_salesforce_security_audit_ledger_f18', prefix: 'f18' },
    { table: 'rj_twenty_salesforce_onboarding_progress_f19', prefix: 'f19' },
    { table: 'rj_twenty_salesforce_billing_entitlements_f20', prefix: 'f20' },
  ] as const;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
    await queryRunner.query(`CREATE SCHEMA IF NOT EXISTS core`);

    for (const { table, prefix } of this.featureTables) {
      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS core."${table}" (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id varchar(128) NOT NULL,
          idempotency_key varchar(256) NOT NULL,
          status varchar(32) NOT NULL DEFAULT 'ACTIVE',
          payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
          audit_checksum varchar(128) NOT NULL,
          version int NOT NULL DEFAULT 1,
          created_by varchar(128) NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await queryRunner.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_${prefix}_tenant_idempotency"
        ON core."${table}" (tenant_id, idempotency_key)
      `);
      await queryRunner.query(`
        CREATE INDEX IF NOT EXISTS "IDX_r26_${prefix}_tenant_status"
        ON core."${table}" (tenant_id, status)
      `);
    }

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS core."rj_twenty_salesforce_batch4_usage_ledger" (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id varchar(128) NOT NULL,
        feature_code varchar(16) NOT NULL,
        resource_id uuid NOT NULL,
        action varchar(32) NOT NULL,
        units_consumed int NOT NULL DEFAULT 1,
        actor_id varchar(128) NOT NULL,
        audit_checksum varchar(128) NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_r26_b4_ledger_tenant_feature"
      ON core."rj_twenty_salesforce_batch4_usage_ledger" (tenant_id, feature_code)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_r26_b4_ledger_resource"
      ON core."rj_twenty_salesforce_batch4_usage_ledger" (tenant_id, resource_id)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS core."rj_twenty_salesforce_batch4_checkpoints" (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id varchar(128) NOT NULL,
        feature_code varchar(16) NOT NULL,
        parent_state_id uuid NOT NULL,
        sequence_no int NOT NULL DEFAULT 1,
        stage varchar(64) NOT NULL,
        digest_sha256 varchar(128) NOT NULL,
        metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_r26_b4_ckpt_tenant_parent"
      ON core."rj_twenty_salesforce_batch4_checkpoints" (tenant_id, parent_state_id)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TABLE IF EXISTS core."rj_twenty_salesforce_batch4_checkpoints"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS core."rj_twenty_salesforce_batch4_usage_ledger"`,
    );
    for (const { table } of this.featureTables) {
      await queryRunner.query(`DROP TABLE IF EXISTS core."${table}"`);
    }
  }
}
