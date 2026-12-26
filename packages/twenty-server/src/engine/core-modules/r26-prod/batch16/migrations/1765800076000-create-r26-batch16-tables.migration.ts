import { type MigrationInterface, type QueryRunner } from 'typeorm';

const BATCH16_STATE_TABLES = [
  {
    table: 'rj_twenty_salesforce_mobile_field_sales_companion_f76',
    idxPrefix: 'IDX_R26_F76',
  },
  {
    table: 'rj_twenty_salesforce_high_scale_partitioned_postgres_f77',
    idxPrefix: 'IDX_R26_F77',
  },
  {
    table: 'rj_twenty_salesforce_ai_revops_pipeline_hygiene_bot_f78',
    idxPrefix: 'IDX_R26_F78',
  },
  {
    table: 'rj_twenty_salesforce_open_weight_ai_model_research_f79',
    idxPrefix: 'IDX_R26_F79',
  },
  {
    table: 'rj_twenty_salesforce_autonomous_nl_ai_execution_f80',
    idxPrefix: 'IDX_R26_F80',
  },
] as const;

const BATCH16_ALL_RLS_TABLES = [
  ...BATCH16_STATE_TABLES.map((spec) => spec.table),
  'rj_twenty_salesforce_batch16_usage_ledger',
  'rj_twenty_salesforce_batch16_checkpoints',
] as const;

export class CreateR26Batch16Tables1765800076000 implements MigrationInterface {
  name = 'CreateR26Batch16Tables1765800076000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE SCHEMA IF NOT EXISTS "core"`);

    for (const spec of BATCH16_STATE_TABLES) {
      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS "core"."${spec.table}" (
          "id" uuid NOT NULL DEFAULT gen_random_uuid(),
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

      await queryRunner.query(`
        CREATE INDEX IF NOT EXISTS "${spec.idxPrefix}_PAYLOAD_GIN"
        ON "core"."${spec.table}" USING GIN ("payload_json" jsonb_path_ops)
      `);
    }

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "core"."rj_twenty_salesforce_batch16_usage_ledger" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "tenant_id" character varying(128) NOT NULL,
        "feature_code" character varying(16) NOT NULL,
        "resource_id" character varying(128) NOT NULL,
        "operation" character varying(32) NOT NULL,
        "units_consumed" integer NOT NULL DEFAULT 1,
        "actor_id" character varying(128) NOT NULL,
        "entry_checksum" character varying(128) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_R26_B16_USAGE_LEDGER_ID" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_R26_B16_LEDGER_TENANT_FEATURE"
      ON "core"."rj_twenty_salesforce_batch16_usage_ledger" ("tenant_id", "feature_code")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "core"."rj_twenty_salesforce_batch16_checkpoints" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "tenant_id" character varying(128) NOT NULL,
        "feature_code" character varying(16) NOT NULL,
        "resource_id" character varying(128) NOT NULL,
        "sequence_no" integer NOT NULL DEFAULT 1,
        "stage" character varying(64) NOT NULL,
        "digest_sha256" character varying(128) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_R26_B16_CHECKPOINTS_ID" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_R26_B16_CKPT_TENANT_RESOURCE"
      ON "core"."rj_twenty_salesforce_batch16_checkpoints" ("tenant_id", "feature_code", "resource_id")
    `);

    for (const table of BATCH16_ALL_RLS_TABLES) {
      await queryRunner.query(
        `ALTER TABLE "core"."${table}" ENABLE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(
        `ALTER TABLE "core"."${table}" FORCE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(
        `DROP POLICY IF EXISTS "r26_tenant_isolation_policy" ON "core"."${table}"`,
      );
      await queryRunner.query(`
        CREATE POLICY "r26_tenant_isolation_policy"
        ON "core"."${table}"
        USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), ''))
        WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), ''))
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [...BATCH16_ALL_RLS_TABLES].reverse()) {
      await queryRunner.query(
        `DROP POLICY IF EXISTS "r26_tenant_isolation_policy" ON "core"."${table}"`,
      );
    }
    await queryRunner.query(
      `DROP TABLE IF EXISTS "core"."rj_twenty_salesforce_batch16_checkpoints"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "core"."rj_twenty_salesforce_batch16_usage_ledger"`,
    );
    for (const spec of [...BATCH16_STATE_TABLES].reverse()) {
      await queryRunner.query(`DROP TABLE IF EXISTS "core"."${spec.table}"`);
    }
  }
}
