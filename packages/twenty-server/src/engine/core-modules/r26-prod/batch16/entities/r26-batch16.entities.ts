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

export type R26Batch16FeatureCode =
  | 'R26-F76'
  | 'R26-F77'
  | 'R26-F78'
  | 'R26-F79'
  | 'R26-F80';

abstract class R26Batch16BaseStateEntity implements R26StateRow {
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
  name: 'rj_twenty_salesforce_mobile_field_sales_companion_f76',
  schema: 'core',
})
@Index('IDX_R26_F76_PAYLOAD_GIN', { synchronize: false })
@Index('IDX_R26_F76_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F76_TENANT_STATUS', ['tenantId', 'status'])
export class R26F76MobileFieldSalesCompanionStateEntity extends R26Batch16BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_high_scale_partitioned_postgres_f77',
  schema: 'core',
})
@Index('IDX_R26_F77_PAYLOAD_GIN', { synchronize: false })
@Index('IDX_R26_F77_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F77_TENANT_STATUS', ['tenantId', 'status'])
export class R26F77HighScalePartitionedPostgresStateEntity extends R26Batch16BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_ai_revops_pipeline_hygiene_bot_f78',
  schema: 'core',
})
@Index('IDX_R26_F78_PAYLOAD_GIN', { synchronize: false })
@Index('IDX_R26_F78_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F78_TENANT_STATUS', ['tenantId', 'status'])
export class R26F78AiRevopsPipelineHygieneBotStateEntity extends R26Batch16BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_open_weight_ai_model_research_f79',
  schema: 'core',
})
@Index('IDX_R26_F79_PAYLOAD_GIN', { synchronize: false })
@Index('IDX_R26_F79_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F79_TENANT_STATUS', ['tenantId', 'status'])
export class R26F79OpenWeightAiModelResearchStateEntity extends R26Batch16BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_autonomous_nl_ai_execution_f80',
  schema: 'core',
})
@Index('IDX_R26_F80_PAYLOAD_GIN', { synchronize: false })
@Index('IDX_R26_F80_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F80_TENANT_STATUS', ['tenantId', 'status'])
export class R26F80AutonomousNlAiExecutionStateEntity extends R26Batch16BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_batch16_usage_ledger',
  schema: 'core',
})
@Index('IDX_R26_B16_LEDGER_TENANT_FEATURE', ['tenantId', 'featureCode'])
export class R26Batch16UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch16FeatureCode;

  @Column({ name: 'resource_id', type: 'varchar', length: 128 })
  resourceId!: string;

  @Column({ type: 'varchar', length: 32 })
  operation!: 'CREATE' | 'UPDATE' | 'DELETE';

  @Column({ name: 'units_consumed', type: 'integer', default: 1 })
  unitsConsumed!: number;

  @Column({ name: 'actor_id', type: 'varchar', length: 128 })
  actorId!: string;

  @Column({ name: 'entry_checksum', type: 'varchar', length: 128 })
  entryChecksum!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({
  name: 'rj_twenty_salesforce_batch16_checkpoints',
  schema: 'core',
})
@Index('IDX_R26_B16_CKPT_TENANT_RESOURCE', [
  'tenantId',
  'featureCode',
  'resourceId',
])
export class R26Batch16CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch16FeatureCode;

  @Column({ name: 'resource_id', type: 'varchar', length: 128 })
  resourceId!: string;

  @Column({ name: 'sequence_no', type: 'integer', default: 1 })
  sequenceNo!: number;

  @Column({ type: 'varchar', length: 64 })
  stage!: string;

  @Column({ name: 'digest_sha256', type: 'varchar', length: 128 })
  digestSha256!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export const R26_BATCH16_ENTITIES = [
  R26F76MobileFieldSalesCompanionStateEntity,
  R26F77HighScalePartitionedPostgresStateEntity,
  R26F78AiRevopsPipelineHygieneBotStateEntity,
  R26F79OpenWeightAiModelResearchStateEntity,
  R26F80AutonomousNlAiExecutionStateEntity,
  R26Batch16UsageLedgerEntity,
  R26Batch16CheckpointEntity,
] as const;
