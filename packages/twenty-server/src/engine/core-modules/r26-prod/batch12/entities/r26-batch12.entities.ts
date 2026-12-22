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

export type R26Batch12FeatureCode =
  | 'R26-F56'
  | 'R26-F57'
  | 'R26-F58'
  | 'R26-F59'
  | 'R26-F60';

abstract class R26Batch12BaseStateEntity implements R26StateRow {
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
  name: 'rj_twenty_salesforce_deal_desk_approval_f56',
  schema: 'core',
})
@Index('IDX_GIN_FORCE_DEAL_DESK_APPROVAL_F56', { synchronize: false })
@Index('IDX_R26_F56_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F56_TENANT_STATUS', ['tenantId', 'status'])
export class R26F56DealDeskApprovalStateEntity extends R26Batch12BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_quote_esign_invoice_f57',
  schema: 'core',
})
@Index('IDX_GIN_ORCE_QUOTE_ESIGN_INVOICE_F57', { synchronize: false })
@Index('IDX_R26_F57_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F57_TENANT_STATUS', ['tenantId', 'status'])
export class R26F57QuoteEsignInvoiceStateEntity extends R26Batch12BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_usage_tier_estimator_f58',
  schema: 'core',
})
@Index('IDX_GIN_RCE_USAGE_TIER_ESTIMATOR_F58', { synchronize: false })
@Index('IDX_R26_F58_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F58_TENANT_STATUS', ['tenantId', 'status'])
export class R26F58UsageTierEstimatorStateEntity extends R26Batch12BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_native_sales_sequences_f59',
  schema: 'core',
})
@Index('IDX_GIN_E_NATIVE_SALES_SEQUENCES_F59', { synchronize: false })
@Index('IDX_R26_F59_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F59_TENANT_STATUS', ['tenantId', 'status'])
export class R26F59NativeSalesSequencesStateEntity extends R26Batch12BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_speed_to_lead_router_f60',
  schema: 'core',
})
@Index('IDX_GIN_RCE_SPEED_TO_LEAD_ROUTER_F60', { synchronize: false })
@Index('IDX_R26_F60_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F60_TENANT_STATUS', ['tenantId', 'status'])
export class R26F60SpeedToLeadRouterStateEntity extends R26Batch12BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_batch12_usage_ledger',
  schema: 'core',
})
@Index('IDX_R26_B12_LEDGER_TENANT_FEATURE', ['tenantId', 'featureCode'])
export class R26Batch12UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch12FeatureCode;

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
  name: 'rj_twenty_salesforce_batch12_checkpoints',
  schema: 'core',
})
@Index('IDX_R26_B12_CKPT_TENANT_PARENT', [
  'tenantId',
  'featureCode',
  'parentStateId',
])
export class R26Batch12CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch12FeatureCode;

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

export const R26_BATCH12_ENTITIES = [
  R26F56DealDeskApprovalStateEntity,
  R26F57QuoteEsignInvoiceStateEntity,
  R26F58UsageTierEstimatorStateEntity,
  R26F59NativeSalesSequencesStateEntity,
  R26F60SpeedToLeadRouterStateEntity,
  R26Batch12UsageLedgerEntity,
  R26Batch12CheckpointEntity,
] as const;
