import { type MigrationInterface, type QueryRunner } from 'typeorm';

const BATCH15_STATE_TABLES = [
  {
    table: 'rj_twenty_salesforce_sfdc_hubspot_migrator_f71',
    idxPrefix: 'IDX_R26_F71',
  },
  {
    table: 'rj_twenty_salesforce_r22_rebac_row_field_security_f72',
    idxPrefix: 'IDX_R26_F72',
  },
  {
    table: 'rj_twenty_salesforce_revenue_mcp_server_f73',
    idxPrefix: 'IDX_R26_F73',
  },
  {
    table: 'rj_twenty_salesforce_graphql_sql_read_replica_f74',
    idxPrefix: 'IDX_R26_F74',
  },
  {
    table: 'rj_twenty_salesforce_sovereign_residency_shards_f75',
    idxPrefix: 'IDX_R26_F75',
  },
] as const;

export class CreateR26Batch15Tables1765800071000 implements MigrationInterface {
  name = 'CreateR26Batch15Tables1765800071000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE SCHEMA IF NOT EXISTS "core"`);

    for (const spec of BATCH15_STATE_TABLES) {
      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS "core"."${spec.table}" (
          "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
          "tenant_id" character varying(128) NOT NULL,
          "idempotency_key" character varying(256) NOT NULL,
          "status" character varying(32) NOT NULL DEFAULT 'ACTIVE',
          "payload_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
          "audit_checksum" character varying(128) NOT NULL,
          "created_by" character varying(128) NOT NULL,
          "version" integer NOT NULL DEFAULT 1,
          "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
          "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
          CONSTRAINT "PK_${spec.idxPrefix}_ID" PRIMARY KEY ("id")
        )
      `);

      await queryRunner.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS "${spec.idxPrefix}_TENANT_IDEMPOTENCY"
        ON "core"."${spec.table}" ("tenant_id", "idempotency_key")
      `);

      await queryRunner.query(`
        CREATE INDEX IF NOT EXISTS "${spec.idxPrefix}_TENANT_STATUS"
        ON "core"."${spec.table}" ("tenant_id", "status")
      `);
    }

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "core"."rj_twenty_salesforce_batch15_usage_ledger" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "tenant_id" character varying(128) NOT NULL,
        "feature_code" character varying(16) NOT NULL,
        "resource_id" character varying(128) NOT NULL,
        "operation" character varying(32) NOT NULL,
        "units_consumed" integer NOT NULL DEFAULT 1,
        "actor_id" character varying(128) NOT NULL,
        "entry_checksum" character varying(128) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_R26_B15_USAGE_LEDGER_ID" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_R26_B15_LEDGER_TENANT_FEATURE"
      ON "core"."rj_twenty_salesforce_batch15_usage_ledger" ("tenant_id", "feature_code")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "core"."rj_twenty_salesforce_batch15_checkpoints" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "tenant_id" character varying(128) NOT NULL,
        "feature_code" character varying(16) NOT NULL,
        "resource_id" character varying(128) NOT NULL,
        "sequence_no" integer NOT NULL DEFAULT 1,
        "stage" character varying(64) NOT NULL,
        "digest_sha256" character varying(128) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_R26_B15_CHECKPOINTS_ID" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_R26_B15_CKPT_TENANT_RESOURCE"
      ON "core"."rj_twenty_salesforce_batch15_checkpoints" ("tenant_id", "feature_code", "resource_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TABLE IF EXISTS "core"."rj_twenty_salesforce_batch15_checkpoints"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "core"."rj_twenty_salesforce_batch15_usage_ledger"`,
    );
    for (const spec of [...BATCH15_STATE_TABLES].reverse()) {
      await queryRunner.query(`DROP TABLE IF EXISTS "core"."${spec.table}"`);
    }
  }
}
