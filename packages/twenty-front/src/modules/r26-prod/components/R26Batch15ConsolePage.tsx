import { useCallback, useEffect, useState, type CSSProperties } from 'react';

import {
  R26Batch15ApiError,
  R26_BATCH15_ENDPOINTS,
  createR26Batch15Record,
  deleteR26Batch15Record,
  fetchR26Batch15SseSnapshot,
  listR26Batch15Records,
  toggleR26Batch15DegradedMode,
  updateR26Batch15Record,
  type R26Batch15FeatureKey,
  type R26Batch15SseSnapshot,
  type R26Batch15StateRecord,
} from '../api/r26Batch15Client';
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
  readonly record?: R26Batch15StateRecord;
}

interface UsageCounters {
  readonly requests: number;
  readonly creates: number;
  readonly updates: number;
  readonly deletes: number;
}

export interface R26Batch15ConsolePageProps {
  readonly baseUrl?: string;
  readonly authToken?: string;
  readonly apiKey?: string;
  readonly initialFeature?: R26Batch15FeatureKey;
  readonly useAlias?: boolean;
  readonly initialRecords?: readonly R26Batch15StateRecord[];
  readonly initialLoading?: boolean;
  readonly initialDegradedMode?: boolean;
  readonly initialError?: ErrorBannerState | null;
  readonly initialSuccess?: SuccessBannerState | null;
  readonly initialUsageCount?: number;
}

interface Batch15FeatureMetadata {
  readonly key: R26Batch15FeatureKey;
  readonly label: string;
  readonly description: string;
  readonly defaultTemplate: Record<string, unknown>;
  readonly fields: readonly R26FormFieldDefinition[];
}

const FEATURE_CATALOG: readonly Batch15FeatureMetadata[] = [
  {
    key: 'R26-F71',
    label: 'Zero-Downtime Salesforce & HubSpot One-Click Migrator',
    description:
      'Dual-write shadow migrator importing Salesforce and HubSpot objects, custom fields, and history with parity checksums and instant cutover rollback.',
    defaultTemplate: {
      sourceCrm: 'SALESFORCE',
      migrationWave: 'WAVE_1_CORE_OBJECTS',
      objects: ['Account', 'Contact', 'Opportunity'],
      cutoverMode: 'ZERO_DOWNTIME_DUAL_WRITE',
      batchSize: 500,
      parityCheckEnabled: true,
      dryRun: false,
    },
    fields: [
      {
        name: 'sourceCrm',
        label: 'Source CRM',
        type: 'select',
        required: true,
        defaultValue: 'SALESFORCE',
        options: [
          { label: 'Salesforce', value: 'SALESFORCE' },
          { label: 'HubSpot', value: 'HUBSPOT' },
        ],
      },
      {
        name: 'migrationWave',
        label: 'Migration Wave',
        type: 'text',
        required: true,
        defaultValue: 'WAVE_1_CORE_OBJECTS',
      },
      {
        name: 'cutoverMode',
        label: 'Cutover Mode',
        type: 'select',
        required: true,
        defaultValue: 'ZERO_DOWNTIME_DUAL_WRITE',
        options: [
          {
            label: 'Zero-Downtime Dual Write',
            value: 'ZERO_DOWNTIME_DUAL_WRITE',
          },
          { label: 'Shadow Read Only', value: 'SHADOW_READ_ONLY' },
          { label: 'Immediate Cutover', value: 'IMMEDIATE_CUTOVER' },
        ],
      },
      {
        name: 'batchSize',
        label: 'Batch Size',
        type: 'number',
        required: true,
        min: 1,
        max: 10000,
        defaultValue: 500,
      },
      {
        name: 'parityCheckEnabled',
        label: 'Parity Check Enabled',
        type: 'boolean',
        defaultValue: true,
      },
      {
        name: 'dryRun',
        label: 'Dry Run',
        type: 'boolean',
        defaultValue: false,
      },
    ],
  },
  {
    key: 'R26-F72',
    label: 'Granular R22 ReBAC Row, Field & Territory Security',
    description:
      'Relationship-based access control policy engine enforcing row-level ownership, field masking, and hierarchical territory visibility across CRM records.',
    defaultTemplate: {
      policyKey: 'EMEA_ENTERPRISE_TERRITORY_V2',
      objectName: 'opportunity',
      scopeType: 'ROW_FIELD_TERRITORY',
      territoryPath: 'global/emea/dach',
      allowedRoles: ['account_executive', 'regional_vp'],
      maskedFields: ['internalMarginPct', 'legalHoldNotes'],
      denyByDefault: true,
    },
    fields: [
      {
        name: 'policyKey',
        label: 'Policy Key',
        type: 'text',
        required: true,
        defaultValue: 'EMEA_ENTERPRISE_TERRITORY_V2',
      },
      {
        name: 'objectName',
        label: 'Object Name',
        type: 'text',
        required: true,
        defaultValue: 'opportunity',
      },
      {
        name: 'scopeType',
        label: 'Scope Type',
        type: 'select',
        required: true,
        defaultValue: 'ROW_FIELD_TERRITORY',
        options: [
          { label: 'Row + Field + Territory', value: 'ROW_FIELD_TERRITORY' },
          { label: 'Row Only', value: 'ROW_ONLY' },
          { label: 'Field Masking', value: 'FIELD_MASKING' },
        ],
      },
      {
        name: 'territoryPath',
        label: 'Territory Path',
        type: 'text',
        required: true,
        defaultValue: 'global/emea/dach',
      },
      {
        name: 'denyByDefault',
        label: 'Deny By Default',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    key: 'R26-F73',
    label: 'Production Revenue MCP Server for P3 Kestrel Agents',
    description:
      'Scoped Model Context Protocol server exposing audited revenue read/action tools, rate limits, and human-approval gates to P3 Kestrel agents.',
    defaultTemplate: {
      serverKey: 'kestrel-revenue-mcp-prod',
      agentClass: 'P3_KESTREL',
      enabledTools: [
        'search_opportunities',
        'forecast_rollup',
        'draft_renewal_brief',
      ],
      requireHumanApproval: true,
      maxCallsPerMinute: 120,
      auditTrailMode: 'FULL_PAYLOAD_HASH',
    },
    fields: [
      {
        name: 'serverKey',
        label: 'Server Key',
        type: 'text',
        required: true,
        defaultValue: 'kestrel-revenue-mcp-prod',
      },
      {
        name: 'agentClass',
        label: 'Agent Class',
        type: 'select',
        required: true,
        defaultValue: 'P3_KESTREL',
        options: [
          { label: 'P3 Kestrel', value: 'P3_KESTREL' },
          { label: 'Read-Only Analyst', value: 'READ_ONLY_ANALYST' },
        ],
      },
      {
        name: 'maxCallsPerMinute',
        label: 'Max Calls Per Minute',
        type: 'number',
        required: true,
        min: 1,
        max: 10000,
        defaultValue: 120,
      },
      {
        name: 'auditTrailMode',
        label: 'Audit Trail Mode',
        type: 'select',
        required: true,
        defaultValue: 'FULL_PAYLOAD_HASH',
        options: [
          { label: 'Full Payload Hash', value: 'FULL_PAYLOAD_HASH' },
          { label: 'Metadata Only', value: 'METADATA_ONLY' },
        ],
      },
      {
        name: 'requireHumanApproval',
        label: 'Require Human Approval',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    key: 'R26-F74',
    label: 'GraphQL + SQL-Over-API Read Replica for RevOps & R37',
    description:
      'Isolated read-replica gateway serving bounded GraphQL and parameterized SQL queries for RevOps dashboards and R37 analytics workloads.',
    defaultTemplate: {
      replicaPool: 'revops-r37-readonly-01',
      queryEngine: 'SQL_OVER_API',
      allowedSchemas: ['crm_gold', 'revops_marts'],
      maxRowLimit: 10000,
      statementTimeoutMs: 5000,
      readConsistency: 'EVENTUAL_MAX_2S_LAG',
    },
    fields: [
      {
        name: 'replicaPool',
        label: 'Replica Pool',
        type: 'text',
        required: true,
        defaultValue: 'revops-r37-readonly-01',
      },
      {
        name: 'queryEngine',
        label: 'Query Engine',
        type: 'select',
        required: true,
        defaultValue: 'SQL_OVER_API',
        options: [
          { label: 'SQL Over API', value: 'SQL_OVER_API' },
          { label: 'GraphQL Read Only', value: 'GRAPHQL_READ_ONLY' },
        ],
      },
      {
        name: 'maxRowLimit',
        label: 'Max Row Limit',
        type: 'number',
        required: true,
        min: 1,
        max: 100000,
        defaultValue: 10000,
      },
      {
        name: 'statementTimeoutMs',
        label: 'Statement Timeout (ms)',
        type: 'number',
        required: true,
        min: 100,
        max: 60000,
        defaultValue: 5000,
      },
      {
        name: 'readConsistency',
        label: 'Read Consistency',
        type: 'select',
        required: true,
        defaultValue: 'EVENTUAL_MAX_2S_LAG',
        options: [
          { label: 'Eventual (Max 2s Lag)', value: 'EVENTUAL_MAX_2S_LAG' },
          {
            label: 'Strong Read After Write',
            value: 'STRONG_READ_AFTER_WRITE',
          },
        ],
      },
    ],
  },
  {
    key: 'R26-F75',
    label: 'Sovereign Air-Gapped & Regional Data-Residency Shards',
    description:
      'Tenant shard placement controller enforcing EU/US/APAC residency boundaries, customer-managed KMS keys, and air-gapped egress policies.',
    defaultTemplate: {
      shardId: 'shard-eu-central-1a',
      residencyRegion: 'EU_CENTRAL_1',
      airGappedMode: true,
      kmsKeyArnAlias: 'alias/twenty-eu-cmk-prod',
      crossRegionReplication: 'DENY_ALL',
      egressAllowlist: ['internal-proxy.eu.example'],
    },
    fields: [
      {
        name: 'shardId',
        label: 'Shard ID',
        type: 'text',
        required: true,
        defaultValue: 'shard-eu-central-1a',
      },
      {
        name: 'residencyRegion',
        label: 'Residency Region',
        type: 'select',
        required: true,
        defaultValue: 'EU_CENTRAL_1',
        options: [
          { label: 'EU Central 1', value: 'EU_CENTRAL_1' },
          { label: 'US East 1', value: 'US_EAST_1' },
          { label: 'AP South 1', value: 'AP_SOUTH_1' },
        ],
      },
      {
        name: 'kmsKeyArnAlias',
        label: 'KMS Key Alias',
        type: 'text',
        required: true,
        defaultValue: 'alias/twenty-eu-cmk-prod',
      },
      {
        name: 'crossRegionReplication',
        label: 'Cross-Region Replication',
        type: 'select',
        required: true,
        defaultValue: 'DENY_ALL',
        options: [
          { label: 'Deny All', value: 'DENY_ALL' },
          { label: 'Same Sovereignty Zone', value: 'SAME_ZONE_ONLY' },
        ],
      },
      {
        name: 'airGappedMode',
        label: 'Air-Gapped Mode',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
];

const getFeatureMetadata = (
  featureKey: R26Batch15FeatureKey,
): Batch15FeatureMetadata => {
  const found = FEATURE_CATALOG.find((item) => item.key === featureKey);
  return found ?? FEATURE_CATALOG[0];
};

const makeDefaultIdempotencyKey = (featureKey: R26Batch15FeatureKey): string =>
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
  if (err instanceof R26Batch15ApiError) {
    return { status: err.status, message: err.message };
  }
  if (err instanceof Error) {
    return { message: err.message };
  }
  return { message: 'An unexpected error occurred.' };
};

export const R26Batch15ConsolePage = ({
  baseUrl,
  authToken,
  apiKey,
  initialFeature = 'R26-F71',
  useAlias = false,
  initialRecords = [],
  initialLoading = false,
  initialDegradedMode = false,
  initialError = null,
  initialSuccess = null,
  initialUsageCount = 0,
}: R26Batch15ConsolePageProps) => {
  const [activeFeature, setActiveFeature] =
    useState<R26Batch15FeatureKey>(initialFeature);
  const [aliasRouteEnabled, setAliasRouteEnabled] = useState<boolean>(useAlias);
  const [records, setRecords] =
    useState<readonly R26Batch15StateRecord[]>(initialRecords);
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
  const [sseSnapshot, setSseSnapshot] = useState<R26Batch15SseSnapshot | null>(
    null,
  );

  const loadRecords = useCallback(
    async (featureKey: R26Batch15FeatureKey) => {
      setLoading(true);
      setErrorBanner(null);
      try {
        const result = await listR26Batch15Records(featureKey, {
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

  const handleSelectFeature = (featureKey: R26Batch15FeatureKey) => {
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
      const created = await createR26Batch15Record(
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
      const updated = await updateR26Batch15Record(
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
      await deleteR26Batch15Record(activeFeature, recordId, {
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
      const result = await toggleR26Batch15DegradedMode(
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
      const snapshot = await fetchR26Batch15SseSnapshot(activeFeature, {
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
    const snapshot = await fetchR26Batch15SseSnapshot(activeFeature, {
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
  const endpointConfig = R26_BATCH15_ENDPOINTS[activeFeature];
  const activeEndpoint = aliasRouteEnabled
    ? endpointConfig.alias
    : endpointConfig.primary;

  return (
    <div style={styles.page}>
      <div style={styles.container}>
        <header style={styles.header}>
          <div>
            <h1 style={styles.title}>R26 Batch 15 Production CRUD Console</h1>
            <p style={styles.subtitle}>
              {activeMeta.key}: {activeMeta.label} —{' '}
              <code>{activeEndpoint}</code> (alias:{' '}
              <code>{endpointConfig.alias}</code>)
            </p>
          </div>
          <div style={styles.toolbar}>
            <button
              type="button"
              data-testid="r26-batch15-route-toggle"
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
          data-testid="r26-batch15-usage-counters"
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
          aria-label="R26 Batch 15 Features"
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
            data-testid="r26-batch15-degraded-banner"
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
            data-testid="r26-batch15-loading-status"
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
            data-testid="r26-batch15-error-banner"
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
            data-testid="r26-batch15-success-banner"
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
          recordTestIdPrefix="r26-batch15-record"
          emptyStateTestId="r26-batch15-empty-state"
        />

        {sseSnapshot && (
          <section
            style={styles.card}
            data-testid="r26-batch15-sse-snapshot"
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

export default R26Batch15ConsolePage;
