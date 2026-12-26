-- Idempotent PostgreSQL migration for R26 Batch 10 (R26-F46..R26-F50)
CREATE SCHEMA IF NOT EXISTS core;

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_territory_quota_ledger_f46 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F46_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_territory_quota_ledger_f46 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F46_TENANT_STATUS"
  ON core.rj_twenty_salesforce_territory_quota_ledger_f46 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_fx_split_credit_f47 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F47_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_fx_split_credit_f47 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F47_TENANT_STATUS"
  ON core.rj_twenty_salesforce_fx_split_credit_f47 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_pipeline_slippage_waterfall_f48 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F48_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_pipeline_slippage_waterfall_f48 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F48_TENANT_STATUS"
  ON core.rj_twenty_salesforce_pipeline_slippage_waterfall_f48 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_renewal_cohort_engine_f49 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F49_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_renewal_cohort_engine_f49 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F49_TENANT_STATUS"
  ON core.rj_twenty_salesforce_renewal_cohort_engine_f49 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_call_meddpicc_populator_f50 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F50_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_call_meddpicc_populator_f50 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F50_TENANT_STATUS"
  ON core.rj_twenty_salesforce_call_meddpicc_populator_f50 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch10_usage_ledger (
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
CREATE INDEX IF NOT EXISTS "IDX_R26_B10_LEDGER_TENANT_FEATURE"
  ON core.rj_twenty_salesforce_batch10_usage_ledger (tenant_id, feature_code);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch10_checkpoints (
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
CREATE INDEX IF NOT EXISTS "IDX_R26_B10_CKPT_TENANT_PARENT"
  ON core.rj_twenty_salesforce_batch10_checkpoints (tenant_id, feature_code, parent_state_id);
