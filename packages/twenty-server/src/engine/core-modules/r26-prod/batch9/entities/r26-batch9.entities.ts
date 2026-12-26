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

export type R26Batch9FeatureCode =
  | 'R26-F41'
  | 'R26-F42'
  | 'R26-F43'
  | 'R26-F44'
  | 'R26-F45';

abstract class R26Batch9BaseStateEntity implements R26StateRow {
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
  name: 'rj_twenty_salesforce_polymorphic_object_rollups_f41',
  schema: 'core',
})
@Index('IDX_GIN_LYMORPHIC_OBJECT_ROLLUPS_F41', { synchronize: false })
@Index('IDX_R26_F41_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F41_TENANT_STATUS', ['tenantId', 'status'])
export class R26F41PolymorphicObjectRollupStateEntity extends R26Batch9BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_formula_dag_fields_f42',
  schema: 'core',
})
@Index('IDX_GIN_FORCE_FORMULA_DAG_FIELDS_F42', { synchronize: false })
@Index('IDX_R26_F42_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F42_TENANT_STATUS', ['tenantId', 'status'])
export class R26F42FormulaDagFieldStateEntity extends R26Batch9BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_bitemporal_record_history_f43',
  schema: 'core',
})
@Index('IDX_GIN_ITEMPORAL_RECORD_HISTORY_F43', { synchronize: false })
@Index('IDX_R26_F43_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F43_TENANT_STATUS', ['tenantId', 'status'])
export class R26F43BitemporalRecordHistoryStateEntity extends R26Batch9BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_sandbox_schema_promotions_f44',
  schema: 'core',
})
@Index('IDX_GIN_ANDBOX_SCHEMA_PROMOTIONS_F44', { synchronize: false })
@Index('IDX_R26_F44_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F44_TENANT_STATUS', ['tenantId', 'status'])
export class R26F44SandboxSchemaPromotionStateEntity extends R26Batch9BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_hierarchical_forecasts_f45',
  schema: 'core',
})
@Index('IDX_GIN_E_HIERARCHICAL_FORECASTS_F45', { synchronize: false })
@Index('IDX_R26_F45_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F45_TENANT_STATUS', ['tenantId', 'status'])
export class R26F45HierarchicalForecastStateEntity extends R26Batch9BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_batch9_usage_ledger',
  schema: 'core',
})
@Index('IDX_R26_B9_LEDGER_TENANT_FEATURE', ['tenantId', 'featureCode'])
export class R26Batch9UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch9FeatureCode;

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
  name: 'rj_twenty_salesforce_batch9_checkpoints',
  schema: 'core',
})
@Index('IDX_R26_B9_CKPT_TENANT_PARENT', [
  'tenantId',
  'featureCode',
  'parentStateId',
])
export class R26Batch9CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch9FeatureCode;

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
