import { type MigrationInterface, type QueryRunner } from 'typeorm';

export const R26_BATCHES_1_TO_15_TABLES: readonly string[] = [
  'rj_twenty_salesforce_core_f01_state_f01',
  'rj_twenty_salesforce_core_f02_state_f02',
  'rj_twenty_salesforce_core_f03_state_f03',
  'rj_twenty_salesforce_core_f04_state_f04',
  'rj_twenty_salesforce_core_f05_state_f05',
  'rj_twenty_salesforce_batch1_usage_ledger',
  'rj_twenty_salesforce_batch1_checkpoints',
  'rj_twenty_salesforce_core_f06_state_f06',
  'rj_twenty_salesforce_core_f07_state_f07',
  'rj_twenty_salesforce_core_f08_state_f08',
  'rj_twenty_salesforce_reliability_incidents_f09',
  'rj_twenty_salesforce_ai_routing_traces_f10',
  'rj_twenty_salesforce_batch2_usage_ledger',
  'rj_twenty_salesforce_batch2_checkpoints',
  'rj_twenty_salesforce_telemetry_slo_windows_f11',
  'rj_twenty_salesforce_mcp_tool_invocations_f12',
  'rj_twenty_salesforce_cloudevents_outbox_f13',
  'rj_twenty_salesforce_search_sync_checkpoints_f14',
  'rj_twenty_salesforce_ci_quality_snapshots_f15',
  'rj_twenty_salesforce_batch3_usage_ledger',
  'rj_twenty_salesforce_batch3_checkpoints',
  'rj_twenty_salesforce_api_key_grants_f16',
  'rj_twenty_salesforce_storage_partition_catalog_f17',
  'rj_twenty_salesforce_security_audit_ledger_f18',
  'rj_twenty_salesforce_onboarding_progress_f19',
  'rj_twenty_salesforce_billing_entitlements_f20',
  'rj_twenty_salesforce_batch4_usage_ledger',
  'rj_twenty_salesforce_batch4_checkpoints',
  'rj_twenty_salesforce_perf_benchmark_runs_f21',
  'rj_twenty_salesforce_collab_crdt_snapshots_f22',
  'rj_twenty_salesforce_report_schedules_f23',
  'rj_twenty_salesforce_document_export_jobs_f24',
  'rj_twenty_salesforce_experiment_assignments_f25',
  'rj_twenty_salesforce_batch5_usage_ledger',
  'rj_twenty_salesforce_batch5_checkpoints',
  'rj_twenty_salesforce_comms_delivery_log_f26',
  'rj_twenty_salesforce_enterprise_scim_sync_f27',
  'rj_twenty_salesforce_graph_sync_entities_f28',
  'rj_twenty_salesforce_audio_media_sessions_f29',
  'rj_twenty_salesforce_ocr_extraction_jobs_f30',
  'rj_twenty_salesforce_batch6_usage_ledger',
  'rj_twenty_salesforce_batch6_checkpoints',
  'rj_twenty_salesforce_deployment_release_meta_f31',
  'rj_twenty_salesforce_installed_extensions_f32',
  'rj_twenty_salesforce_i18n_override_bundles_f33',
  'rj_twenty_salesforce_mobile_sync_cursors_f34',
  'rj_twenty_salesforce_autonomous_agent_runs_f35',
  'rj_twenty_salesforce_batch7_usage_ledger',
  'rj_twenty_salesforce_batch7_checkpoints',
  'rj_twenty_salesforce_regional_shard_directory_f36',
  'rj_twenty_salesforce_ecosystem_federation_links_f37',
  'rj_twenty_salesforce_web_workspace_sessions_f38',
  'rj_twenty_salesforce_desktop_sync_state_f39',
  'rj_twenty_salesforce_platform_integration_bindings_f40',
  'rj_twenty_salesforce_batch8_usage_ledger',
  'rj_twenty_salesforce_batch8_checkpoints',
  'rj_twenty_salesforce_polymorphic_object_rollups_f41',
  'rj_twenty_salesforce_formula_dag_fields_f42',
  'rj_twenty_salesforce_bitemporal_record_history_f43',
  'rj_twenty_salesforce_sandbox_schema_promotions_f44',
  'rj_twenty_salesforce_hierarchical_forecasts_f45',
  'rj_twenty_salesforce_batch9_usage_ledger',
  'rj_twenty_salesforce_batch9_checkpoints',
  'rj_twenty_salesforce_territory_quota_ledger_f46',
  'rj_twenty_salesforce_fx_split_credit_f47',
  'rj_twenty_salesforce_pipeline_slippage_waterfall_f48',
  'rj_twenty_salesforce_renewal_cohort_engine_f49',
  'rj_twenty_salesforce_call_meddpicc_populator_f50',
  'rj_twenty_salesforce_batch10_usage_ledger',
  'rj_twenty_salesforce_batch10_checkpoints',
  'rj_twenty_salesforce_buyer_committee_graph_f51',
  'rj_twenty_salesforce_mutual_action_plan_f52',
  'rj_twenty_salesforce_competitive_win_loss_f53',
  'rj_twenty_salesforce_relationship_decay_scorer_f54',
  'rj_twenty_salesforce_cpq_quote_pricer_f55',
  'rj_twenty_salesforce_batch11_usage_ledger',
  'rj_twenty_salesforce_batch11_checkpoints',
  'rj_twenty_salesforce_deal_desk_approval_f56',
  'rj_twenty_salesforce_quote_esign_invoice_f57',
  'rj_twenty_salesforce_usage_tier_estimator_f58',
  'rj_twenty_salesforce_native_sales_sequences_f59',
  'rj_twenty_salesforce_speed_to_lead_router_f60',
  'rj_twenty_salesforce_batch12_usage_ledger',
  'rj_twenty_salesforce_batch12_checkpoints',
  'rj_twenty_salesforce_multi_touch_attribution_f61',
  'rj_twenty_salesforce_buying_intent_feed_f62',
  'rj_twenty_salesforce_outbound_ab_testing_f63',
  'rj_twenty_salesforce_account_hierarchy_whitespace_f64',
  'rj_twenty_salesforce_support_health_sidebar_f65',
  'rj_twenty_salesforce_batch13_usage_ledger',
  'rj_twenty_salesforce_batch13_checkpoints',
  'rj_twenty_salesforce_partner_prm_deal_reg_f66',
  'rj_twenty_salesforce_cs_renewal_playbooks_f67',
  'rj_twenty_salesforce_fuzzy_dedupe_merge_f68',
  'rj_twenty_salesforce_warehouse_reverse_etl_f69',
  'rj_twenty_salesforce_account_enrichment_worker_f70',
  'rj_twenty_salesforce_batch14_usage_ledger',
  'rj_twenty_salesforce_batch14_checkpoints',
  'rj_twenty_salesforce_sfdc_hubspot_migrator_f71',
  'rj_twenty_salesforce_r22_rebac_row_field_security_f72',
  'rj_twenty_salesforce_revenue_mcp_server_f73',
  'rj_twenty_salesforce_graphql_sql_read_replica_f74',
  'rj_twenty_salesforce_sovereign_residency_shards_f75',
  'rj_twenty_salesforce_batch15_usage_ledger',
  'rj_twenty_salesforce_batch15_checkpoints',
];

export class HardenR26Batches1To15RlsTrgmGin1766100017000 implements MigrationInterface {
  name = 'HardenR26Batches1To15RlsTrgmGin1766100017000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    for (const table of R26_BATCHES_1_TO_15_TABLES) {
      const target = `"core"."${table}"`;
      await queryRunner.query(
        `ALTER TABLE ${target} ENABLE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(`ALTER TABLE ${target} FORCE ROW LEVEL SECURITY`);
      await queryRunner.query(
        `DROP POLICY IF EXISTS r26_tenant_isolation_policy ON ${target}`,
      );
      await queryRunner.query(`
        CREATE POLICY r26_tenant_isolation_policy ON ${target}
        USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
        WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
      `);
      if (!table.endsWith('_usage_ledger') && !table.endsWith('_checkpoints')) {
        await queryRunner.query(
          `CREATE INDEX IF NOT EXISTS "IDX_GIN_${table.slice(-28).toUpperCase()}" ON ${target} USING GIN (payload_json jsonb_path_ops)`,
        );
      }
    }
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_R26_F68_TRGM_PAYLOAD" ON core.rj_twenty_salesforce_fuzzy_dedupe_merge_f68
      USING GIN ((payload_json::text) gin_trgm_ops)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP INDEX IF EXISTS core."IDX_R26_F68_TRGM_PAYLOAD"',
    );
    for (const table of [...R26_BATCHES_1_TO_15_TABLES].reverse()) {
      const target = `"core"."${table}"`;
      if (!table.endsWith('_usage_ledger') && !table.endsWith('_checkpoints')) {
        await queryRunner.query(
          `DROP INDEX IF EXISTS core."IDX_GIN_${table.slice(-28).toUpperCase()}"`,
        );
      }
      await queryRunner.query(
        `DROP POLICY IF EXISTS r26_tenant_isolation_policy ON ${target}`,
      );
      await queryRunner.query(
        `ALTER TABLE ${target} NO FORCE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(
        `ALTER TABLE ${target} DISABLE ROW LEVEL SECURITY`,
      );
    }
  }
}
