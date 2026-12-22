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

export type R26Batch3FeatureCode =
  | 'R26-F11'
  | 'R26-F12'
  | 'R26-F13'
  | 'R26-F14'
  | 'R26-F15';

abstract class BaseR26Batch3StateEntity implements R26StateRow {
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
  name: 'rj_twenty_salesforce_telemetry_slo_windows_f11',
  schema: 'core',
})
@Index('IDX_GIN_CE_TELEMETRY_SLO_WINDOWS_F11', { synchronize: false })
@Index('IDX_r26_f11_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f11_tenant_status', ['tenantId', 'status'])
export class R26F11TelemetrySloWindowStateEntity extends BaseR26Batch3StateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_mcp_tool_invocations_f12',
  schema: 'core',
})
@Index('IDX_GIN_RCE_MCP_TOOL_INVOCATIONS_F12', { synchronize: false })
@Index('IDX_r26_f12_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f12_tenant_status', ['tenantId', 'status'])
export class R26F12McpToolInvocationStateEntity extends BaseR26Batch3StateEntity {}

@Entity({ name: 'rj_twenty_salesforce_cloudevents_outbox_f13', schema: 'core' })
@Index('IDX_GIN_FORCE_CLOUDEVENTS_OUTBOX_F13', { synchronize: false })
@Index('IDX_r26_f13_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f13_tenant_status', ['tenantId', 'status'])
export class R26F13CloudEventsOutboxStateEntity extends BaseR26Batch3StateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_search_sync_checkpoints_f14',
  schema: 'core',
})
@Index('IDX_GIN__SEARCH_SYNC_CHECKPOINTS_F14', { synchronize: false })
@Index('IDX_r26_f14_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f14_tenant_status', ['tenantId', 'status'])
export class R26F14SearchSyncCheckpointStateEntity extends BaseR26Batch3StateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_ci_quality_snapshots_f15',
  schema: 'core',
})
@Index('IDX_GIN_RCE_CI_QUALITY_SNAPSHOTS_F15', { synchronize: false })
@Index('IDX_r26_f15_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f15_tenant_status', ['tenantId', 'status'])
export class R26F15CiQualitySnapshotStateEntity extends BaseR26Batch3StateEntity {}

@Entity({ name: 'rj_twenty_salesforce_batch3_usage_ledger', schema: 'core' })
@Index('IDX_r26_b3_ledger_tenant_feature', ['tenantId', 'featureCode'])
@Index('IDX_r26_b3_ledger_resource', ['tenantId', 'resourceId'])
export class R26Batch3UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch3FeatureCode;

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

@Entity({ name: 'rj_twenty_salesforce_batch3_checkpoints', schema: 'core' })
@Index('IDX_r26_b3_ckpt_tenant_parent', ['tenantId', 'parentStateId'])
export class R26Batch3CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch3FeatureCode;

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

export const R26_BATCH3_ENTITIES = [
  R26F11TelemetrySloWindowStateEntity,
  R26F12McpToolInvocationStateEntity,
  R26F13CloudEventsOutboxStateEntity,
  R26F14SearchSyncCheckpointStateEntity,
  R26F15CiQualitySnapshotStateEntity,
  R26Batch3UsageLedgerEntity,
  R26Batch3CheckpointEntity,
] as const;
