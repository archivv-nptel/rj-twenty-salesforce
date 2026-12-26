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

export type R26Batch11FeatureCode =
  | 'R26-F51'
  | 'R26-F52'
  | 'R26-F53'
  | 'R26-F54'
  | 'R26-F55';

abstract class R26Batch11BaseStateEntity implements R26StateRow {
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
  name: 'rj_twenty_salesforce_buyer_committee_graph_f51',
  schema: 'core',
})
@Index('IDX_GIN_CE_BUYER_COMMITTEE_GRAPH_F51', { synchronize: false })
@Index('IDX_R26_F51_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F51_TENANT_STATUS', ['tenantId', 'status'])
export class R26F51BuyerCommitteeGraphStateEntity extends R26Batch11BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_mutual_action_plan_f52',
  schema: 'core',
})
@Index('IDX_GIN_FORCE_MUTUAL_ACTION_PLAN_F52', { synchronize: false })
@Index('IDX_R26_F52_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F52_TENANT_STATUS', ['tenantId', 'status'])
export class R26F52MutualActionPlanStateEntity extends R26Batch11BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_competitive_win_loss_f53',
  schema: 'core',
})
@Index('IDX_GIN_RCE_COMPETITIVE_WIN_LOSS_F53', { synchronize: false })
@Index('IDX_R26_F53_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F53_TENANT_STATUS', ['tenantId', 'status'])
export class R26F53CompetitiveWinLossStateEntity extends R26Batch11BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_relationship_decay_scorer_f54',
  schema: 'core',
})
@Index('IDX_GIN_ELATIONSHIP_DECAY_SCORER_F54', { synchronize: false })
@Index('IDX_R26_F54_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F54_TENANT_STATUS', ['tenantId', 'status'])
export class R26F54RelationshipDecayScorerStateEntity extends R26Batch11BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_cpq_quote_pricer_f55',
  schema: 'core',
})
@Index('IDX_GIN_ESFORCE_CPQ_QUOTE_PRICER_F55', { synchronize: false })
@Index('IDX_R26_F55_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F55_TENANT_STATUS', ['tenantId', 'status'])
export class R26F55CpqQuotePricerStateEntity extends R26Batch11BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_batch11_usage_ledger',
  schema: 'core',
})
@Index('IDX_R26_B11_LEDGER_TENANT_FEATURE', ['tenantId', 'featureCode'])
export class R26Batch11UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch11FeatureCode;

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
  name: 'rj_twenty_salesforce_batch11_checkpoints',
  schema: 'core',
})
@Index('IDX_R26_B11_CKPT_TENANT_PARENT', [
  'tenantId',
  'featureCode',
  'parentStateId',
])
export class R26Batch11CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch11FeatureCode;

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
