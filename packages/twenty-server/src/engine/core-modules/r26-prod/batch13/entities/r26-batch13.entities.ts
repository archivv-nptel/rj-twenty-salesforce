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

export type R26Batch13FeatureCode =
  | 'R26-F61'
  | 'R26-F62'
  | 'R26-F63'
  | 'R26-F64'
  | 'R26-F65';

abstract class R26Batch13BaseStateEntity implements R26StateRow {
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
  name: 'rj_twenty_salesforce_multi_touch_attribution_f61',
  schema: 'core',
})
@Index('IDX_GIN__MULTI_TOUCH_ATTRIBUTION_F61', { synchronize: false })
@Index('IDX_R26_F61_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F61_TENANT_STATUS', ['tenantId', 'status'])
export class R26F61MultiTouchAttributionStateEntity extends R26Batch13BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_buying_intent_feed_f62',
  schema: 'core',
})
@Index('IDX_GIN_FORCE_BUYING_INTENT_FEED_F62', { synchronize: false })
@Index('IDX_R26_F62_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F62_TENANT_STATUS', ['tenantId', 'status'])
export class R26F62BuyingIntentFeedStateEntity extends R26Batch13BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_outbound_ab_testing_f63',
  schema: 'core',
})
@Index('IDX_GIN_ORCE_OUTBOUND_AB_TESTING_F63', { synchronize: false })
@Index('IDX_R26_F63_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F63_TENANT_STATUS', ['tenantId', 'status'])
export class R26F63OutboundAbTestingStateEntity extends R26Batch13BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_account_hierarchy_whitespace_f64',
  schema: 'core',
})
@Index('IDX_GIN_UNT_HIERARCHY_WHITESPACE_F64', { synchronize: false })
@Index('IDX_R26_F64_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F64_TENANT_STATUS', ['tenantId', 'status'])
export class R26F64AccountHierarchyWhitespaceStateEntity extends R26Batch13BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_support_health_sidebar_f65',
  schema: 'core',
})
@Index('IDX_GIN_E_SUPPORT_HEALTH_SIDEBAR_F65', { synchronize: false })
@Index('IDX_R26_F65_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F65_TENANT_STATUS', ['tenantId', 'status'])
export class R26F65SupportHealthSidebarStateEntity extends R26Batch13BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_batch13_usage_ledger',
  schema: 'core',
})
@Index('IDX_R26_B13_LEDGER_TENANT_FEATURE', ['tenantId', 'featureCode'])
export class R26Batch13UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch13FeatureCode;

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
  name: 'rj_twenty_salesforce_batch13_checkpoints',
  schema: 'core',
})
@Index('IDX_R26_B13_CKPT_TENANT_PARENT', [
  'tenantId',
  'featureCode',
  'parentStateId',
])
export class R26Batch13CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch13FeatureCode;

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

export const R26_BATCH13_ENTITIES = [
  R26F61MultiTouchAttributionStateEntity,
  R26F62BuyingIntentFeedStateEntity,
  R26F63OutboundAbTestingStateEntity,
  R26F64AccountHierarchyWhitespaceStateEntity,
  R26F65SupportHealthSidebarStateEntity,
  R26Batch13UsageLedgerEntity,
  R26Batch13CheckpointEntity,
] as const;
