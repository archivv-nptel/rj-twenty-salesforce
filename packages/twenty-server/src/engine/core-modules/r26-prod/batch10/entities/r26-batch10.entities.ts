import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';

export type R26Batch10FeatureCode =
  | 'R26-F46'
  | 'R26-F47'
  | 'R26-F48'
  | 'R26-F49'
  | 'R26-F50';

abstract class R26Batch10BaseStateEntity implements R26StateRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'idempotency_key', type: 'varchar', length: 256 })
  idempotencyKey!: string;

  @Column({ type: 'varchar', length: 32, default: 'ACTIVE' })
  status!: R26StateStatus;

  @Column({ name: 'payload_json', type: 'jsonb', default: {} })
  payloadJson!: Record<string, unknown>;

  @Column({ name: 'audit_checksum', type: 'varchar', length: 128 })
  auditChecksum!: string;

  @Column({ name: 'created_by', type: 'varchar', length: 128 })
  createdBy!: string;

  @VersionColumn({ default: 1 })
  version!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({
  name: 'rj_twenty_salesforce_territory_quota_ledger_f46',
  schema: 'core',
})
@Index('IDX_GIN_E_TERRITORY_QUOTA_LEDGER_F46', { synchronize: false })
@Index('IDX_R26_F46_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F46_TENANT_STATUS', ['tenantId', 'status'])
export class R26F46TerritoryQuotaLedgerStateEntity extends R26Batch10BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_fx_split_credit_f47',
  schema: 'core',
})
@Index('IDX_GIN_LESFORCE_FX_SPLIT_CREDIT_F47', { synchronize: false })
@Index('IDX_R26_F47_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F47_TENANT_STATUS', ['tenantId', 'status'])
export class R26F47FxSplitCreditStateEntity extends R26Batch10BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_pipeline_slippage_waterfall_f48',
  schema: 'core',
})
@Index('IDX_GIN_ELINE_SLIPPAGE_WATERFALL_F48', { synchronize: false })
@Index('IDX_R26_F48_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F48_TENANT_STATUS', ['tenantId', 'status'])
export class R26F48PipelineSlippageWaterfallStateEntity extends R26Batch10BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_renewal_cohort_engine_f49',
  schema: 'core',
})
@Index('IDX_GIN_CE_RENEWAL_COHORT_ENGINE_F49', { synchronize: false })
@Index('IDX_R26_F49_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F49_TENANT_STATUS', ['tenantId', 'status'])
export class R26F49RenewalCohortEngineStateEntity extends R26Batch10BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_call_meddpicc_populator_f50',
  schema: 'core',
})
@Index('IDX_GIN__CALL_MEDDPICC_POPULATOR_F50', { synchronize: false })
@Index('IDX_R26_F50_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F50_TENANT_STATUS', ['tenantId', 'status'])
export class R26F50CallMeddpiccPopulatorStateEntity extends R26Batch10BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_batch10_usage_ledger',
  schema: 'core',
})
@Index('IDX_R26_B10_LEDGER_TENANT_FEATURE', ['tenantId', 'featureCode'])
export class R26Batch10UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch10FeatureCode;

  @Column({ name: 'resource_id', type: 'varchar', length: 128 })
  resourceId!: string;

  @Column({ type: 'varchar', length: 32 })
  action!: 'CREATE' | 'UPDATE' | 'DELETE';

  @Column({ name: 'units_consumed', type: 'integer', default: 1 })
  unitsConsumed!: number;

  @Column({ name: 'actor_id', type: 'varchar', length: 128 })
  actorId!: string;

  @Column({ name: 'audit_checksum', type: 'varchar', length: 128 })
  auditChecksum!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({
  name: 'rj_twenty_salesforce_batch10_checkpoints',
  schema: 'core',
})
@Index('IDX_R26_B10_CKPT_TENANT_PARENT', [
  'tenantId',
  'featureCode',
  'parentStateId',
])
export class R26Batch10CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch10FeatureCode;

  @Column({ name: 'parent_state_id', type: 'varchar', length: 128 })
  parentStateId!: string;

  @Column({ name: 'sequence_no', type: 'integer', default: 1 })
  sequenceNo!: number;

  @Column({ type: 'varchar', length: 64 })
  stage!: string;

  @Column({ name: 'digest_sha256', type: 'varchar', length: 128 })
  digestSha256!: string;

  @Column({
    name: 'metadata_json',
    type: 'jsonb',
    default: {},
  })
  metadataJson!: Record<string, unknown>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
