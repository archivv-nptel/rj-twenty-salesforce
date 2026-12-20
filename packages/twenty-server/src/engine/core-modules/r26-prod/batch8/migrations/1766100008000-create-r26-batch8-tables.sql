-- Idempotent PostgreSQL migration for R26 Batch 8 (R26-F36..R26-F40)
CREATE SCHEMA IF NOT EXISTS core;

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_regional_shard_directory_f36 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F36_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_regional_shard_directory_f36 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F36_TENANT_STATUS"
  ON core.rj_twenty_salesforce_regional_shard_directory_f36 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_ecosystem_federation_links_f37 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F37_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_ecosystem_federation_links_f37 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F37_TENANT_STATUS"
  ON core.rj_twenty_salesforce_ecosystem_federation_links_f37 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_web_workspace_sessions_f38 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F38_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_web_workspace_sessions_f38 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F38_TENANT_STATUS"
  ON core.rj_twenty_salesforce_web_workspace_sessions_f38 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_desktop_sync_state_f39 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F39_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_desktop_sync_state_f39 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F39_TENANT_STATUS"
  ON core.rj_twenty_salesforce_desktop_sync_state_f39 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_platform_integration_bindings_f40 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F40_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_platform_integration_bindings_f40 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F40_TENANT_STATUS"
  ON core.rj_twenty_salesforce_platform_integration_bindings_f40 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch8_usage_ledger (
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
CREATE INDEX IF NOT EXISTS "IDX_R26_B8_LEDGER_TENANT_FEATURE"
  ON core.rj_twenty_salesforce_batch8_usage_ledger (tenant_id, feature_code);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch8_checkpoints (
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
CREATE INDEX IF NOT EXISTS "IDX_R26_B8_CKPT_TENANT_PARENT"
  ON core.rj_twenty_salesforce_batch8_checkpoints (tenant_id, feature_code, parent_state_id);
