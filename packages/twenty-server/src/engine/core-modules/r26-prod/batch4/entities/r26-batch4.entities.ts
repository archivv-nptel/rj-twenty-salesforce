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

export type R26Batch4FeatureCode =
  | 'R26-F16'
  | 'R26-F17'
  | 'R26-F18'
  | 'R26-F19'
  | 'R26-F20';

abstract class BaseR26Batch4StateEntity implements R26StateRow {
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

@Entity({
  name: 'rj_twenty_salesforce_api_key_grants_f16',
  schema: 'core',
})
@Index('IDX_GIN_ALESFORCE_API_KEY_GRANTS_F16', { synchronize: false })
@Index('IDX_r26_f16_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f16_tenant_status', ['tenantId', 'status'])
export class R26F16ApiKeyGrantStateEntity extends BaseR26Batch4StateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_storage_partition_catalog_f17',
  schema: 'core',
})
@Index('IDX_GIN_TORAGE_PARTITION_CATALOG_F17', { synchronize: false })
@Index('IDX_r26_f17_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f17_tenant_status', ['tenantId', 'status'])
export class R26F17StoragePartitionCatalogStateEntity extends BaseR26Batch4StateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_security_audit_ledger_f18',
  schema: 'core',
})
@Index('IDX_GIN_CE_SECURITY_AUDIT_LEDGER_F18', { synchronize: false })
@Index('IDX_r26_f18_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f18_tenant_status', ['tenantId', 'status'])
export class R26F18SecurityAuditLedgerStateEntity extends BaseR26Batch4StateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_onboarding_progress_f19',
  schema: 'core',
})
@Index('IDX_GIN_ORCE_ONBOARDING_PROGRESS_F19', { synchronize: false })
@Index('IDX_r26_f19_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f19_tenant_status', ['tenantId', 'status'])
export class R26F19OnboardingProgressStateEntity extends BaseR26Batch4StateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_billing_entitlements_f20',
  schema: 'core',
})
@Index('IDX_GIN_RCE_BILLING_ENTITLEMENTS_F20', { synchronize: false })
@Index('IDX_r26_f20_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f20_tenant_status', ['tenantId', 'status'])
export class R26F20BillingEntitlementStateEntity extends BaseR26Batch4StateEntity {}

@Entity({ name: 'rj_twenty_salesforce_batch4_usage_ledger', schema: 'core' })
@Index('IDX_r26_b4_ledger_tenant_feature', ['tenantId', 'featureCode'])
@Index('IDX_r26_b4_ledger_resource', ['tenantId', 'resourceId'])
export class R26Batch4UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch4FeatureCode;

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

@Entity({ name: 'rj_twenty_salesforce_batch4_checkpoints', schema: 'core' })
@Index('IDX_r26_b4_ckpt_tenant_parent', ['tenantId', 'parentStateId'])
export class R26Batch4CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch4FeatureCode;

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

export const R26_BATCH4_ENTITIES = [
  R26F16ApiKeyGrantStateEntity,
  R26F17StoragePartitionCatalogStateEntity,
  R26F18SecurityAuditLedgerStateEntity,
  R26F19OnboardingProgressStateEntity,
  R26F20BillingEntitlementStateEntity,
  R26Batch4UsageLedgerEntity,
  R26Batch4CheckpointEntity,
] as const;
