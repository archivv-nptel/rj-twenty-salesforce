import { type MigrationInterface, type QueryRunner } from 'typeorm';

export const R26_BATCHES_1_TO_15_TABLES: readonly string[] = [
  // Batch 1 (F01-F05)
  'rj_twenty_salesforce_territory_rebac_f01',
  'rj_twenty_salesforce_deal_to_cash_f02',
  'rj_twenty_salesforce_account_research_f03',
  'rj_twenty_salesforce_email_edge_sync_f04',
  'rj_twenty_salesforce_revenue_forecast_f05',
  'rj_twenty_salesforce_batch1_usage_ledger',
  'rj_twenty_salesforce_batch1_checkpoints',
  // Batch 2 (F06-F10)
  'rj_twenty_salesforce_hybrid_search_f06',
  'rj_twenty_salesforce_webrtc_dialer_f07',
  'rj_twenty_salesforce_crm_migrator_f08',
  'rj_twenty_salesforce_rebac_isolation_f09',
  'rj_twenty_salesforce_ai_router_dlp_f10',
  'rj_twenty_salesforce_batch2_usage_ledger',
  'rj_twenty_salesforce_batch2_checkpoints',
  // Batch 3 (F11-F15)
  'rj_twenty_salesforce_telemetry_slo_window_f11',
  'rj_twenty_salesforce_mcp_tool_invocation_f12',
  'rj_twenty_salesforce_cloudevents_outbox_f13',
  'rj_twenty_salesforce_search_sync_checkpoint_f14',
  'rj_twenty_salesforce_ci_quality_snapshot_f15',
  'rj_twenty_salesforce_batch3_usage_ledger',
  'rj_twenty_salesforce_batch3_checkpoints',
  // Batch 4 (F16-F20)
  'rj_twenty_salesforce_api_key_grant_f16',
  'rj_twenty_salesforce_storage_partition_catalog_f17',
  'rj_twenty_salesforce_security_audit_ledger_f18',
  'rj_twenty_salesforce_onboarding_progress_f19',
  'rj_twenty_salesforce_billing_entitlement_f20',
  'rj_twenty_salesforce_batch4_usage_ledger',
  'rj_twenty_salesforce_batch4_checkpoints',
  // Batch 5 (F21-F25)
  'rj_twenty_salesforce_perf_benchmark_run_f21',
  'rj_twenty_salesforce_collab_crdt_snapshot_f22',
  'rj_twenty_salesforce_report_schedule_f23',
  'rj_twenty_salesforce_document_export_job_f24',
  'rj_twenty_salesforce_experiment_assignment_f25',
  'rj_twenty_salesforce_batch5_usage_ledger',
  'rj_twenty_salesforce_batch5_checkpoints',
  // Batch 6 (F26-F30)
  'rj_twenty_salesforce_comms_delivery_log_f26',
  'rj_twenty_salesforce_enterprise_scim_sync_f27',
  'rj_twenty_salesforce_graph_sync_entities_f28',
  'rj_twenty_salesforce_audio_media_session_f29',
  'rj_twenty_salesforce_ocr_extraction_job_f30',
  'rj_twenty_salesforce_batch6_usage_ledger',
  'rj_twenty_salesforce_batch6_checkpoints',
  // Batch 7 (F31-F35)
  'rj_twenty_salesforce_deployment_release_meta_f31',
  'rj_twenty_salesforce_installed_extension_f32',
  'rj_twenty_salesforce_i18n_override_bundle_f33',
  'rj_twenty_salesforce_mobile_sync_cursor_f34',
  'rj_twenty_salesforce_autonomous_agent_run_f35',
  'rj_twenty_salesforce_batch7_usage_ledger',
  'rj_twenty_salesforce_batch7_checkpoints',
  // Batch 8 (F36-F40)
  'rj_twenty_salesforce_regional_shard_directory_f36',
  'rj_twenty_salesforce_ecosystem_federation_link_f37',
  'rj_twenty_salesforce_web_workspace_session_f38',
  'rj_twenty_salesforce_desktop_sync_f39',
  'rj_twenty_salesforce_platform_integration_binding_f40',
  'rj_twenty_salesforce_batch8_usage_ledger',
  'rj_twenty_salesforce_batch8_checkpoints',
  // Batch 9 (F41-F45)
  'rj_twenty_salesforce_polymorphic_object_rollup_f41',
  'rj_twenty_salesforce_formula_dag_field_f42',
  'rj_twenty_salesforce_bitemporal_record_history_f43',
  'rj_twenty_salesforce_sandbox_schema_promotion_f44',
  'rj_twenty_salesforce_hierarchical_forecast_f45',
  'rj_twenty_salesforce_batch9_usage_ledger',
  'rj_twenty_salesforce_batch9_checkpoints',
  // Batch 10 (F46-F50)
  'rj_twenty_salesforce_territory_quota_ledger_f46',
  'rj_twenty_salesforce_fx_split_credit_f47',
  'rj_twenty_salesforce_pipeline_slippage_waterfall_f48',
  'rj_twenty_salesforce_renewal_cohort_engine_f49',
  'rj_twenty_salesforce_call_meddpicc_populator_f50',
  'rj_twenty_salesforce_batch10_usage_ledger',
  'rj_twenty_salesforce_batch10_checkpoints',
  // Batch 11 (F51-F55)
  'rj_twenty_salesforce_buyer_committee_graph_f51',
  'rj_twenty_salesforce_mutual_action_plan_f52',
  'rj_twenty_salesforce_competitive_win_loss_f53',
  'rj_twenty_salesforce_relationship_decay_scorer_f54',
  'rj_twenty_salesforce_cpq_quote_pricer_f55',
  'rj_twenty_salesforce_batch11_usage_ledger',
  'rj_twenty_salesforce_batch11_checkpoints',
  // Batch 12 (F56-F60)
  'rj_twenty_salesforce_deal_desk_approval_f56',
  'rj_twenty_salesforce_quote_esign_invoice_f57',
  'rj_twenty_salesforce_usage_tier_estimator_f58',
  'rj_twenty_salesforce_native_sales_sequences_f59',
  'rj_twenty_salesforce_speed_to_lead_router_f60',
  'rj_twenty_salesforce_batch12_usage_ledger',
  'rj_twenty_salesforce_batch12_checkpoints',
  // Batch 13 (F61-F65)
  'rj_twenty_salesforce_multi_touch_attribution_f61',
  'rj_twenty_salesforce_buying_intent_feed_f62',
  'rj_twenty_salesforce_outbound_ab_testing_f63',
  'rj_twenty_salesforce_account_hierarchy_whitespace_f64',
  'rj_twenty_salesforce_support_health_sidebar_f65',
  'rj_twenty_salesforce_batch13_usage_ledger',
  'rj_twenty_salesforce_batch13_checkpoints',
  // Batch 14 (F66-F70)
  'rj_twenty_salesforce_partner_prm_deal_reg_f66',
  'rj_twenty_salesforce_cs_renewal_playbooks_f67',
  'rj_twenty_salesforce_fuzzy_dedupe_merge_f68',
  'rj_twenty_salesforce_warehouse_reverse_etl_f69',
  'rj_twenty_salesforce_account_enrichment_worker_f70',
  'rj_twenty_salesforce_batch14_usage_ledger',
  'rj_twenty_salesforce_batch14_checkpoints',
  // Batch 15 (F71-F75)
  'rj_twenty_salesforce_sfdc_hubspot_migrator_f71',
  'rj_twenty_salesforce_r22_rebac_row_field_security_f72',
  'rj_twenty_salesforce_revenue_mcp_server_f73',
  'rj_twenty_salesforce_graphql_sql_read_replica_f74',
  'rj_twenty_salesforce_sovereign_residency_shards_f75',
  'rj_twenty_salesforce_batch15_usage_ledger',
  'rj_twenty_salesforce_batch15_checkpoints',
];

/**
 * Production PostgreSQL hardening migration across all 105 tables (Batches 1-15):
 * 1. Enables `pg_trgm` extension for F68 sub-50ms trigram fuzzy deduplication.
 * 2. Enables & forces PostgreSQL Row-Level Security (RLS) with tenant isolation
 *    policy `tenant_id = current_setting('app.tenant_id', true)` on all 105 tables.
 * 3. Creates GIN `jsonb_path_ops` indexes on `payload_json` for all 75 feature state tables
 *    and a `gin_trgm_ops` trigram index on F68 for live fuzzy search.
 */
export class HardenR26Batches1To15RlsTrgmGin1765800075500 implements MigrationInterface {
  name = 'HardenR26Batches1To15RlsTrgmGin1765800075500';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);

    for (const table of R26_BATCHES_1_TO_15_TABLES) {
      await queryRunner.query(
        `ALTER TABLE IF EXISTS "core"."${table}" ENABLE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(
        `ALTER TABLE IF EXISTS "core"."${table}" FORCE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'core' AND table_name = '${table}'
          ) AND NOT EXISTS (
            SELECT 1 FROM pg_policies
            WHERE schemaname = 'core'
              AND tablename = '${table}'
              AND policyname = 'r26_tenant_isolation_policy'
          ) THEN
            EXECUTE 'CREATE POLICY r26_tenant_isolation_policy ON "core"."${table}" USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true))';
          END IF;
        END $$;
      `);

      const isFeatureStateTable =
        !table.endsWith('_usage_ledger') && !table.endsWith('_checkpoints');
      if (isFeatureStateTable) {
        const idxName = `IDX_GIN_${table.slice(-28).toUpperCase()}`;
        await queryRunner.query(
          `CREATE INDEX IF NOT EXISTS "${idxName}" ON "core"."${table}" USING GIN ("payload_json" jsonb_path_ops)`,
        );
      }
    }

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_R26_F68_TRGM_PAYLOAD"
      ON "core"."rj_twenty_salesforce_fuzzy_dedupe_merge_f68"
      USING GIN ((payload_json::text) gin_trgm_ops)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "core"."IDX_R26_F68_TRGM_PAYLOAD"`,
    );

    for (const table of [...R26_BATCHES_1_TO_15_TABLES].reverse()) {
      await queryRunner.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_policies
            WHERE schemaname = 'core'
              AND tablename = '${table}'
              AND policyname = 'r26_tenant_isolation_policy'
          ) THEN
            EXECUTE 'DROP POLICY r26_tenant_isolation_policy ON "core"."${table}"';
          END IF;
        END $$;
      `);
      await queryRunner.query(
        `ALTER TABLE IF EXISTS "core"."${table}" DISABLE ROW LEVEL SECURITY`,
      );
    }
  }
}
