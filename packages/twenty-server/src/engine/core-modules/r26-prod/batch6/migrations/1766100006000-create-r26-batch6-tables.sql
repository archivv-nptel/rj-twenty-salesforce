-- Migration: 1766100006000-create-r26-batch6-tables.sql
-- Idempotent PostgreSQL schema for R26 Production Batch 6 (R26-F26..R26-F30)

CREATE SCHEMA IF NOT EXISTS core;

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_comms_delivery_log_f26 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F26_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_comms_delivery_log_f26 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F26_TENANT_STATUS"
  ON core.rj_twenty_salesforce_comms_delivery_log_f26 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_enterprise_scim_sync_f27 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F27_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_enterprise_scim_sync_f27 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F27_TENANT_STATUS"
  ON core.rj_twenty_salesforce_enterprise_scim_sync_f27 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_graph_sync_entities_f28 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F28_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_graph_sync_entities_f28 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F28_TENANT_STATUS"
  ON core.rj_twenty_salesforce_graph_sync_entities_f28 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_audio_media_sessions_f29 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F29_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_audio_media_sessions_f29 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F29_TENANT_STATUS"
  ON core.rj_twenty_salesforce_audio_media_sessions_f29 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_ocr_extraction_jobs_f30 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F30_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_ocr_extraction_jobs_f30 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F30_TENANT_STATUS"
  ON core.rj_twenty_salesforce_ocr_extraction_jobs_f30 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch6_usage_ledger (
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
CREATE INDEX IF NOT EXISTS "IDX_R26_B6_LEDGER_TENANT_FEATURE"
  ON core.rj_twenty_salesforce_batch6_usage_ledger (tenant_id, feature_code);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch6_checkpoints (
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
CREATE INDEX IF NOT EXISTS "IDX_R26_B6_CKPT_TENANT_PARENT"
  ON core.rj_twenty_salesforce_batch6_checkpoints (tenant_id, feature_code, parent_state_id);
