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

export type R26Batch2FeatureCode =
  | 'R26-F06'
  | 'R26-F07'
  | 'R26-F08'
  | 'R26-F09'
  | 'R26-F10';

abstract class BaseR26Batch2StateEntity implements R26StateRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'idempotency_key', type: 'varchar', length: 256 })
  idempotencyKey!: string;

  @Column({ name: 'status', type: 'varchar', length: 32, default: 'ACTIVE' })
  status!: R26StateStatus;

  @Column({ name: 'payload_json', type: 'jsonb', default: {} })
  payloadJson!: Record<string, unknown>;

  @Column({ name: 'audit_checksum', type: 'varchar', length: 128 })
  auditChecksum!: string;

  @VersionColumn({ name: 'version', type: 'int', default: 1 })
  version!: number;

  @Column({ name: 'created_by', type: 'varchar', length: 128 })
  createdBy!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'rj_twenty_salesforce_core_f06_state_f06', schema: 'core' })
@Index('IDX_GIN_ALESFORCE_CORE_F06_STATE_F06', { synchronize: false })
@Index('IDX_r26_f06_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f06_tenant_status', ['tenantId', 'status'])
export class R26F06HybridSearchStateEntity extends BaseR26Batch2StateEntity {}

@Entity({ name: 'rj_twenty_salesforce_core_f07_state_f07', schema: 'core' })
@Index('IDX_GIN_ALESFORCE_CORE_F07_STATE_F07', { synchronize: false })
@Index('IDX_r26_f07_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f07_tenant_status', ['tenantId', 'status'])
export class R26F07WebRtcDialerStateEntity extends BaseR26Batch2StateEntity {}

@Entity({ name: 'rj_twenty_salesforce_core_f08_state_f08', schema: 'core' })
@Index('IDX_GIN_ALESFORCE_CORE_F08_STATE_F08', { synchronize: false })
@Index('IDX_r26_f08_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f08_tenant_status', ['tenantId', 'status'])
export class R26F08CrmMigratorStateEntity extends BaseR26Batch2StateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_reliability_incidents_f09',
  schema: 'core',
})
@Index('IDX_GIN_CE_RELIABILITY_INCIDENTS_F09', { synchronize: false })
@Index('IDX_r26_f09_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f09_tenant_status', ['tenantId', 'status'])
export class R26F09RebacIsolationStateEntity extends BaseR26Batch2StateEntity {}

@Entity({ name: 'rj_twenty_salesforce_ai_routing_traces_f10', schema: 'core' })
@Index('IDX_GIN_SFORCE_AI_ROUTING_TRACES_F10', { synchronize: false })
@Index('IDX_r26_f10_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f10_tenant_status', ['tenantId', 'status'])
export class R26F10AiRouterDlpStateEntity extends BaseR26Batch2StateEntity {}

@Entity({ name: 'rj_twenty_salesforce_batch2_usage_ledger', schema: 'core' })
@Index('IDX_r26_b2_ledger_tenant_feature', ['tenantId', 'featureCode'])
@Index('IDX_r26_b2_ledger_resource', ['tenantId', 'resourceId'])
export class R26Batch2UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch2FeatureCode;

  @Column({ name: 'resource_id', type: 'uuid' })
  resourceId!: string;

  @Column({ name: 'action', type: 'varchar', length: 32 })
  action!: 'CREATE' | 'UPDATE' | 'EXECUTE' | 'DELETE';

  @Column({ name: 'units_consumed', type: 'int', default: 1 })
  unitsConsumed!: number;

  @Column({ name: 'actor_id', type: 'varchar', length: 128 })
  actorId!: string;

  @Column({ name: 'audit_checksum', type: 'varchar', length: 128 })
  auditChecksum!: string;

  @CreateDateColumn({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt!: Date;
}

@Entity({ name: 'rj_twenty_salesforce_batch2_checkpoints', schema: 'core' })
@Index('IDX_r26_b2_ckpt_tenant_parent', ['tenantId', 'parentStateId'])
export class R26Batch2CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch2FeatureCode;

  @Column({ name: 'parent_state_id', type: 'uuid' })
  parentStateId!: string;

  @Column({ name: 'sequence_no', type: 'int', default: 1 })
  sequenceNo!: number;

  @Column({ name: 'stage', type: 'varchar', length: 64 })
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

export const R26_BATCH2_ENTITIES = [
  R26F06HybridSearchStateEntity,
  R26F07WebRtcDialerStateEntity,
  R26F08CrmMigratorStateEntity,
  R26F09RebacIsolationStateEntity,
  R26F10AiRouterDlpStateEntity,
  R26Batch2UsageLedgerEntity,
  R26Batch2CheckpointEntity,
] as const;
