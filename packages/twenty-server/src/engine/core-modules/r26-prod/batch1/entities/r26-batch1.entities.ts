import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

export type R26FeatureCode =
  | 'R26-F01'
  | 'R26-F02'
  | 'R26-F03'
  | 'R26-F04'
  | 'R26-F05';

export type R26StateStatus =
  | 'PENDING'
  | 'ACTIVE'
  | 'DEGRADED'
  | 'COMPLETED'
  | 'FAILED';

export interface R26StateRow {
  id: string;
  tenantId: string;
  idempotencyKey: string;
  status: R26StateStatus;
  payloadJson: Record<string, unknown>;
  auditChecksum: string;
  version: number;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

abstract class BaseR26FeatureStateEntity implements R26StateRow {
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

@Entity({ name: 'rj_twenty_salesforce_core_f01_state_f01', schema: 'core' })
@Index('IDX_GIN_ALESFORCE_CORE_F01_STATE_F01', { synchronize: false })
@Index('IDX_r26_f01_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f01_tenant_status', ['tenantId', 'status'])
export class R26F01TerritoryRebacStateEntity extends BaseR26FeatureStateEntity {}

@Entity({ name: 'rj_twenty_salesforce_core_f02_state_f02', schema: 'core' })
@Index('IDX_GIN_ALESFORCE_CORE_F02_STATE_F02', { synchronize: false })
@Index('IDX_r26_f02_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f02_tenant_status', ['tenantId', 'status'])
export class R26F02DealToCashStateEntity extends BaseR26FeatureStateEntity {}

@Entity({ name: 'rj_twenty_salesforce_core_f03_state_f03', schema: 'core' })
@Index('IDX_GIN_ALESFORCE_CORE_F03_STATE_F03', { synchronize: false })
@Index('IDX_r26_f03_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f03_tenant_status', ['tenantId', 'status'])
export class R26F03AccountResearchStateEntity extends BaseR26FeatureStateEntity {}

@Entity({ name: 'rj_twenty_salesforce_core_f04_state_f04', schema: 'core' })
@Index('IDX_GIN_ALESFORCE_CORE_F04_STATE_F04', { synchronize: false })
@Index('IDX_r26_f04_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f04_tenant_status', ['tenantId', 'status'])
export class R26F04EmailEdgeSyncStateEntity extends BaseR26FeatureStateEntity {}

@Entity({ name: 'rj_twenty_salesforce_core_f05_state_f05', schema: 'core' })
@Index('IDX_GIN_ALESFORCE_CORE_F05_STATE_F05', { synchronize: false })
@Index('IDX_r26_f05_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f05_tenant_status', ['tenantId', 'status'])
export class R26F05RevenueForecastStateEntity extends BaseR26FeatureStateEntity {}

@Entity({ name: 'rj_twenty_salesforce_batch1_usage_ledger', schema: 'core' })
@Index('IDX_r26_b1_ledger_tenant_feature', ['tenantId', 'featureCode'])
@Index('IDX_r26_b1_ledger_resource', ['tenantId', 'resourceId'])
export class R26Batch1UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26FeatureCode;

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

@Entity({ name: 'rj_twenty_salesforce_batch1_checkpoints', schema: 'core' })
@Index('IDX_r26_b1_ckpt_tenant_parent', ['tenantId', 'parentStateId'])
export class R26Batch1CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26FeatureCode;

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

export const R26_BATCH1_ENTITIES = [
  R26F01TerritoryRebacStateEntity,
  R26F02DealToCashStateEntity,
  R26F03AccountResearchStateEntity,
  R26F04EmailEdgeSyncStateEntity,
  R26F05RevenueForecastStateEntity,
  R26Batch1UsageLedgerEntity,
  R26Batch1CheckpointEntity,
] as const;
