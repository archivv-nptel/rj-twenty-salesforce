-- R26 Production Batch 3 (R26-F11..R26-F15) PostgreSQL Migration
-- Idempotent DDL with composite tenant-scoped indexes & optimistic version columns

CREATE SCHEMA IF NOT EXISTS core;

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_telemetry_slo_windows_f11 (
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
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f11_tenant_idempotency"
  ON core.rj_twenty_salesforce_telemetry_slo_windows_f11 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f11_tenant_status"
  ON core.rj_twenty_salesforce_telemetry_slo_windows_f11 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_mcp_tool_invocations_f12 (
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
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f12_tenant_idempotency"
  ON core.rj_twenty_salesforce_mcp_tool_invocations_f12 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f12_tenant_status"
  ON core.rj_twenty_salesforce_mcp_tool_invocations_f12 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_cloudevents_outbox_f13 (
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
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f13_tenant_idempotency"
  ON core.rj_twenty_salesforce_cloudevents_outbox_f13 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f13_tenant_status"
  ON core.rj_twenty_salesforce_cloudevents_outbox_f13 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_search_sync_checkpoints_f14 (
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
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f14_tenant_idempotency"
  ON core.rj_twenty_salesforce_search_sync_checkpoints_f14 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f14_tenant_status"
  ON core.rj_twenty_salesforce_search_sync_checkpoints_f14 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_ci_quality_snapshots_f15 (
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
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f15_tenant_idempotency"
  ON core.rj_twenty_salesforce_ci_quality_snapshots_f15 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f15_tenant_status"
  ON core.rj_twenty_salesforce_ci_quality_snapshots_f15 (tenant_id, status);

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
);
CREATE INDEX IF NOT EXISTS "IDX_r26_b3_ledger_tenant_feature"
  ON core.rj_twenty_salesforce_batch3_usage_ledger (tenant_id, feature_code);
CREATE INDEX IF NOT EXISTS "IDX_r26_b3_ledger_resource"
  ON core.rj_twenty_salesforce_batch3_usage_ledger (tenant_id, resource_id);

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
);
CREATE INDEX IF NOT EXISTS "IDX_r26_b3_ckpt_tenant_parent"
  ON core.rj_twenty_salesforce_batch3_checkpoints (tenant_id, parent_state_id);
