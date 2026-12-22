import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F76',
    label: 'Mobile Offline-First Field Sales Companion & Voice Log',
    description:
      'Offline-resilient mobile companion syncing field check-ins, CRDT draft updates, and encrypted voice-to-CRM call logs when connectivity returns.',
    defaultTemplate: {
      deviceProfile: 'IOS_FIELD_PRO',
      syncMode: 'OFFLINE_FIRST_DELTA',
      voiceTranscriptionEngine: 'ON_DEVICE_WHISPER',
      conflictResolution: 'LAST_WRITE_WITH_MERGE',
      maxOfflineQueueSize: 500,
      voiceLogEncryptionEnabled: true,
    },
    fields: [
      {
        name: 'deviceProfile',
        label: 'Device Profile',
        type: 'select',
        required: true,
        defaultValue: 'IOS_FIELD_PRO',
        options: [
          { label: 'iOS Field Pro', value: 'IOS_FIELD_PRO' },
          { label: 'Android Enterprise', value: 'ANDROID_ENTERPRISE' },
          { label: 'Web PWA Offline', value: 'WEB_PWA_OFFLINE' },
        ],
      },
      {
        name: 'syncMode',
        label: 'Sync Mode',
        type: 'select',
        required: true,
        defaultValue: 'OFFLINE_FIRST_DELTA',
        options: [
          { label: 'Offline-First Delta', value: 'OFFLINE_FIRST_DELTA' },
          { label: 'Background Periodic', value: 'BACKGROUND_PERIODIC' },
          { label: 'Manual Push Only', value: 'MANUAL_PUSH_ONLY' },
        ],
      },
      {
        name: 'voiceTranscriptionEngine',
        label: 'Voice Transcription Engine',
        type: 'select',
        required: true,
        defaultValue: 'ON_DEVICE_WHISPER',
        options: [
          { label: 'On-Device Whisper', value: 'ON_DEVICE_WHISPER' },
          { label: 'Server Streaming ASR', value: 'SERVER_STREAMING_ASR' },
        ],
      },
      {
        name: 'maxOfflineQueueSize',
        label: 'Max Offline Queue Size',
        type: 'number',
        required: true,
        min: 10,
        max: 5000,
        defaultValue: 500,
      },
      {
        name: 'voiceLogEncryptionEnabled',
        label: 'Voice Log Encryption Enabled',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    key: 'R26-F77',
    label: 'High-Scale Partitioned Postgres & 10M-Record Indexing',
    description:
      'Partition manager and composite BRIN/GIN index orchestrator sustaining sub-50ms CRM queries across 10M+ multi-tenant records.',
    defaultTemplate: {
      partitionKey: 'tenant_id_created_month',
      partitionStrategy: 'RANGE_HASH_COMPOSITE',
      indexStrategy: 'BTREE_GIN_BRIN',
      targetRecordScale: 10000000,
      vacuumPolicy: 'AGGRESSIVE_AUTOVACUUM',
      concurrentReindexEnabled: true,
    },
    fields: [
      {
        name: 'partitionKey',
        label: 'Partition Key',
        type: 'text',
        required: true,
        defaultValue: 'tenant_id_created_month',
      },
      {
        name: 'partitionStrategy',
        label: 'Partition Strategy',
        type: 'select',
        required: true,
        defaultValue: 'RANGE_HASH_COMPOSITE',
        options: [
          { label: 'Range + Hash Composite', value: 'RANGE_HASH_COMPOSITE' },
          { label: 'Monthly Range Only', value: 'MONTHLY_RANGE_ONLY' },
          { label: 'Tenant Hash Shards', value: 'TENANT_HASH_SHARDS' },
        ],
      },
      {
        name: 'indexStrategy',
        label: 'Index Strategy',
        type: 'select',
        required: true,
        defaultValue: 'BTREE_GIN_BRIN',
        options: [
          { label: 'B-Tree + GIN + BRIN', value: 'BTREE_GIN_BRIN' },
          { label: 'Covering B-Tree Only', value: 'COVERING_BTREE_ONLY' },
        ],
      },
      {
        name: 'targetRecordScale',
        label: 'Target Record Scale',
        type: 'number',
        required: true,
        min: 100000,
        max: 100000000,
        defaultValue: 10000000,
      },
      {
        name: 'concurrentReindexEnabled',
        label: 'Concurrent Reindex Enabled',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    key: 'R26-F78',
    label: 'Autonomous AI Revenue Ops Copilot & Pipeline Hygiene Bot',
    description:
      'Continuous RevOps copilot detecting stale deals, missing next steps, duplicate accounts, and forecast slippage with human-reviewed remediation plans.',
    defaultTemplate: {
      copilotPolicyKey: 'revops-hygiene-prod-v1',
      hygieneScope: 'ALL_OPEN_OPPORTUNITIES',
      staleDealThresholdDays: 14,
      autoRemediationMode: 'PROPOSE_WITH_APPROVAL',
      dedupeConfidenceFloor: 92,
      notifyOwnersEnabled: true,
    },
    fields: [
      {
        name: 'copilotPolicyKey',
        label: 'Copilot Policy Key',
        type: 'text',
        required: true,
        defaultValue: 'revops-hygiene-prod-v1',
      },
      {
        name: 'hygieneScope',
        label: 'Hygiene Scope',
        type: 'select',
        required: true,
        defaultValue: 'ALL_OPEN_OPPORTUNITIES',
        options: [
          { label: 'All Open Opportunities', value: 'ALL_OPEN_OPPORTUNITIES' },
          { label: 'Current Quarter Commit', value: 'CURRENT_QUARTER_COMMIT' },
          { label: 'Enterprise Tier Only', value: 'ENTERPRISE_TIER_ONLY' },
        ],
      },
      {
        name: 'staleDealThresholdDays',
        label: 'Stale Deal Threshold (Days)',
        type: 'number',
        required: true,
        min: 1,
        max: 180,
        defaultValue: 14,
      },
      {
        name: 'autoRemediationMode',
        label: 'Auto-Remediation Mode',
        type: 'select',
        required: true,
        defaultValue: 'PROPOSE_WITH_APPROVAL',
        options: [
          { label: 'Propose With Approval', value: 'PROPOSE_WITH_APPROVAL' },
          { label: 'Dry Run Report Only', value: 'DRY_RUN_REPORT_ONLY' },
          { label: 'Auto-Fix Low Risk', value: 'AUTO_FIX_LOW_RISK' },
        ],
      },
      {
        name: 'notifyOwnersEnabled',
        label: 'Notify Owners Enabled',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    key: 'R26-F79',
    label: 'Open-Weight AI Model Research, Deal-Risk Enrichment & Forecasting',
    description:
      'Self-hosted open-weight model evaluation harness scoring deal risk, enriching buyer signals, and calibrating quarterly revenue forecasts.',
    defaultTemplate: {
      modelFamily: 'OPEN_WEIGHT_LLAMA_70B_Q4',
      evaluationTrack: 'DEAL_RISK_FORECASTING',
      confidenceThresholdPct: 80,
      maxTokensPerRun: 4096,
      airGappedInference: true,
      benchmarkBaselineEnabled: true,
    },
    fields: [
      {
        name: 'modelFamily',
        label: 'Model Family',
        type: 'select',
        required: true,
        defaultValue: 'OPEN_WEIGHT_LLAMA_70B_Q4',
        options: [
          { label: 'Llama 70B Q4', value: 'OPEN_WEIGHT_LLAMA_70B_Q4' },
          { label: 'Mistral Large Open', value: 'MISTRAL_LARGE_OPEN' },
          { label: 'Qwen 72B Instruct', value: 'QWEN_72B_INSTRUCT' },
        ],
      },
      {
        name: 'evaluationTrack',
        label: 'Evaluation Track',
        type: 'select',
        required: true,
        defaultValue: 'DEAL_RISK_FORECASTING',
        options: [
          { label: 'Deal Risk Forecasting', value: 'DEAL_RISK_FORECASTING' },
          { label: 'Account Signal Enrichment', value: 'ACCOUNT_ENRICHMENT' },
        ],
      },
      {
        name: 'confidenceThresholdPct',
        label: 'Confidence Threshold (%)',
        type: 'number',
        required: true,
        min: 1,
        max: 100,
        defaultValue: 80,
      },
      {
        name: 'maxTokensPerRun',
        label: 'Max Tokens Per Run',
        type: 'number',
        required: true,
        min: 128,
        max: 32768,
        defaultValue: 4096,
      },
      {
        name: 'airGappedInference',
        label: 'Air-Gapped Inference',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    key: 'R26-F80',
    label: 'Autonomous Natural-Language AI Execution',
    description:
      'Policy-guarded natural-language command planner translating revops intent into audited, reversible multi-step CRM executions.',
    defaultTemplate: {
      executionProfile: 'NL_SAFE_EXEC_PROD',
      approvalPolicy: 'HUMAN_GATE_HIGH_IMPACT',
      maxStepsPerPlan: 12,
      sandboxPreviewRequired: true,
      rollbackOnPartialFailure: true,
      allowedIntentDomains: ['pipeline', 'tasks', 'forecast'],
    },
    fields: [
      {
        name: 'executionProfile',
        label: 'Execution Profile',
        type: 'text',
        required: true,
        defaultValue: 'NL_SAFE_EXEC_PROD',
      },
      {
        name: 'approvalPolicy',
        label: 'Approval Policy',
        type: 'select',
        required: true,
        defaultValue: 'HUMAN_GATE_HIGH_IMPACT',
        options: [
          {
            label: 'Human Gate (High Impact)',
            value: 'HUMAN_GATE_HIGH_IMPACT',
          },
          { label: 'Require Always', value: 'REQUIRE_ALWAYS' },
          { label: 'Auto-Approve Read Only', value: 'AUTO_APPROVE_READ_ONLY' },
        ],
      },
      {
        name: 'maxStepsPerPlan',
        label: 'Max Steps Per Plan',
        type: 'number',
        required: true,
        min: 1,
        max: 50,
        defaultValue: 12,
      },
      {
        name: 'sandboxPreviewRequired',
        label: 'Sandbox Preview Required',
        type: 'boolean',
        defaultValue: true,
      },
      {
        name: 'rollbackOnPartialFailure',
        label: 'Rollback On Partial Failure',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
];
type R26Batch16ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch16ConsolePage = (props: R26Batch16ConsolePageProps) => (
  <R26ConsolePage {...props} batch={16} catalog={FEATURE_CATALOG} />
);
export default R26Batch16ConsolePage;
