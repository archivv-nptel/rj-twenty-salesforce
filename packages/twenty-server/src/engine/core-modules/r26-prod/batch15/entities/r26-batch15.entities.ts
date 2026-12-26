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

export type R26Batch15FeatureCode =
  | 'R26-F71'
  | 'R26-F72'
  | 'R26-F73'
  | 'R26-F74'
  | 'R26-F75';

abstract class R26Batch15BaseStateEntity implements R26StateRow {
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
  name: 'rj_twenty_salesforce_sfdc_hubspot_migrator_f71',
  schema: 'core',
})
@Index('IDX_GIN_CE_SFDC_HUBSPOT_MIGRATOR_F71', { synchronize: false })
@Index('IDX_R26_F71_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F71_TENANT_STATUS', ['tenantId', 'status'])
export class R26F71SfdcHubspotMigratorStateEntity extends R26Batch15BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_r22_rebac_row_field_security_f72',
  schema: 'core',
})
@Index('IDX_GIN_REBAC_ROW_FIELD_SECURITY_F72', { synchronize: false })
@Index('IDX_R26_F72_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F72_TENANT_STATUS', ['tenantId', 'status'])
export class R26F72R22RebacRowFieldSecurityStateEntity extends R26Batch15BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_revenue_mcp_server_f73',
  schema: 'core',
})
@Index('IDX_GIN_FORCE_REVENUE_MCP_SERVER_F73', { synchronize: false })
@Index('IDX_R26_F73_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F73_TENANT_STATUS', ['tenantId', 'status'])
export class R26F73RevenueMcpServerStateEntity extends R26Batch15BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_graphql_sql_read_replica_f74',
  schema: 'core',
})
@Index('IDX_GIN_GRAPHQL_SQL_READ_REPLICA_F74', { synchronize: false })
@Index('IDX_R26_F74_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F74_TENANT_STATUS', ['tenantId', 'status'])
export class R26F74GraphqlSqlReadReplicaStateEntity extends R26Batch15BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_sovereign_residency_shards_f75',
  schema: 'core',
})
@Index('IDX_GIN_VEREIGN_RESIDENCY_SHARDS_F75', { synchronize: false })
@Index('IDX_R26_F75_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F75_TENANT_STATUS', ['tenantId', 'status'])
export class R26F75SovereignResidencyShardsStateEntity extends R26Batch15BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_batch15_usage_ledger',
  schema: 'core',
})
@Index('IDX_R26_B15_LEDGER_TENANT_FEATURE', ['tenantId', 'featureCode'])
export class R26Batch15UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch15FeatureCode;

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
  name: 'rj_twenty_salesforce_batch15_checkpoints',
  schema: 'core',
})
@Index('IDX_R26_B15_CKPT_TENANT_RESOURCE', [
  'tenantId',
  'featureCode',
  'resourceId',
])
export class R26Batch15CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch15FeatureCode;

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

export const R26_BATCH15_ENTITIES = [
  R26F71SfdcHubspotMigratorStateEntity,
  R26F72R22RebacRowFieldSecurityStateEntity,
  R26F73RevenueMcpServerStateEntity,
  R26F74GraphqlSqlReadReplicaStateEntity,
  R26F75SovereignResidencyShardsStateEntity,
  R26Batch15UsageLedgerEntity,
  R26Batch15CheckpointEntity,
] as const;
