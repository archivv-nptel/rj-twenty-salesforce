import {
  useCallback,
  useEffect,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react';

import {
  R26Batch14ApiError,
  R26_BATCH14_ENDPOINTS,
  createR26Batch14Record,
  deleteR26Batch14Record,
  fetchR26Batch14SseSnapshot,
  listR26Batch14Records,
  toggleR26Batch14DegradedMode,
  updateR26Batch14Record,
  type R26Batch14FeatureKey,
  type R26Batch14SseSnapshot,
  type R26Batch14StateRecord,
} from '../api/r26Batch14Client';

interface ErrorBannerState {
  readonly status?: number;
  readonly message: string;
}

interface SuccessBannerState {
  readonly message: string;
  readonly record?: R26Batch14StateRecord;
}

interface UsageCounters {
  readonly requests: number;
  readonly creates: number;
  readonly updates: number;
  readonly deletes: number;
}

export interface R26Batch14ConsolePageProps {
  readonly baseUrl?: string;
  readonly authToken?: string;
  readonly initialFeature?: R26Batch14FeatureKey;
  readonly useAlias?: boolean;
  readonly initialRecords?: readonly R26Batch14StateRecord[];
  readonly initialLoading?: boolean;
  readonly initialDegradedMode?: boolean;
  readonly initialError?: ErrorBannerState | null;
  readonly initialSuccess?: SuccessBannerState | null;
  readonly initialUsageCount?: number;
}

interface Batch14FeatureMetadata {
  readonly key: R26Batch14FeatureKey;
  readonly label: string;
  readonly description: string;
  readonly defaultTemplate: Record<string, unknown>;
}

const FEATURE_CATALOG: readonly Batch14FeatureMetadata[] = [
  {
    key: 'R26-F66',
    label: 'Partner & Channel PRM Deal-Registration Portal',
    description:
      'Channel partner portal managing deal registrations, conflict checks, tier-based margin protection, and approval SLAs across reseller ecosystems.',
    defaultTemplate: {
      partnerId: 'prt-emea-6601',
      dealName: 'Acme Corp Global Expansion',
      estimatedArrUsd: 185000,
      registrationStatus: 'PENDING_REVIEW',
      protectionWindowDays: 90,
      region: 'EMEA',
      currency: 'USD',
    },
  },
  {
    key: 'R26-F67',
    label: 'Customer-Success Renewal Playbooks & Health Timeline',
    description:
      'Renewal orchestration workbench combining multi-factor account health timelines, automated QBR playbooks, and expansion risk triggers.',
    defaultTemplate: {
      accountId: 'acc-ent-6701',
      renewalDate: '2027-03-31',
      contractedArrUsd: 420000,
      healthScore: 84,
      playbookKey: 'ENTERPRISE_90D_RENEWAL',
      riskBand: 'LOW',
      milestones: ['exec_alignment', 'usage_audit', 'commercial_proposal'],
    },
  },
  {
    key: 'R26-F68',
    label: 'Real-Time Fuzzy Deduplication & Golden-Record Merge',
    description:
      'Streaming entity-resolution engine detecting duplicate accounts and contacts via trigram/Jaro-Winkler scoring with deterministic golden-record survivorship.',
    defaultTemplate: {
      entityType: 'ACCOUNT',
      primaryRecordId: 'acc-gold-6801',
      duplicateRecordIds: ['acc-dup-6802', 'acc-dup-6803'],
      matchScore: 0.94,
      matchStrategy: 'DOMAIN_AND_FUZZY_NAME',
      survivorshipPolicy: 'MOST_RECENT_VERIFIED',
      autoMergeApproved: false,
    },
  },
  {
    key: 'R26-F69',
    label: 'Bidirectional Warehouse Reverse-ETL (Snowflake/BQ/CH)',
    description:
      'Bi-directional sync pipeline connecting Snowflake, BigQuery, and ClickHouse marts with CRM objects using cursor checkpoints and schema-drift guards.',
    defaultTemplate: {
      connectorType: 'SNOWFLAKE',
      sourceTable: 'analytics.crm_account_scores',
      targetObject: 'company',
      syncDirection: 'BIDIRECTIONAL',
      scheduleCron: '0 */2 * * *',
      cursorField: 'updated_at',
      batchSize: 500,
    },
  },
  {
    key: 'R26-F70',
    label: 'Autonomous Web/Filing Account Enrichment Worker',
    description:
      'Asynchronous worker harvesting public corporate filings, domain signals, and firmographic updates to enrich account records with cited provenance.',
    defaultTemplate: {
      accountId: 'acc-ent-7001',
      domain: 'acme-industrial.example',
      enrichmentSources: ['SEC_EDGAR', 'PUBLIC_WEB', 'REGISTRY_FILINGS'],
      fieldsRequested: ['employeeCount', 'annualRevenueUsd', 'headquarters'],
      confidenceThreshold: 0.85,
      dryRun: false,
    },
  },
];

const getFeatureMetadata = (
  featureKey: R26Batch14FeatureKey,
): Batch14FeatureMetadata => {
  const found = FEATURE_CATALOG.find((item) => item.key === featureKey);
  return found ?? FEATURE_CATALOG[0];
};

const formatJsonTemplate = (featureKey: R26Batch14FeatureKey): string =>
  JSON.stringify(getFeatureMetadata(featureKey).defaultTemplate, null, 2);

const makeDefaultIdempotencyKey = (featureKey: R26Batch14FeatureKey): string =>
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
  buttonPrimary: {
    padding: '8px 14px',
    borderRadius: '6px',
    border: 'none',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    cursor: 'pointer',
    fontSize: '13px',
    fontWeight: 600,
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
  buttonDanger: {
    padding: '6px 10px',
    borderRadius: '6px',
    border: '1px solid #fca5a5',
    backgroundColor: '#fef2f2',
    color: '#b91c1c',
    cursor: 'pointer',
    fontSize: '12px',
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
  grid: {
    display: 'grid',
    gridTemplateColumns: 'minmax(300px, 1fr) minmax(420px, 1.6fr)',
    gap: '16px',
    alignItems: 'start',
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
  label: {
    display: 'block',
    fontSize: '12px',
    fontWeight: 600,
    color: '#334155',
    marginBottom: '4px',
  },
  input: {
    width: '100%',
    padding: '8px 10px',
    borderRadius: '6px',
    border: '1px solid #cbd5e1',
    fontSize: '13px',
    boxSizing: 'border-box',
    fontFamily: 'monospace',
  },
  textarea: {
    width: '100%',
    minHeight: '150px',
    padding: '10px',
    borderRadius: '6px',
    border: '1px solid #cbd5e1',
    fontSize: '12px',
    fontFamily: 'monospace',
    boxSizing: 'border-box',
    resize: 'vertical',
  },
  recordItem: {
    border: '1px solid #e2e8f0',
    borderRadius: '8px',
    padding: '12px',
    backgroundColor: '#f8fafc',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  recordMeta: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '10px',
    fontSize: '12px',
    color: '#334155',
  },
  badge: {
    display: 'inline-block',
    padding: '2px 8px',
    borderRadius: '999px',
    backgroundColor: '#e0e7ff',
    color: '#3730a3',
    fontWeight: 600,
    fontSize: '11px',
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
  emptyState: {
    padding: '24px 16px',
    textAlign: 'center',
    color: '#64748b',
    border: '1px dashed #cbd5e1',
    borderRadius: '8px',
    fontSize: '13px',
  },
};

const toErrorBanner = (err: unknown): ErrorBannerState => {
  if (err instanceof R26Batch14ApiError) {
    return { status: err.status, message: err.message };
  }
  if (err instanceof Error) {
    return { message: err.message };
  }
  return { message: 'An unexpected error occurred.' };
};

export const R26Batch14ConsolePage = ({
  baseUrl,
  authToken,
  initialFeature = 'R26-F66',
  useAlias = false,
  initialRecords = [],
  initialLoading = false,
  initialDegradedMode = false,
  initialError = null,
  initialSuccess = null,
  initialUsageCount = 0,
}: R26Batch14ConsolePageProps) => {
  const [activeFeature, setActiveFeature] =
    useState<R26Batch14FeatureKey>(initialFeature);
  const [aliasRouteEnabled, setAliasRouteEnabled] = useState<boolean>(useAlias);
  const [records, setRecords] =
    useState<readonly R26Batch14StateRecord[]>(initialRecords);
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

  const [createJson, setCreateJson] = useState<string>(() =>
    formatJsonTemplate(initialFeature),
  );
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    makeDefaultIdempotencyKey(initialFeature),
  );

  const [editingRecordId, setEditingRecordId] = useState<string | null>(null);
  const [editJson, setEditJson] = useState<string>('');
  const [editExpectedVersion, setEditExpectedVersion] = useState<string>('1');

  const [sseSnapshot, setSseSnapshot] = useState<R26Batch14SseSnapshot | null>(
    null,
  );

  const loadRecords = useCallback(
    async (featureKey: R26Batch14FeatureKey) => {
      setLoading(true);
      setErrorBanner(null);
      try {
        const result = await listR26Batch14Records(featureKey, {
          baseUrl,
          authToken,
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
    [aliasRouteEnabled, authToken, baseUrl],
  );

  useEffect(() => {
    void loadRecords(activeFeature);
  }, [activeFeature, loadRecords]);

  const handleSelectFeature = (featureKey: R26Batch14FeatureKey) => {
    setActiveFeature(featureKey);
    setCreateJson(formatJsonTemplate(featureKey));
    setIdempotencyKey(makeDefaultIdempotencyKey(featureKey));
    setEditingRecordId(null);
    setEditJson('');
    setSseSnapshot(null);
    setErrorBanner(null);
    setSuccessBanner(null);
  };

  const handleCreateSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorBanner(null);
    setSuccessBanner(null);

    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(createJson) as unknown;
    } catch {
      setErrorBanner({
        status: 400,
        message: 'Create payload must be valid JSON.',
      });
      return;
    }

    if (
      typeof parsedPayload !== 'object' ||
      parsedPayload === null ||
      Array.isArray(parsedPayload)
    ) {
      setErrorBanner({
        status: 400,
        message: 'Create payload must be a JSON object.',
      });
      return;
    }

    setMutating(true);
    try {
      const created = await createR26Batch14Record(
        activeFeature,
        parsedPayload as Record<string, unknown>,
        idempotencyKey,
        { baseUrl, authToken, useAlias: aliasRouteEnabled },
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

  const handleStartEdit = (record: R26Batch14StateRecord) => {
    setEditingRecordId(record.id);
    setEditJson(JSON.stringify(record.payload, null, 2));
    setEditExpectedVersion(String(record.version));
    setErrorBanner(null);
  };

  const handleCancelEdit = () => {
    setEditingRecordId(null);
    setEditJson('');
  };

  const handleSaveEdit = async (recordId: string) => {
    setErrorBanner(null);
    setSuccessBanner(null);

    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(editJson) as unknown;
    } catch {
      setErrorBanner({
        status: 400,
        message: 'Update payload must be valid JSON.',
      });
      return;
    }

    if (
      typeof parsedPayload !== 'object' ||
      parsedPayload === null ||
      Array.isArray(parsedPayload)
    ) {
      setErrorBanner({
        status: 400,
        message: 'Update payload must be a JSON object.',
      });
      return;
    }

    const parsedVersion = Number(editExpectedVersion);
    if (!Number.isInteger(parsedVersion) || parsedVersion < 0) {
      setErrorBanner({
        status: 400,
        message: 'expectedVersion must be a non-negative integer.',
      });
      return;
    }

    setMutating(true);
    try {
      const updated = await updateR26Batch14Record(
        activeFeature,
        recordId,
        parsedPayload as Record<string, unknown>,
        parsedVersion,
        { baseUrl, authToken, useAlias: aliasRouteEnabled },
      );
      setRecords((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setUsageCounters((prev) => ({
        ...prev,
        requests: prev.requests + 1,
        updates: prev.updates + 1,
      }));
      setEditingRecordId(null);
      setEditJson('');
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
      await deleteR26Batch14Record(activeFeature, recordId, {
        baseUrl,
        authToken,
        useAlias: aliasRouteEnabled,
      });
      setRecords((prev) => prev.filter((item) => item.id !== recordId));
      setUsageCounters((prev) => ({
        ...prev,
        requests: prev.requests + 1,
        deletes: prev.deletes + 1,
      }));
      if (editingRecordId === recordId) {
        setEditingRecordId(null);
      }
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
      const result = await toggleR26Batch14DegradedMode(
        activeFeature,
        nextEnabled,
        {
          baseUrl,
          authToken,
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
      const snapshot = await fetchR26Batch14SseSnapshot(activeFeature, {
        baseUrl,
        authToken,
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

  const activeMeta = getFeatureMetadata(activeFeature);
  const endpointConfig = R26_BATCH14_ENDPOINTS[activeFeature];
  const activeEndpoint = aliasRouteEnabled
    ? endpointConfig.alias
    : endpointConfig.primary;

  return (
    <div style={styles.page}>
      <div style={styles.container}>
        <header style={styles.header}>
          <div>
            <h1 style={styles.title}>R26 Batch 14 Production CRUD Console</h1>
            <p style={styles.subtitle}>
              {activeMeta.key}: {activeMeta.label} —{' '}
              <code>{activeEndpoint}</code> (alias:{' '}
              <code>{endpointConfig.alias}</code>)
            </p>
          </div>
          <div style={styles.toolbar}>
            <button
              type="button"
              data-testid="r26-batch14-route-toggle"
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
          data-testid="r26-batch14-usage-counters"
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
          aria-label="R26 Batch 14 Features"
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
            data-testid="r26-batch14-degraded-banner"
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
            data-testid="r26-batch14-loading-status"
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
            data-testid="r26-batch14-error-banner"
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
            data-testid="r26-batch14-success-banner"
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

        <div style={styles.grid}>
          <section style={styles.card} aria-label="Create Record">
            <h2 style={styles.sectionTitle}>Create {activeFeature} Record</h2>
            <p style={styles.subtitle}>{activeMeta.description}</p>
            <form onSubmit={(event) => void handleCreateSubmit(event)}>
              <div style={{ marginBottom: '12px' }}>
                <label
                  htmlFor="r26-batch14-idempotency-key"
                  style={styles.label}
                >
                  Idempotency-Key
                </label>
                <input
                  id="r26-batch14-idempotency-key"
                  type="text"
                  value={idempotencyKey}
                  onChange={(event) => setIdempotencyKey(event.target.value)}
                  style={styles.input}
                  required
                />
              </div>

              <div style={{ marginBottom: '12px' }}>
                <label
                  htmlFor="r26-batch14-create-payload"
                  style={styles.label}
                >
                  JSON Payload
                </label>
                <textarea
                  id="r26-batch14-create-payload"
                  value={createJson}
                  onChange={(event) => setCreateJson(event.target.value)}
                  style={styles.textarea}
                />
              </div>

              <div style={styles.toolbar}>
                <button
                  type="submit"
                  style={styles.buttonPrimary}
                  disabled={mutating}
                >
                  Create Record
                </button>
                <button
                  type="button"
                  style={styles.buttonSecondary}
                  onClick={() =>
                    setCreateJson(formatJsonTemplate(activeFeature))
                  }
                >
                  Reset Template
                </button>
              </div>
            </form>
          </section>

          <section style={styles.card} aria-label="Live Records">
            <h2 style={styles.sectionTitle}>Live Records ({records.length})</h2>

            {!loading && records.length === 0 ? (
              <div
                data-testid="r26-batch14-empty-state"
                style={styles.emptyState}
              >
                No records found for {activeFeature}. Use the Create form to
                insert a new record.
              </div>
            ) : (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                {records.map((record) => {
                  const isEditing = editingRecordId === record.id;
                  return (
                    <article
                      key={record.id}
                      data-testid={`r26-batch14-record-${record.id}`}
                      style={styles.recordItem}
                    >
                      <div style={styles.recordMeta}>
                        <span>
                          <strong>ID:</strong> <code>{record.id}</code>
                        </span>
                        <span style={styles.badge}>{record.status}</span>
                        <span>
                          <strong>Version:</strong> v{record.version}
                        </span>
                        <span>
                          <strong>SHA-256:</strong>{' '}
                          <code>{record.auditChecksum}</code>
                        </span>
                      </div>

                      {isEditing ? (
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '8px',
                          }}
                        >
                          <div>
                            <label
                              htmlFor={`r26-batch14-expected-version-${record.id}`}
                              style={styles.label}
                            >
                              Expected Version (Optimistic Lock)
                            </label>
                            <input
                              id={`r26-batch14-expected-version-${record.id}`}
                              type="number"
                              min={0}
                              value={editExpectedVersion}
                              onChange={(event) =>
                                setEditExpectedVersion(event.target.value)
                              }
                              style={styles.input}
                            />
                          </div>
                          <div>
                            <label
                              htmlFor={`r26-batch14-edit-payload-${record.id}`}
                              style={styles.label}
                            >
                              Updated Payload JSON
                            </label>
                            <textarea
                              id={`r26-batch14-edit-payload-${record.id}`}
                              value={editJson}
                              onChange={(event) =>
                                setEditJson(event.target.value)
                              }
                              style={styles.textarea}
                            />
                          </div>
                          <div style={styles.toolbar}>
                            <button
                              type="button"
                              style={styles.buttonPrimary}
                              onClick={() => void handleSaveEdit(record.id)}
                              disabled={mutating}
                            >
                              Save Update
                            </button>
                            <button
                              type="button"
                              style={styles.buttonSecondary}
                              onClick={handleCancelEdit}
                              disabled={mutating}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <pre style={styles.codeBlock}>
                            {JSON.stringify(record.payload, null, 2)}
                          </pre>
                          <div style={styles.toolbar}>
                            <button
                              type="button"
                              style={styles.buttonSecondary}
                              onClick={() => handleStartEdit(record)}
                              disabled={mutating}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              style={styles.buttonDanger}
                              onClick={() => void handleDelete(record.id)}
                              disabled={mutating}
                            >
                              Delete
                            </button>
                          </div>
                        </>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {sseSnapshot && (
          <section
            style={styles.card}
            data-testid="r26-batch14-sse-snapshot"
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

export default R26Batch14ConsolePage;
