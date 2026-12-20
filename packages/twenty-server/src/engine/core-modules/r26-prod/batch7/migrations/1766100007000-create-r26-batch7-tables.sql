-- Migration: 1766100007000-create-r26-batch7-tables.sql
-- Idempotent PostgreSQL schema for R26 Production Batch 7 (R26-F31..R26-F35)

CREATE SCHEMA IF NOT EXISTS core;

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_deployment_release_meta_f31 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F31_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_deployment_release_meta_f31 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F31_TENANT_STATUS"
  ON core.rj_twenty_salesforce_deployment_release_meta_f31 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_installed_extensions_f32 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F32_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_installed_extensions_f32 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F32_TENANT_STATUS"
  ON core.rj_twenty_salesforce_installed_extensions_f32 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_i18n_override_bundles_f33 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F33_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_i18n_override_bundles_f33 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F33_TENANT_STATUS"
  ON core.rj_twenty_salesforce_i18n_override_bundles_f33 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_mobile_sync_cursors_f34 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F34_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_mobile_sync_cursors_f34 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F34_TENANT_STATUS"
  ON core.rj_twenty_salesforce_mobile_sync_cursors_f34 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_autonomous_agent_runs_f35 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F35_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_autonomous_agent_runs_f35 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F35_TENANT_STATUS"
  ON core.rj_twenty_salesforce_autonomous_agent_runs_f35 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch7_usage_ledger (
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
CREATE INDEX IF NOT EXISTS "IDX_R26_B7_LEDGER_TENANT_FEATURE"
  ON core.rj_twenty_salesforce_batch7_usage_ledger (tenant_id, feature_code);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch7_checkpoints (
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
CREATE INDEX IF NOT EXISTS "IDX_R26_B7_CKPT_TENANT_PARENT"
  ON core.rj_twenty_salesforce_batch7_checkpoints (tenant_id, feature_code, parent_state_id);
