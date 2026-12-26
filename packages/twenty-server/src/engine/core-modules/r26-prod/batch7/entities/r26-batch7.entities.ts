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

export type R26Batch7FeatureCode =
  | 'R26-F31'
  | 'R26-F32'
  | 'R26-F33'
  | 'R26-F34'
  | 'R26-F35';

abstract class R26Batch7BaseStateEntity implements R26StateRow {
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
  name: 'rj_twenty_salesforce_deployment_release_meta_f31',
  schema: 'core',
})
@Index('IDX_GIN__DEPLOYMENT_RELEASE_META_F31', { synchronize: false })
@Index('IDX_R26_F31_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F31_TENANT_STATUS', ['tenantId', 'status'])
export class R26F31DeploymentReleaseMetaStateEntity extends R26Batch7BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_installed_extensions_f32',
  schema: 'core',
})
@Index('IDX_GIN_RCE_INSTALLED_EXTENSIONS_F32', { synchronize: false })
@Index('IDX_R26_F32_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F32_TENANT_STATUS', ['tenantId', 'status'])
export class R26F32InstalledExtensionStateEntity extends R26Batch7BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_i18n_override_bundles_f33',
  schema: 'core',
})
@Index('IDX_GIN_CE_I18N_OVERRIDE_BUNDLES_F33', { synchronize: false })
@Index('IDX_R26_F33_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F33_TENANT_STATUS', ['tenantId', 'status'])
export class R26F33I18nOverrideBundleStateEntity extends R26Batch7BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_mobile_sync_cursors_f34',
  schema: 'core',
})
@Index('IDX_GIN_ORCE_MOBILE_SYNC_CURSORS_F34', { synchronize: false })
@Index('IDX_R26_F34_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F34_TENANT_STATUS', ['tenantId', 'status'])
export class R26F34MobileSyncCursorStateEntity extends R26Batch7BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_autonomous_agent_runs_f35',
  schema: 'core',
})
@Index('IDX_GIN_CE_AUTONOMOUS_AGENT_RUNS_F35', { synchronize: false })
@Index('IDX_R26_F35_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F35_TENANT_STATUS', ['tenantId', 'status'])
export class R26F35AutonomousAgentRunStateEntity extends R26Batch7BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_batch7_usage_ledger',
  schema: 'core',
})
@Index('IDX_R26_B7_LEDGER_TENANT_FEATURE', ['tenantId', 'featureCode'])
export class R26Batch7UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch7FeatureCode;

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
  name: 'rj_twenty_salesforce_batch7_checkpoints',
  schema: 'core',
})
@Index('IDX_R26_B7_CKPT_TENANT_PARENT', [
  'tenantId',
  'featureCode',
  'parentStateId',
])
export class R26Batch7CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch7FeatureCode;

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
