-- Batch 4 (R26-F16..R26-F20) idempotent PostgreSQL migration
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS core;

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_api_key_grants_f16 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  idempotency_key varchar(256) NOT NULL,
  status varchar(32) NOT NULL DEFAULT 'ACTIVE',
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum varchar(128) NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_by varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f16_tenant_idempotency"
  ON core.rj_twenty_salesforce_api_key_grants_f16 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f16_tenant_status"
  ON core.rj_twenty_salesforce_api_key_grants_f16 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_storage_partition_catalog_f17 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  idempotency_key varchar(256) NOT NULL,
  status varchar(32) NOT NULL DEFAULT 'ACTIVE',
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum varchar(128) NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_by varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f17_tenant_idempotency"
  ON core.rj_twenty_salesforce_storage_partition_catalog_f17 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f17_tenant_status"
  ON core.rj_twenty_salesforce_storage_partition_catalog_f17 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_security_audit_ledger_f18 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  idempotency_key varchar(256) NOT NULL,
  status varchar(32) NOT NULL DEFAULT 'ACTIVE',
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum varchar(128) NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_by varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f18_tenant_idempotency"
  ON core.rj_twenty_salesforce_security_audit_ledger_f18 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f18_tenant_status"
  ON core.rj_twenty_salesforce_security_audit_ledger_f18 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_onboarding_progress_f19 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  idempotency_key varchar(256) NOT NULL,
  status varchar(32) NOT NULL DEFAULT 'ACTIVE',
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum varchar(128) NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_by varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f19_tenant_idempotency"
  ON core.rj_twenty_salesforce_onboarding_progress_f19 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f19_tenant_status"
  ON core.rj_twenty_salesforce_onboarding_progress_f19 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_billing_entitlements_f20 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  idempotency_key varchar(256) NOT NULL,
  status varchar(32) NOT NULL DEFAULT 'ACTIVE',
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum varchar(128) NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_by varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f20_tenant_idempotency"
  ON core.rj_twenty_salesforce_billing_entitlements_f20 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f20_tenant_status"
  ON core.rj_twenty_salesforce_billing_entitlements_f20 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch4_usage_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  feature_code varchar(16) NOT NULL,
  resource_id uuid NOT NULL,
  action varchar(32) NOT NULL,
  units_consumed int NOT NULL DEFAULT 1,
  actor_id varchar(128) NOT NULL,
  audit_checksum varchar(128) NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "IDX_r26_b4_ledger_tenant_feature"
  ON core.rj_twenty_salesforce_batch4_usage_ledger (tenant_id, feature_code);
CREATE INDEX IF NOT EXISTS "IDX_r26_b4_ledger_resource"
  ON core.rj_twenty_salesforce_batch4_usage_ledger (tenant_id, resource_id);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch4_checkpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id varchar(128) NOT NULL,
  feature_code varchar(16) NOT NULL,
  parent_state_id uuid NOT NULL,
  sequence_no int NOT NULL DEFAULT 1,
  stage varchar(64) NOT NULL,
  digest_sha256 varchar(128) NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "IDX_r26_b4_ckpt_tenant_parent"
  ON core.rj_twenty_salesforce_batch4_checkpoints (tenant_id, parent_state_id);
