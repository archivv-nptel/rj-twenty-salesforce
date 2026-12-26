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

export type R26Batch5FeatureCode =
  | 'R26-F21'
  | 'R26-F22'
  | 'R26-F23'
  | 'R26-F24'
  | 'R26-F25';

abstract class BaseR26Batch5StateEntity implements R26StateRow {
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
  name: 'rj_twenty_salesforce_perf_benchmark_runs_f21',
  schema: 'core',
})
@Index('IDX_GIN_ORCE_PERF_BENCHMARK_RUNS_F21', { synchronize: false })
@Index('IDX_r26_f21_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f21_tenant_status', ['tenantId', 'status'])
export class R26F21PerfBenchmarkRunStateEntity extends BaseR26Batch5StateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_collab_crdt_snapshots_f22',
  schema: 'core',
})
@Index('IDX_GIN_CE_COLLAB_CRDT_SNAPSHOTS_F22', { synchronize: false })
@Index('IDX_r26_f22_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f22_tenant_status', ['tenantId', 'status'])
export class R26F22CollabCrdtSnapshotStateEntity extends BaseR26Batch5StateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_report_schedules_f23',
  schema: 'core',
})
@Index('IDX_GIN_ESFORCE_REPORT_SCHEDULES_F23', { synchronize: false })
@Index('IDX_r26_f23_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f23_tenant_status', ['tenantId', 'status'])
export class R26F23ReportScheduleStateEntity extends BaseR26Batch5StateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_document_export_jobs_f24',
  schema: 'core',
})
@Index('IDX_GIN_RCE_DOCUMENT_EXPORT_JOBS_F24', { synchronize: false })
@Index('IDX_r26_f24_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f24_tenant_status', ['tenantId', 'status'])
export class R26F24DocumentExportJobStateEntity extends BaseR26Batch5StateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_experiment_assignments_f25',
  schema: 'core',
})
@Index('IDX_GIN_E_EXPERIMENT_ASSIGNMENTS_F25', { synchronize: false })
@Index('IDX_r26_f25_tenant_idempotency', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_r26_f25_tenant_status', ['tenantId', 'status'])
export class R26F25ExperimentAssignmentStateEntity extends BaseR26Batch5StateEntity {}

@Entity({ name: 'rj_twenty_salesforce_batch5_usage_ledger', schema: 'core' })
@Index('IDX_r26_b5_ledger_tenant_feature', ['tenantId', 'featureCode'])
@Index('IDX_r26_b5_ledger_resource', ['tenantId', 'resourceId'])
export class R26Batch5UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch5FeatureCode;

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

@Entity({ name: 'rj_twenty_salesforce_batch5_checkpoints', schema: 'core' })
@Index('IDX_r26_b5_ckpt_tenant_parent', ['tenantId', 'parentStateId'])
export class R26Batch5CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch5FeatureCode;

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

export const R26_BATCH5_ENTITIES = [
  R26F21PerfBenchmarkRunStateEntity,
  R26F22CollabCrdtSnapshotStateEntity,
  R26F23ReportScheduleStateEntity,
  R26F24DocumentExportJobStateEntity,
  R26F25ExperimentAssignmentStateEntity,
  R26Batch5UsageLedgerEntity,
  R26Batch5CheckpointEntity,
] as const;
