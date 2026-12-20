CREATE SCHEMA IF NOT EXISTS core;

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_buyer_committee_graph_f51 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F51_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_buyer_committee_graph_f51 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F51_TENANT_STATUS"
  ON core.rj_twenty_salesforce_buyer_committee_graph_f51 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_mutual_action_plan_f52 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F52_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_mutual_action_plan_f52 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F52_TENANT_STATUS"
  ON core.rj_twenty_salesforce_mutual_action_plan_f52 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_competitive_win_loss_f53 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F53_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_competitive_win_loss_f53 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F53_TENANT_STATUS"
  ON core.rj_twenty_salesforce_competitive_win_loss_f53 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_relationship_decay_scorer_f54 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F54_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_relationship_decay_scorer_f54 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F54_TENANT_STATUS"
  ON core.rj_twenty_salesforce_relationship_decay_scorer_f54 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_cpq_quote_pricer_f55 (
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
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_R26_F55_TENANT_IDEMPOTENCY"
  ON core.rj_twenty_salesforce_cpq_quote_pricer_f55 (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS "IDX_R26_F55_TENANT_STATUS"
  ON core.rj_twenty_salesforce_cpq_quote_pricer_f55 (tenant_id, status);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch11_usage_ledger (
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
CREATE INDEX IF NOT EXISTS "IDX_R26_B11_LEDGER_TENANT_FEATURE"
  ON core.rj_twenty_salesforce_batch11_usage_ledger (tenant_id, feature_code);

CREATE TABLE IF NOT EXISTS core.rj_twenty_salesforce_batch11_checkpoints (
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
CREATE INDEX IF NOT EXISTS "IDX_R26_B11_CKPT_TENANT_PARENT"
  ON core.rj_twenty_salesforce_batch11_checkpoints (tenant_id, feature_code, parent_state_id);
