import {
  Column,
  CreateDateColumn,
  Entity,
  Exclusion,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';

export type R26Batch14FeatureCode =
  | 'R26-F66'
  | 'R26-F67'
  | 'R26-F68'
  | 'R26-F69'
  | 'R26-F70';

abstract class R26Batch14BaseStateEntity implements R26StateRow {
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
  name: 'rj_twenty_salesforce_partner_prm_deal_reg_f66',
  schema: 'core',
})
@Index('IDX_GIN_RCE_PARTNER_PRM_DEAL_REG_F66', { synchronize: false })
@Index('IDX_R26_F66_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F66_TENANT_STATUS', ['tenantId', 'status'])
@Exclusion(
  'r26_domain_window',
  `USING gist
 (tenant_id WITH =, (payload_json #>> '{registration,normalizedProspectDomain}') WITH =,
 int8range((payload_json->>'protectedFrom')::bigint,(payload_json->>'protectedUntil')::bigint,'[)') WITH &&)
 WHERE (status <> 'FAILED' AND payload_json ? 'registration')`,
)
export class R26F66PartnerPrmDealRegStateEntity extends R26Batch14BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_cs_renewal_playbooks_f67',
  schema: 'core',
})
@Index('IDX_GIN_RCE_CS_RENEWAL_PLAYBOOKS_F67', { synchronize: false })
@Index('IDX_R26_F67_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F67_TENANT_STATUS', ['tenantId', 'status'])
export class R26F67CsRenewalPlaybooksStateEntity extends R26Batch14BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_fuzzy_dedupe_merge_f68',
  schema: 'core',
})
@Index('IDX_GIN_FORCE_FUZZY_DEDUPE_MERGE_F68', { synchronize: false })
@Index('IDX_R26_F68_TRGM_PAYLOAD', { synchronize: false })
@Index('IDX_R26_F68_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F68_TENANT_STATUS', ['tenantId', 'status'])
@Index('IDX_R26_F68_NAME_LOOKUP', { synchronize: false })
export class R26F68FuzzyDedupeMergeStateEntity extends R26Batch14BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_warehouse_reverse_etl_f69',
  schema: 'core',
})
@Index('IDX_GIN_CE_WAREHOUSE_REVERSE_ETL_F69', { synchronize: false })
@Index('IDX_R26_F69_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F69_TENANT_STATUS', ['tenantId', 'status'])
export class R26F69WarehouseReverseEtlStateEntity extends R26Batch14BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_account_enrichment_worker_f70',
  schema: 'core',
})
@Index('IDX_GIN_CCOUNT_ENRICHMENT_WORKER_F70', { synchronize: false })
@Index('IDX_R26_F70_TENANT_IDEMPOTENCY', ['tenantId', 'idempotencyKey'], {
  unique: true,
})
@Index('IDX_R26_F70_TENANT_STATUS', ['tenantId', 'status'])
export class R26F70AccountEnrichmentWorkerStateEntity extends R26Batch14BaseStateEntity {}

@Entity({
  name: 'rj_twenty_salesforce_batch14_usage_ledger',
  schema: 'core',
})
@Index('IDX_R26_B14_LEDGER_TENANT_FEATURE', ['tenantId', 'featureCode'])
export class R26Batch14UsageLedgerEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch14FeatureCode;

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
  name: 'rj_twenty_salesforce_batch14_checkpoints',
  schema: 'core',
})
@Index('IDX_R26_B14_CKPT_TENANT_PARENT', [
  'tenantId',
  'featureCode',
  'parentStateId',
])
export class R26Batch14CheckpointEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'varchar', length: 128 })
  tenantId!: string;

  @Column({ name: 'feature_code', type: 'varchar', length: 16 })
  featureCode!: R26Batch14FeatureCode;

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

export const R26_BATCH14_ENTITIES = [
  R26F66PartnerPrmDealRegStateEntity,
  R26F67CsRenewalPlaybooksStateEntity,
  R26F68FuzzyDedupeMergeStateEntity,
  R26F69WarehouseReverseEtlStateEntity,
  R26F70AccountEnrichmentWorkerStateEntity,
  R26Batch14UsageLedgerEntity,
  R26Batch14CheckpointEntity,
] as const;
