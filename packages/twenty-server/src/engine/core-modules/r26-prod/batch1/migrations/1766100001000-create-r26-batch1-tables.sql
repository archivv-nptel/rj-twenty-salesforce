-- Batch 1 (R26-F01..R26-F05) PostgreSQL Production Schema Migration
-- Idempotent DDL: safe to run repeatedly against PostgreSQL 16+

CREATE SCHEMA IF NOT EXISTS core;

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_core_f01_state_f01 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  idempotency_key varchar(256) NOT NULL,
  status varchar(32) NOT NULL DEFAULT 'ACTIVE',
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum varchar(128) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_by varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f01_tenant_idempotency"
  ON core.rj_twenty_salesforce_core_f01_state_f01 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f01_tenant_status"
  ON core.rj_twenty_salesforce_core_f01_state_f01 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_core_f02_state_f02 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  idempotency_key varchar(256) NOT NULL,
  status varchar(32) NOT NULL DEFAULT 'ACTIVE',
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum varchar(128) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_by varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f02_tenant_idempotency"
  ON core.rj_twenty_salesforce_core_f02_state_f02 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f02_tenant_status"
  ON core.rj_twenty_salesforce_core_f02_state_f02 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_core_f03_state_f03 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  idempotency_key varchar(256) NOT NULL,
  status varchar(32) NOT NULL DEFAULT 'ACTIVE',
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum varchar(128) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_by varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f03_tenant_idempotency"
  ON core.rj_twenty_salesforce_core_f03_state_f03 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f03_tenant_status"
  ON core.rj_twenty_salesforce_core_f03_state_f03 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_core_f04_state_f04 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  idempotency_key varchar(256) NOT NULL,
  status varchar(32) NOT NULL DEFAULT 'ACTIVE',
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum varchar(128) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_by varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f04_tenant_idempotency"
  ON core.rj_twenty_salesforce_core_f04_state_f04 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f04_tenant_status"
  ON core.rj_twenty_salesforce_core_f04_state_f04 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_core_f05_state_f05 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  idempotency_key varchar(256) NOT NULL,
  status varchar(32) NOT NULL DEFAULT 'ACTIVE',
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum varchar(128) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_by varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f05_tenant_idempotency"
  ON core.rj_twenty_salesforce_core_f05_state_f05 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f05_tenant_status"
  ON core.rj_twenty_salesforce_core_f05_state_f05 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch1_usage_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  feature_code varchar(16) NOT NULL,
  resource_id uuid NOT NULL,
  action varchar(32) NOT NULL,
  units_consumed integer NOT NULL DEFAULT 1,
  actor_id varchar(128) NOT NULL,
  audit_checksum varchar(128) NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "IDX_r26_b1_ledger_tenant_feature"
  ON core.rj_twenty_salesforce_batch1_usage_ledger (tenant_id, feature_code);
CREATE INDEX IF NOT EXISTS "IDX_r26_b1_ledger_resource"
  ON core.rj_twenty_salesforce_batch1_usage_ledger (tenant_id, resource_id);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch1_checkpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  feature_code varchar(16) NOT NULL,
  parent_state_id uuid NOT NULL,
  sequence_no integer NOT NULL DEFAULT 1,
  stage varchar(64) NOT NULL,
  digest_sha256 varchar(128) NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "IDX_r26_b1_ckpt_tenant_parent"
  ON core.rj_twenty_salesforce_batch1_checkpoints (tenant_id, parent_state_id);
