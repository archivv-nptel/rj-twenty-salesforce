import { useCallback, useEffect, useState, type CSSProperties } from 'react';

import {
  R26Batch16ApiError,
  R26_BATCH16_ENDPOINTS,
  createR26Batch16Record,
  deleteR26Batch16Record,
  fetchR26Batch16SseSnapshot,
  listR26Batch16Records,
  toggleR26Batch16DegradedMode,
  updateR26Batch16Record,
  type R26Batch16FeatureKey,
  type R26Batch16SseSnapshot,
  type R26Batch16StateRecord,
} from '../api/r26Batch16Client';
import {
  R26FeatureControlPanel,
  type R26CheckpointEvent,
  type R26FormFieldDefinition,
} from './R26FeatureControlPanel';

interface ErrorBannerState {
  readonly status?: number;
  readonly message: string;
}

interface SuccessBannerState {
  readonly message: string;
  readonly record?: R26Batch16StateRecord;
}

interface UsageCounters {
  readonly requests: number;
  readonly creates: number;
  readonly updates: number;
  readonly deletes: number;
}

export interface R26Batch16ConsolePageProps {
  readonly baseUrl?: string;
  readonly authToken?: string;
  readonly apiKey?: string;
  readonly initialFeature?: R26Batch16FeatureKey;
  readonly useAlias?: boolean;
  readonly initialRecords?: readonly R26Batch16StateRecord[];
  readonly initialLoading?: boolean;
  readonly initialDegradedMode?: boolean;
  readonly initialError?: ErrorBannerState | null;
  readonly initialSuccess?: SuccessBannerState | null;
  readonly initialUsageCount?: number;
}

interface Batch16FeatureMetadata {
  readonly key: R26Batch16FeatureKey;
  readonly label: string;
  readonly description: string;
  readonly defaultTemplate: Record<string, unknown>;
  readonly fields: readonly R26FormFieldDefinition[];
}

const FEATURE_CATALOG: readonly Batch16FeatureMetadata[] = [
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

const getFeatureMetadata = (
  featureKey: R26Batch16FeatureKey,
): Batch16FeatureMetadata => {
  const found = FEATURE_CATALOG.find((item) => item.key === featureKey);
  return found ?? FEATURE_CATALOG[0];
};

const makeDefaultIdempotencyKey = (featureKey: R26Batch16FeatureKey): string =>
  `${featureKey.toLowerCase()}-req-${Date.now()}`;

const styles: Record<string, CSSProperties> = {
  page: {
    fontFamily:
      'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    color: '#0f172a',
    backgroundColor: '#f8fafc',
    minHeight: '100vh',
    padding: '24px',
    boxSizing: 'border-box',
  },
  container: {
    maxWidth: '1160px',
    margin: '0 auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  header: {
    backgroundColor: '#ffffff',
    border: '1px solid #e2e8f0',
    borderRadius: '10px',
    padding: '18px 20px',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '12px',
  },
  title: {
    margin: 0,
    fontSize: '20px',
    fontWeight: 700,
    color: '#0f172a',
  },
  subtitle: {
    margin: '4px 0 0',
    fontSize: '13px',
    color: '#475569',
  },
  usageBar: {
    backgroundColor: '#ffffff',
    border: '1px solid #e2e8f0',
    borderRadius: '8px',
    padding: '10px 16px',
    display: 'flex',
    flexWrap: 'wrap',
    gap: '16px',
    alignItems: 'center',
    fontSize: '12px',
    color: '#334155',
  },
  usageChip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    padding: '3px 10px',
    borderRadius: '999px',
    backgroundColor: '#f1f5f9',
    color: '#0f172a',
    fontWeight: 600,
  },
  tabBar: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
  },
  tab: {
    padding: '8px 14px',
    borderRadius: '8px',
    border: '1px solid #cbd5e1',
    backgroundColor: '#ffffff',
    color: '#334155',
    cursor: 'pointer',
    fontSize: '13px',
    fontWeight: 600,
  },
  tabActive: {
    padding: '8px 14px',
    borderRadius: '8px',
    border: '1px solid #2563eb',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    cursor: 'pointer',
    fontSize: '13px',
    fontWeight: 600,
  },
  toolbar: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
    alignItems: 'center',
  },
  buttonSecondary: {
    padding: '8px 14px',
    borderRadius: '6px',
    border: '1px solid #cbd5e1',
    backgroundColor: '#ffffff',
    color: '#0f172a',
    cursor: 'pointer',
    fontSize: '13px',
    fontWeight: 600,
  },
  buttonWarning: {
    padding: '8px 14px',
    borderRadius: '6px',
    border: '1px solid #f59e0b',
    backgroundColor: '#fffbeb',
    color: '#92400e',
    cursor: 'pointer',
    fontSize: '13px',
    fontWeight: 600,
  },
  bannerDegraded: {
    backgroundColor: '#fffbeb',
    border: '1px solid #f59e0b',
    color: '#92400e',
    borderRadius: '8px',
    padding: '12px 16px',
    fontSize: '13px',
    fontWeight: 600,
  },
  bannerError: {
    backgroundColor: '#fef2f2',
    border: '1px solid #ef4444',
    color: '#991b1b',
    borderRadius: '8px',
    padding: '12px 16px',
    fontSize: '13px',
  },
  bannerSuccess: {
    backgroundColor: '#f0fdf4',
    border: '1px solid #22c55e',
    color: '#166534',
    borderRadius: '8px',
    padding: '12px 16px',
    fontSize: '13px',
  },
  loadingBar: {
    backgroundColor: '#eff6ff',
    border: '1px solid #93c5fd',
    color: '#1d4ed8',
    borderRadius: '8px',
    padding: '10px 14px',
    fontSize: '13px',
    fontWeight: 500,
  },
  card: {
    backgroundColor: '#ffffff',
    border: '1px solid #e2e8f0',
    borderRadius: '10px',
    padding: '16px',
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  sectionTitle: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 700,
    color: '#0f172a',
  },
  codeBlock: {
    margin: 0,
    padding: '10px',
    backgroundColor: '#0f172a',
    color: '#e2e8f0',
    borderRadius: '6px',
    fontSize: '12px',
    fontFamily: 'monospace',
    overflowX: 'auto',
    whiteSpace: 'pre-wrap',
  },
};

const toErrorBanner = (err: unknown): ErrorBannerState => {
  if (err instanceof R26Batch16ApiError) {
    return { status: err.status, message: err.message };
  }
  if (err instanceof Error) {
    return { message: err.message };
  }
  return { message: 'An unexpected error occurred.' };
};

export const R26Batch16ConsolePage = ({
  baseUrl,
  authToken,
  apiKey,
  initialFeature = 'R26-F76',
  useAlias = false,
  initialRecords = [],
  initialLoading = false,
  initialDegradedMode = false,
  initialError = null,
  initialSuccess = null,
  initialUsageCount = 0,
}: R26Batch16ConsolePageProps) => {
  const [activeFeature, setActiveFeature] =
    useState<R26Batch16FeatureKey>(initialFeature);
  const [aliasRouteEnabled, setAliasRouteEnabled] = useState<boolean>(useAlias);
  const [records, setRecords] =
    useState<readonly R26Batch16StateRecord[]>(initialRecords);
  const [loading, setLoading] = useState<boolean>(initialLoading);
  const [mutating, setMutating] = useState<boolean>(false);
  const [degradedMode, setDegradedMode] =
    useState<boolean>(initialDegradedMode);
  const [errorBanner, setErrorBanner] = useState<ErrorBannerState | null>(
    initialError,
  );
  const [successBanner, setSuccessBanner] = useState<SuccessBannerState | null>(
    initialSuccess,
  );
  const [usageCounters, setUsageCounters] = useState<UsageCounters>({
    requests: initialUsageCount,
    creates: 0,
    updates: 0,
    deletes: 0,
  });
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    makeDefaultIdempotencyKey(initialFeature),
  );
  const [sseSnapshot, setSseSnapshot] = useState<R26Batch16SseSnapshot | null>(
    null,
  );

  const loadRecords = useCallback(
    async (featureKey: R26Batch16FeatureKey) => {
      setLoading(true);
      setErrorBanner(null);
      try {
        const result = await listR26Batch16Records(featureKey, {
          baseUrl,
          authToken,
          apiKey,
          useAlias: aliasRouteEnabled,
        });
        setRecords(result.items);
        setDegradedMode(result.degradedMode);
        setUsageCounters((prev) => ({ ...prev, requests: prev.requests + 1 }));
      } catch (err: unknown) {
        setErrorBanner(toErrorBanner(err));
      } finally {
        setLoading(false);
      }
    },
    [aliasRouteEnabled, apiKey, authToken, baseUrl],
  );

  useEffect(() => {
    void loadRecords(activeFeature);
  }, [activeFeature, loadRecords]);

  const handleSelectFeature = (featureKey: R26Batch16FeatureKey) => {
    setActiveFeature(featureKey);
    setIdempotencyKey(makeDefaultIdempotencyKey(featureKey));
    setSseSnapshot(null);
    setErrorBanner(null);
    setSuccessBanner(null);
  };

  const handleCreate = async (
    payload: Record<string, unknown>,
    key: string,
  ) => {
    setErrorBanner(null);
    setSuccessBanner(null);
    setMutating(true);
    try {
      const created = await createR26Batch16Record(
        activeFeature,
        payload,
        key,
        { baseUrl, authToken, apiKey, useAlias: aliasRouteEnabled },
      );
      setRecords((prev) => [
        created,
        ...prev.filter((item) => item.id !== created.id),
      ]);
      setUsageCounters((prev) => ({
        ...prev,
        requests: prev.requests + 1,
        creates: prev.creates + 1,
      }));
      setSuccessBanner({
        message: `Created record ${created.id}`,
        record: created,
      });
      setIdempotencyKey(makeDefaultIdempotencyKey(activeFeature));
    } catch (err: unknown) {
      setErrorBanner(toErrorBanner(err));
    } finally {
      setMutating(false);
    }
  };

  const handleUpdate = async (
    recordId: string,
    payload: Record<string, unknown>,
    expectedVersion: number,
  ) => {
    setErrorBanner(null);
    setSuccessBanner(null);
    setMutating(true);
    try {
      const updated = await updateR26Batch16Record(
        activeFeature,
        recordId,
        payload,
        expectedVersion,
        { baseUrl, authToken, apiKey, useAlias: aliasRouteEnabled },
      );
      setRecords((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setUsageCounters((prev) => ({
        ...prev,
        requests: prev.requests + 1,
        updates: prev.updates + 1,
      }));
      setSuccessBanner({
        message: `Updated record ${updated.id} to version ${updated.version}`,
        record: updated,
      });
    } catch (err: unknown) {
      setErrorBanner(toErrorBanner(err));
    } finally {
      setMutating(false);
    }
  };

  const handleDelete = async (recordId: string) => {
    setErrorBanner(null);
    setSuccessBanner(null);
    setMutating(true);
    try {
      await deleteR26Batch16Record(activeFeature, recordId, {
        baseUrl,
        authToken,
        apiKey,
        useAlias: aliasRouteEnabled,
      });
      setRecords((prev) => prev.filter((item) => item.id !== recordId));
      setUsageCounters((prev) => ({
        ...prev,
        requests: prev.requests + 1,
        deletes: prev.deletes + 1,
      }));
      setSuccessBanner({
        message: `Deleted record ${recordId}`,
      });
    } catch (err: unknown) {
      setErrorBanner(toErrorBanner(err));
    } finally {
      setMutating(false);
    }
  };

  const handleToggleDegradedMode = async () => {
    setErrorBanner(null);
    setSuccessBanner(null);
    setMutating(true);
    try {
      const nextEnabled = !degradedMode;
      const result = await toggleR26Batch16DegradedMode(
        activeFeature,
        nextEnabled,
        {
          baseUrl,
          authToken,
          apiKey,
          useAlias: aliasRouteEnabled,
        },
      );
      setDegradedMode(result.degradedMode);
      setUsageCounters((prev) => ({ ...prev, requests: prev.requests + 1 }));
      setSuccessBanner({
        message: `Degraded mode ${result.degradedMode ? 'enabled' : 'disabled'} for ${activeFeature}`,
      });
    } catch (err: unknown) {
      setErrorBanner(toErrorBanner(err));
    } finally {
      setMutating(false);
    }
  };

  const handleInspectSse = async () => {
    setErrorBanner(null);
    setMutating(true);
    try {
      const snapshot = await fetchR26Batch16SseSnapshot(activeFeature, {
        baseUrl,
        authToken,
        apiKey,
        useAlias: aliasRouteEnabled,
      });
      setSseSnapshot(snapshot);
      setUsageCounters((prev) => ({ ...prev, requests: prev.requests + 1 }));
    } catch (err: unknown) {
      setErrorBanner(toErrorBanner(err));
    } finally {
      setMutating(false);
    }
  };

  const handleStreamCheckpoints = async (): Promise<
    readonly R26CheckpointEvent[]
  > => {
    const snapshot = await fetchR26Batch16SseSnapshot(activeFeature, {
      baseUrl,
      authToken,
      apiKey,
      useAlias: aliasRouteEnabled,
    });
    setSseSnapshot(snapshot);
    setUsageCounters((prev) => ({ ...prev, requests: prev.requests + 1 }));
    return snapshot.events.map((frame) => ({
      id: frame.id,
      event: frame.event,
      data: frame.data,
      receivedAt: snapshot.fetchedAt,
    }));
  };

  const activeMeta = getFeatureMetadata(activeFeature);
  const endpointConfig = R26_BATCH16_ENDPOINTS[activeFeature];
  const activeEndpoint = aliasRouteEnabled
    ? endpointConfig.alias
    : endpointConfig.primary;

  return (
    <div style={styles.page}>
      <div style={styles.container}>
        <header style={styles.header}>
          <div>
            <h1 style={styles.title}>R26 Batch 16 Production CRUD Console</h1>
            <p style={styles.subtitle}>
              {activeMeta.key}: {activeMeta.label} —{' '}
              <code>{activeEndpoint}</code> (alias:{' '}
              <code>{endpointConfig.alias}</code>)
            </p>
          </div>
          <div style={styles.toolbar}>
            <button
              type="button"
              data-testid="r26-batch16-route-toggle"
              style={styles.buttonSecondary}
              onClick={() => setAliasRouteEnabled((prev) => !prev)}
              disabled={loading || mutating}
            >
              {aliasRouteEnabled ? 'Use Primary Route' : 'Use Alias Route'}
            </button>
            <button
              type="button"
              style={styles.buttonSecondary}
              onClick={() => void loadRecords(activeFeature)}
              disabled={loading || mutating}
            >
              Refresh List
            </button>
            <button
              type="button"
              style={styles.buttonWarning}
              onClick={() => void handleToggleDegradedMode()}
              disabled={mutating}
            >
              {degradedMode ? 'Disable Degraded Mode' : 'Enable Degraded Mode'}
            </button>
            <button
              type="button"
              style={styles.buttonSecondary}
              onClick={() => void handleInspectSse()}
              disabled={mutating}
            >
              Inspect SSE Snapshot
            </button>
          </div>
        </header>

        <section
          aria-label="Usage Counters"
          data-testid="r26-batch16-usage-counters"
          style={styles.usageBar}
        >
          <strong>Usage Counters:</strong>
          <span style={styles.usageChip}>
            Requests: <code>{usageCounters.requests}</code>
          </span>
          <span style={styles.usageChip}>
            Creates: <code>{usageCounters.creates}</code>
          </span>
          <span style={styles.usageChip}>
            Updates: <code>{usageCounters.updates}</code>
          </span>
          <span style={styles.usageChip}>
            Deletes: <code>{usageCounters.deletes}</code>
          </span>
          <span style={styles.usageChip}>
            Records: <code>{records.length}</code>
          </span>
          <span style={styles.usageChip}>
            Route: <code>{aliasRouteEnabled ? 'ALIAS' : 'PRIMARY'}</code>
          </span>
        </section>

        <nav
          aria-label="R26 Batch 16 Features"
          role="tablist"
          style={styles.tabBar}
        >
          {FEATURE_CATALOG.map((feature) => {
            const isSelected = feature.key === activeFeature;
            return (
              <button
                key={feature.key}
                type="button"
                role="tab"
                aria-selected={isSelected}
                style={isSelected ? styles.tabActive : styles.tab}
                onClick={() => handleSelectFeature(feature.key)}
              >
                {feature.key} {feature.label}
              </button>
            );
          })}
        </nav>

        {degradedMode && (
          <div
            role="status"
            data-testid="r26-batch16-degraded-banner"
            style={styles.bannerDegraded}
          >
            [SES-2] Degraded Mode Active for {activeFeature}: fallback execution
            path is engaged. Non-critical writes and async syncs may be queued.
          </div>
        )}

        {(loading || mutating) && (
          <div
            role="status"
            aria-busy="true"
            data-testid="r26-batch16-loading-status"
            style={styles.loadingBar}
          >
            {loading
              ? `Loading ${activeFeature} records...`
              : `Applying operation on ${activeFeature}...`}
          </div>
        )}

        {errorBanner && (
          <div
            role="alert"
            data-testid="r26-batch16-error-banner"
            style={styles.bannerError}
          >
            <strong>
              {errorBanner.status !== undefined
                ? `HTTP ${errorBanner.status}: `
                : 'Error: '}
            </strong>
            {errorBanner.message}
          </div>
        )}

        {successBanner && (
          <div
            role="status"
            data-testid="r26-batch16-success-banner"
            style={styles.bannerSuccess}
          >
            <div>
              <strong>Success:</strong> {successBanner.message}
            </div>
            {successBanner.record && (
              <div style={{ marginTop: '6px', fontSize: '12px' }}>
                ID: <code>{successBanner.record.id}</code> | Status:{' '}
                <code>{successBanner.record.status}</code> | Version:{' '}
                <code>v{successBanner.record.version}</code> | SHA-256:{' '}
                <code>{successBanner.record.auditChecksum}</code>
              </div>
            )}
          </div>
        )}

        <R26FeatureControlPanel
          key={activeFeature}
          featureKey={activeFeature}
          featureLabel={activeMeta.label}
          featureDescription={activeMeta.description}
          fields={activeMeta.fields}
          records={records}
          loading={loading}
          mutating={mutating}
          conflictMessage={
            errorBanner?.status === 409 ? errorBanner.message : null
          }
          idempotencyKey={idempotencyKey}
          onIdempotencyKeyChange={setIdempotencyKey}
          defaultTemplate={activeMeta.defaultTemplate}
          onCreate={handleCreate}
          onUpdate={handleUpdate}
          onDelete={handleDelete}
          onReload={() => loadRecords(activeFeature)}
          onStreamCheckpoints={handleStreamCheckpoints}
          recordTestIdPrefix="r26-batch16-record"
          emptyStateTestId="r26-batch16-empty-state"
        />

        {sseSnapshot && (
          <section
            style={styles.card}
            data-testid="r26-batch16-sse-snapshot"
            aria-label="SSE Stream Snapshot"
          >
            <h2 style={styles.sectionTitle}>
              SSE Stream Snapshot ({activeFeature}) — HTTP {sseSnapshot.status}
            </h2>
            <p style={styles.subtitle}>
              Captured at {sseSnapshot.fetchedAt} ({sseSnapshot.events.length}{' '}
              event frame{sseSnapshot.events.length === 1 ? '' : 's'})
            </p>
            <pre style={styles.codeBlock}>
              {sseSnapshot.raw || '(empty stream snapshot)'}
            </pre>
          </section>
        )}
      </div>
    </div>
  );
};

export default R26Batch16ConsolePage;
