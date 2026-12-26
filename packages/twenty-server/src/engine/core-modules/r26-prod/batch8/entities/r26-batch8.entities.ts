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

export type R26Batch8FeatureCode =
  | 'R26-F36'
  | 'R26-F37'
  | 'R26-F38'
  | 'R26-F39'
  | 'R26-F40';

abstract class R26Batch8BaseStateEntity implements R26StateRow {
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
  name: 'rj_twenty_salesforce_regional_shard_directory_f36',
  schema: 'core',
})
@Index('IDX_GIN_REGIONAL_SHARD_DIRECTORY_F36', { synchronize: false })
@Index('IDX_R26_F36_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F36_TENANT_STATUS', ['tenantId', 'status'])
export class R26F36RegionalShardDirectoryStateEntity extends R26Batch8BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_ecosystem_federation_links_f37',
  schema: 'core',
})
@Index('IDX_GIN_OSYSTEM_FEDERATION_LINKS_F37', { synchronize: false })
@Index('IDX_R26_F37_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F37_TENANT_STATUS', ['tenantId', 'status'])
export class R26F37EcosystemFederationLinkStateEntity extends R26Batch8BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_web_workspace_sessions_f38',
  schema: 'core',
})
@Index('IDX_GIN_E_WEB_WORKSPACE_SESSIONS_F38', { synchronize: false })
@Index('IDX_R26_F38_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F38_TENANT_STATUS', ['tenantId', 'status'])
export class R26F38WebWorkspaceSessionStateEntity extends R26Batch8BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_desktop_sync_state_f39',
  schema: 'core',
})
@Index('IDX_GIN_FORCE_DESKTOP_SYNC_STATE_F39', { synchronize: false })
@Index('IDX_R26_F39_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F39_TENANT_STATUS', ['tenantId', 'status'])
export class R26F39DesktopSyncStateEntity extends R26Batch8BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_platform_integration_bindings_f40',
  schema: 'core',
})
@Index('IDX_GIN_ORM_INTEGRATION_BINDINGS_F40', { synchronize: false })
@Index('IDX_R26_F40_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F40_TENANT_STATUS', ['tenantId', 'status'])
export class R26F40PlatformIntegrationBindingStateEntity extends R26Batch8BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_batch8_usage_ledger',
  schema: 'core',
})
@Index('IDX_R26_B8_LEDGER_TENANT_FEATURE', ['tenantId', 'featureCode'])
export class R26Batch8UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch8FeatureCode;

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
  name: 'rj_twenty_salesforce_batch8_checkpoints',
  schema: 'core',
})
@Index('IDX_R26_B8_CKPT_TENANT_PARENT', [
  'tenantId',
  'featureCode',
  'parentStateId',
])
export class R26Batch8CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch8FeatureCode;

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
