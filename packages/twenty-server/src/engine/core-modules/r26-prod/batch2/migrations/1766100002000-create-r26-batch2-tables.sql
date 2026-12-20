-- Batch 2 (R26-F06..R26-F10) PostgreSQL Production Schema Migration
-- Idempotent DDL: safe to run repeatedly against PostgreSQL 16+

CREATE SCHEMA IF NOT EXISTS core;

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_core_f06_state_f06 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f06_tenant_idempotency"
  ON core.rj_twenty_salesforce_core_f06_state_f06 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f06_tenant_status"
  ON core.rj_twenty_salesforce_core_f06_state_f06 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_core_f07_state_f07 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f07_tenant_idempotency"
  ON core.rj_twenty_salesforce_core_f07_state_f07 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f07_tenant_status"
  ON core.rj_twenty_salesforce_core_f07_state_f07 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_core_f08_state_f08 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f08_tenant_idempotency"
  ON core.rj_twenty_salesforce_core_f08_state_f08 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f08_tenant_status"
  ON core.rj_twenty_salesforce_core_f08_state_f08 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_reliability_incidents_f09 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f09_tenant_idempotency"
  ON core.rj_twenty_salesforce_reliability_incidents_f09 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f09_tenant_status"
  ON core.rj_twenty_salesforce_reliability_incidents_f09 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_ai_routing_traces_f10 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f10_tenant_idempotency"
  ON core.rj_twenty_salesforce_ai_routing_traces_f10 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f10_tenant_status"
  ON core.rj_twenty_salesforce_ai_routing_traces_f10 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch2_usage_ledger (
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
CREATE INDEX IF NOT EXISTS "IDX_r26_b2_ledger_tenant_feature"
  ON core.rj_twenty_salesforce_batch2_usage_ledger (tenant_id, feature_code);
CREATE INDEX IF NOT EXISTS "IDX_r26_b2_ledger_resource"
  ON core.rj_twenty_salesforce_batch2_usage_ledger (tenant_id, resource_id);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch2_checkpoints (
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
CREATE INDEX IF NOT EXISTS "IDX_r26_b2_ckpt_tenant_parent"
  ON core.rj_twenty_salesforce_batch2_checkpoints (tenant_id, parent_state_id);
