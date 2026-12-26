-- Batch 5 (R26-F21..R26-F25) idempotent PostgreSQL migration
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS core;

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_perf_benchmark_runs_f21 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f21_tenant_idempotency"
  ON core.rj_twenty_salesforce_perf_benchmark_runs_f21 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f21_tenant_status"
  ON core.rj_twenty_salesforce_perf_benchmark_runs_f21 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_collab_crdt_snapshots_f22 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f22_tenant_idempotency"
  ON core.rj_twenty_salesforce_collab_crdt_snapshots_f22 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f22_tenant_status"
  ON core.rj_twenty_salesforce_collab_crdt_snapshots_f22 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_report_schedules_f23 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f23_tenant_idempotency"
  ON core.rj_twenty_salesforce_report_schedules_f23 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f23_tenant_status"
  ON core.rj_twenty_salesforce_report_schedules_f23 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_document_export_jobs_f24 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f24_tenant_idempotency"
  ON core.rj_twenty_salesforce_document_export_jobs_f24 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f24_tenant_status"
  ON core.rj_twenty_salesforce_document_export_jobs_f24 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_experiment_assignments_f25 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_r26_f25_tenant_idempotency"
  ON core.rj_twenty_salesforce_experiment_assignments_f25 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_r26_f25_tenant_status"
  ON core.rj_twenty_salesforce_experiment_assignments_f25 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch5_usage_ledger (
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
CREATE INDEX IF NOT EXISTS "IDX_r26_b5_ledger_tenant_feature"
  ON core.rj_twenty_salesforce_batch5_usage_ledger (tenant_id, feature_code);
CREATE INDEX IF NOT EXISTS "IDX_r26_b5_ledger_resource"
  ON core.rj_twenty_salesforce_batch5_usage_ledger (tenant_id, resource_id);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch5_checkpoints (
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
CREATE INDEX IF NOT EXISTS "IDX_r26_b5_ckpt_tenant_parent"
  ON core.rj_twenty_salesforce_batch5_checkpoints (tenant_id, parent_state_id);
