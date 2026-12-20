import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class CreateR26Batch3Tables1766100003000 implements MigrationInterface {
  name = 'CreateR26Batch3Tables1766100003000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const featureTables = [
      {
        table: 'rj_twenty_salesforce_telemetry_slo_windows_f11',
        code: 'f11',
      },
      {
        table: 'rj_twenty_salesforce_mcp_tool_invocations_f12',
        code: 'f12',
      },
      {
        table: 'rj_twenty_salesforce_cloudevents_outbox_f13',
        code: 'f13',
      },
      {
        table: 'rj_twenty_salesforce_search_sync_checkpoints_f14',
        code: 'f14',
      },
      {
        table: 'rj_twenty_salesforce_ci_quality_snapshots_f15',
        code: 'f15',
      },
    ];

    await queryRunner.query('CREATE SCHEMA IF NOT EXISTS core');

    for (const { table, code } of featureTables) {
      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS core.${table} (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id VARCHAR(128) NOT NULL,
          idempotency_key VARCHAR(256) NOT NULL,
          status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
          payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          audit_checksum VARCHAR(128) NOT NULL,
          version INT NOT NULL DEFAULT 1,
          created_by VARCHAR(128) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
      CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch3_usage_ledger (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id VARCHAR(128) NOT NULL,
        feature_code VARCHAR(16) NOT NULL,
        resource_id UUID NOT NULL,
        action VARCHAR(32) NOT NULL,
        units_consumed INT NOT NULL DEFAULT 1,
        actor_id VARCHAR(128) NOT NULL,
        audit_checksum VARCHAR(128) NOT NULL,
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_r26_b3_ledger_tenant_feature"
        ON core.rj_twenty_salesforce_batch3_usage_ledger (tenant_id, feature_code)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_r26_b3_ledger_resource"
        ON core.rj_twenty_salesforce_batch3_usage_ledger (tenant_id, resource_id)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch3_checkpoints (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id VARCHAR(128) NOT NULL,
        feature_code VARCHAR(16) NOT NULL,
        parent_state_id UUID NOT NULL,
        sequence_no INT NOT NULL DEFAULT 1,
        stage VARCHAR(64) NOT NULL,
        digest_sha256 VARCHAR(128) NOT NULL,
        metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_r26_b3_ckpt_tenant_parent"
        ON core.rj_twenty_salesforce_batch3_checkpoints (tenant_id, parent_state_id)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_batch3_checkpoints',
    );
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_batch3_usage_ledger',
    );
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_ci_quality_snapshots_f15',
    );
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_search_sync_checkpoints_f14',
    );
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_cloudevents_outbox_f13',
    );
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_mcp_tool_invocations_f12',
    );
    await queryRunner.query(
      'DROP TABLE IF EXISTS core.rj_twenty_salesforce_telemetry_slo_windows_f11',
    );
  }
}
