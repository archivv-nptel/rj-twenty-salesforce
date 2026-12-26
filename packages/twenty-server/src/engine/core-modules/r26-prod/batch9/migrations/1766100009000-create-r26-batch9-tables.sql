-- Idempotent PostgreSQL migration for R26 Batch 9 (R26-F41..R26-F45)
CREATE SCHEMA IF NOT EXISTS core;

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_polymorphic_object_rollups_f41 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F41_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_polymorphic_object_rollups_f41 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F41_TENANT_STATUS"
  ON core.rj_twenty_salesforce_polymorphic_object_rollups_f41 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_formula_dag_fields_f42 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F42_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_formula_dag_fields_f42 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F42_TENANT_STATUS"
  ON core.rj_twenty_salesforce_formula_dag_fields_f42 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_bitemporal_record_history_f43 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F43_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_bitemporal_record_history_f43 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F43_TENANT_STATUS"
  ON core.rj_twenty_salesforce_bitemporal_record_history_f43 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_sandbox_schema_promotions_f44 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F44_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_sandbox_schema_promotions_f44 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F44_TENANT_STATUS"
  ON core.rj_twenty_salesforce_sandbox_schema_promotions_f44 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_hierarchical_forecasts_f45 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F45_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_hierarchical_forecasts_f45 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F45_TENANT_STATUS"
  ON core.rj_twenty_salesforce_hierarchical_forecasts_f45 (tenant_id, status);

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
CREATE INDEX IF NOT EXISTS "IDX_R26_B9_LEDGER_TENANT_FEATURE"
  ON core.rj_twenty_salesforce_batch9_usage_ledger (tenant_id, feature_code);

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
CREATE INDEX IF NOT EXISTS "IDX_R26_B9_CKPT_TENANT_PARENT"
  ON core.rj_twenty_salesforce_batch9_checkpoints (tenant_id, feature_code, parent_state_id);
