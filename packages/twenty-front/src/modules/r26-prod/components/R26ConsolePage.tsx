import { t } from '@lingui/core/macro';
import { doNotTranslate } from 'twenty-shared/i18n';
import { useEffect, useState, type CSSProperties } from 'react';

import {
  R26ApiError,
  R26_ENDPOINTS,
  createR26Record,
  importIntentEntry,
  deleteR26Record,
  fetchR26SseSnapshot,
  listR26Records,
  toggleR26DegradedMode,
  updateR26Record,
  type R26FeatureKey,
  type R26SseSnapshot,
  type R26StateRecord,
} from '../api/r26Client';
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
  readonly record?: R26StateRecord;
}

interface UsageCounters {
  readonly requests: number;
  readonly creates: number;
  readonly updates: number;
  readonly deletes: number;
}

export interface R26ConsolePageProps {
  readonly catalog: readonly R26FeatureMetadata[];
  readonly batch: number;
  readonly baseUrl?: string;
  readonly authToken?: string;
  readonly apiKey?: string;
  readonly initialFeature?: R26FeatureKey;
  readonly useAlias?: boolean;
  readonly initialRecords?: readonly R26StateRecord[];
  readonly initialLoading?: boolean;
  readonly initialDegradedMode?: boolean;
  readonly initialError?: ErrorBannerState | null;
  readonly initialSuccess?: SuccessBannerState | null;
  readonly initialUsageCount?: number;
}

export interface R26FeatureMetadata {
  readonly key: R26FeatureKey;
  readonly label: string;
  readonly description: string;
  readonly defaultTemplate: Record<string, unknown>;
  readonly fields?: readonly R26FormFieldDefinition[];
}

const makeDefaultIdempotencyKey = (featureKey: R26FeatureKey): string =>
  `${featureKey.toLowerCase()}-req-${crypto.randomUUID()}`;

const styles: Record<string, CSSProperties> = {
  page: {
    fontFamily: doNotTranslate(
      'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    ),
    color: 'var(--t-font-color-primary, CanvasText)',
    backgroundColor: 'var(--t-background-secondary, Canvas)',
    minHeight: '100vh',
    padding: '24px',
    boxSizing: 'border-box',
  },
  container: {
    maxWidth: '1160px',
    margin: doNotTranslate('0 auto'),
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  header: {
    backgroundColor: 'var(--t-background-primary, Canvas)',
    border: '1px solid var(--t-border-color-medium, ButtonBorder)',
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
    color: 'var(--t-font-color-primary, CanvasText)',
  },
  subtitle: {
    margin: '4px 0 0',
    fontSize: '13px',
    color: 'var(--t-font-color-secondary, CanvasText)',
  },
  usageBar: {
    backgroundColor: 'var(--t-background-primary, Canvas)',
    border: '1px solid var(--t-border-color-medium, ButtonBorder)',
    borderRadius: '8px',
    padding: '10px 16px',
    display: 'flex',
    flexWrap: 'wrap',
    gap: '16px',
    alignItems: 'center',
    fontSize: '12px',
    color: 'var(--t-font-color-primary, CanvasText)',
  },
  usageChip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    padding: '3px 10px',
    borderRadius: '999px',
    backgroundColor: 'var(--t-background-tertiary, Canvas)',
    color: 'var(--t-font-color-primary, CanvasText)',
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
    border: '1px solid var(--t-border-color-strong, ButtonBorder)',
    backgroundColor: 'var(--t-background-primary, Canvas)',
    color: 'var(--t-font-color-primary, CanvasText)',
    cursor: 'pointer',
    fontSize: '13px',
    fontWeight: 600,
  },
  tabActive: {
    padding: '8px 14px',
    borderRadius: '8px',
    border: '1px solid var(--t-color-blue, ButtonBorder)',
    backgroundColor: 'var(--t-color-blue, Highlight)',
    color: 'var(--t-font-color-on-accent, HighlightText)',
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
    border: '1px solid var(--t-border-color-strong, ButtonBorder)',
    backgroundColor: 'var(--t-background-primary, Canvas)',
    color: 'var(--t-font-color-primary, CanvasText)',
    cursor: 'pointer',
    fontSize: '13px',
    fontWeight: 600,
  },
  buttonWarning: {
    padding: '8px 14px',
    borderRadius: '6px',
    border: '1px solid var(--t-color-orange, ButtonBorder)',
    backgroundColor: 'var(--t-background-transparent-orange, Canvas)',
    color: 'var(--t-font-color-primary, CanvasText)',
    cursor: 'pointer',
    fontSize: '13px',
    fontWeight: 600,
  },
  bannerDegraded: {
    backgroundColor: 'var(--t-background-transparent-orange, Canvas)',
    border: '1px solid var(--t-color-orange, ButtonBorder)',
    color: 'var(--t-font-color-primary, CanvasText)',
    borderRadius: '8px',
    padding: '12px 16px',
    fontSize: '13px',
    fontWeight: 600,
  },
  bannerError: {
    backgroundColor: 'var(--t-background-danger, Canvas)',
    border: '1px solid var(--t-color-red, ButtonBorder)',
    color: 'var(--t-font-color-danger, CanvasText)',
    borderRadius: '8px',
    padding: '12px 16px',
    fontSize: '13px',
  },
  bannerSuccess: {
    backgroundColor: 'var(--t-background-transparent-success, Canvas)',
    border: '1px solid var(--t-color-green, ButtonBorder)',
    color: 'var(--t-color-green, CanvasText)',
    borderRadius: '8px',
    padding: '12px 16px',
    fontSize: '13px',
  },
  loadingBar: {
    backgroundColor: 'var(--t-background-transparent-blue, Canvas)',
    border: '1px solid var(--t-border-color-blue, ButtonBorder)',
    color: 'var(--t-color-blue, CanvasText)',
    borderRadius: '8px',
    padding: '10px 14px',
    fontSize: '13px',
    fontWeight: 500,
  },
  card: {
    backgroundColor: 'var(--t-background-primary, Canvas)',
    border: '1px solid var(--t-border-color-medium, ButtonBorder)',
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
    color: 'var(--t-font-color-primary, CanvasText)',
  },
  codeBlock: {
    margin: 0,
    padding: '10px',
    backgroundColor: 'var(--t-background-inverted-primary, Highlight)',
    color: 'var(--t-font-color-inverted, HighlightText)',
    borderRadius: '6px',
    fontSize: '12px',
    fontFamily: 'monospace',
    overflowX: 'auto',
    whiteSpace: 'pre-wrap',
  },
};

const toErrorBanner = (err: unknown): ErrorBannerState => {
  if (err instanceof R26ApiError) {
    return { status: err.status, message: err.message };
  }
  if (err instanceof Error) {
    return { message: err.message };
  }
  return { message: t`An unexpected error occurred.` };
};

export const R26ConsolePage = ({
  catalog,
  batch,
  options,
}: Pick<R26ConsolePageProps, 'catalog' | 'batch'> & {
  options: Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
}) => {
  const {
    baseUrl,
    authToken,
    apiKey,
    initialFeature = catalog.find(
      (feature) =>
        feature.key ===
        new URLSearchParams(globalThis.location?.search).get('feature'),
    )?.key ?? catalog[0].key,
    useAlias = false,
    initialRecords = [],
    initialLoading = false,
    initialDegradedMode = false,
    initialError = null,
    initialSuccess = null,
    initialUsageCount = 0,
  } = options;
  const [activeFeature, setActiveFeature] =
    useState<R26FeatureKey>(initialFeature);
  const [aliasRouteEnabled, setAliasRouteEnabled] = useState<boolean>(useAlias);
  const [records, setRecords] =
    useState<readonly R26StateRecord[]>(initialRecords);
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
  const [sseSnapshot, setSseSnapshot] = useState<R26SseSnapshot | null>(null);

  const [refreshCount, setRefreshCount] = useState(0);
  const refresh = () => setRefreshCount((count) => count + 1);
  useEffect(() => {
    const request = new AbortController();
    const loadRecords = async () => {
      setLoading(true);
      setErrorBanner(null);
      try {
        const result = await listR26Records(activeFeature, {
          signal: request.signal,
          baseUrl,
          authToken,
          apiKey,
          useAlias: aliasRouteEnabled,
        });
        if (request.signal.aborted) {
          return;
        }
        setRecords(result.items);
        setDegradedMode(result.degradedMode);
        setUsageCounters((prev) => ({ ...prev, requests: prev.requests + 1 }));
      } catch (err: unknown) {
        if (!request.signal.aborted) {
          setErrorBanner(toErrorBanner(err));
        }
      } finally {
        if (!request.signal.aborted) {
          setLoading(false);
        }
      }
    };
    void loadRecords();
    return () => request.abort();
  }, [
    activeFeature,
    aliasRouteEnabled,
    apiKey,
    authToken,
    baseUrl,
    refreshCount,
  ]);

  const handleSelectFeature = (featureKey: R26FeatureKey) => {
    if (activeFeature === featureKey || mutating) {
      return;
    }
    setRecords([]);
    setDegradedMode(false);
    setActiveFeature(featureKey);
    setIdempotencyKey(makeDefaultIdempotencyKey(featureKey));
    setSseSnapshot(null);
    setErrorBanner(null);
    setSuccessBanner(null);
  };

  const handleCreate = async (
    payload: Record<string, unknown>,
    key: string,
    streamEntry?: string,
  ) => {
    setErrorBanner(null);
    setSuccessBanner(null);
    setMutating(true);
    try {
      const created =
        streamEntry && activeFeature === 'R26-F62'
          ? await importIntentEntry(streamEntry, {
              baseUrl,
              authToken,
              apiKey,
              useAlias: aliasRouteEnabled,
            })
          : await createR26Record(activeFeature, payload, key, {
              baseUrl,
              authToken,
              apiKey,
              useAlias: aliasRouteEnabled,
            });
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
        message: t`Created record ${created.id}`,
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
      const updated = await updateR26Record(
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
        message: t`Updated record ${updated.id} to version ${updated.version}`,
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
      await deleteR26Record(activeFeature, recordId, {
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
        message: t`Deleted record ${recordId}`,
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
      const result = await toggleR26DegradedMode(activeFeature, nextEnabled, {
        baseUrl,
        authToken,
        apiKey,
        useAlias: aliasRouteEnabled,
      });
      setDegradedMode(result.degradedMode);
      setUsageCounters((prev) => ({ ...prev, requests: prev.requests + 1 }));
      setSuccessBanner({
        message: result.degradedMode
          ? t`Degraded mode enabled for ${activeFeature}`
          : t`Degraded mode disabled for ${activeFeature}`,
      });
    } catch (err: unknown) {
      setErrorBanner(toErrorBanner(err));
    } finally {
      setMutating(false);
    }
  };

  const handleInspectSse = async () => {
    if (!records.length) {
      setErrorBanner({ message: t`Select a saved record first.` });
      return;
    }
    setErrorBanner(null);
    setMutating(true);
    try {
      const snapshot = await fetchR26SseSnapshot(activeFeature, records[0].id, {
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

  const handleStreamCheckpoints = async (
    recordId: string,
  ): Promise<readonly R26CheckpointEvent[]> => {
    const snapshot = await fetchR26SseSnapshot(activeFeature, recordId, {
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

  const activeMeta = catalog.find((entry) => entry.key === activeFeature);
  if (!activeMeta) {
    throw new Error(t`Feature does not belong to this batch`);
  }
  const fields =
    activeMeta.fields ??
    Object.entries(activeMeta.defaultTemplate).flatMap<R26FormFieldDefinition>(
      ([name, value]) => {
        const label = name
          .replace(/([A-Z])/g, ' $1')
          .replace(/^./, (first) => first.toUpperCase())
          .replace(/\bCrm\b/g, doNotTranslate('CRM'))
          .replace(/\bId\b/g, doNotTranslate('ID'));
        if (
          typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean'
        ) {
          return [
            {
              name,
              label,
              type:
                typeof value === 'string'
                  ? 'text'
                  : typeof value === 'number'
                    ? 'number'
                    : 'boolean',
              required: value === '',
              sensitive: [
                'plaintextSecret',
                'transientOAuthToken',
                'zedToken',
                'stripeWebhookSignature',
              ].includes(name),
              defaultValue: value,
            },
          ];
        }
        return [];
      },
    );

  const endpointConfig = R26_ENDPOINTS[activeFeature];
  const activeEndpoint = aliasRouteEnabled
    ? endpointConfig.alias
    : endpointConfig.primary;

  return (
    <div style={styles.page}>
      <div style={styles.container}>
        <header style={styles.header}>
          <div>
            <h1
              style={styles.title}
            >{t`R26 Batch ${batch} Production CRUD Console`}</h1>
            <p style={styles.subtitle}>
              {activeMeta.key}: {activeMeta.label} —{' '}
              <code>{activeEndpoint}</code> {t`(alias:`}{' '}
              <code>{endpointConfig.alias}</code>)
            </p>
          </div>
          <div style={styles.toolbar}>
            <button
              type="button"
              data-testid={`r26-batch${batch}-route-toggle`}
              style={styles.buttonSecondary}
              onClick={() => setAliasRouteEnabled((prev) => !prev)}
              disabled={loading || mutating}
            >
              {aliasRouteEnabled ? t`Use Primary Route` : t`Use Alias Route`}
            </button>
            <button
              type="button"
              style={styles.buttonSecondary}
              onClick={refresh}
              disabled={loading || mutating}
            >
              {t`Refresh List`}{' '}
            </button>
            <button
              type="button"
              style={styles.buttonWarning}
              onClick={() => void handleToggleDegradedMode()}
              disabled={mutating}
            >
              {degradedMode
                ? t`Disable Degraded Mode`
                : t`Enable Degraded Mode`}
            </button>
            <button
              type="button"
              style={styles.buttonSecondary}
              onClick={() => void handleInspectSse()}
              disabled={mutating}
            >
              {t`Inspect SSE Snapshot`}{' '}
            </button>
          </div>
        </header>

        <section
          aria-label={t`Usage Counters`}
          data-testid={`r26-batch${batch}-usage-counters`}
          style={styles.usageBar}
        >
          <strong>{t`Usage Counters:`}</strong>
          <span style={styles.usageChip}>
            {t`Requests:`} <code>{usageCounters.requests}</code>
          </span>
          <span style={styles.usageChip}>
            {t`Creates:`} <code>{usageCounters.creates}</code>
          </span>
          <span style={styles.usageChip}>
            {t`Updates:`} <code>{usageCounters.updates}</code>
          </span>
          <span style={styles.usageChip}>
            {t`Deletes:`} <code>{usageCounters.deletes}</code>
          </span>
          <span style={styles.usageChip}>
            {t`Records:`} <code>{records.length}</code>
          </span>
          <span style={styles.usageChip}>
            {t`Route:`} <code>{aliasRouteEnabled ? t`ALIAS` : t`PRIMARY`}</code>
          </span>
        </section>

        <nav
          aria-label={t`R26 Batch ${batch} Features`}
          role="tablist"
          style={styles.tabBar}
        >
          {catalog.map((feature) => {
            const isSelected = feature.key === activeFeature;
            return (
              <button
                key={feature.key}
                type="button"
                disabled={mutating}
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
            data-testid={`r26-batch${batch}-degraded-banner`}
            style={styles.bannerDegraded}
          >
            {t`[SES-2] Degraded Mode Active for ${activeFeature}: fallback execution path is engaged. Non-critical writes and async syncs may be queued.`}{' '}
          </div>
        )}

        {(loading || mutating) && (
          <div
            role="status"
            aria-busy="true"
            data-testid={`r26-batch${batch}-loading-status`}
            style={styles.loadingBar}
          >
            {loading
              ? t`Loading ${activeFeature} records...`
              : t`Applying operation on ${activeFeature}...`}
          </div>
        )}

        {errorBanner && (
          <div
            role="alert"
            data-testid={`r26-batch${batch}-error-banner`}
            style={styles.bannerError}
          >
            <strong>
              {errorBanner.status !== undefined
                ? t`HTTP ${errorBanner.status}: `
                : t`Error: `}
            </strong>
            {errorBanner.message}
          </div>
        )}

        {successBanner && (
          <div
            role="status"
            data-testid={`r26-batch${batch}-success-banner`}
            style={styles.bannerSuccess}
          >
            <div>
              <strong>{t`Success:`}</strong> {successBanner.message}
            </div>
            {successBanner.record && (
              <div style={{ marginTop: '6px', fontSize: '12px' }}>
                {t`ID:`} <code>{successBanner.record.id}</code> {t`| Status:`}{' '}
                <code>{successBanner.record.status}</code> {t`| Version:`}{' '}
                <code>
                  {doNotTranslate('v')}
                  {successBanner.record.version}
                </code>{' '}
                {t`| SHA-256:`}{' '}
                <code>{successBanner.record.auditChecksum}</code>
              </div>
            )}
          </div>
        )}

        {activeFeature === 'R26-F62' && (
          <section style={styles.card}>
            <form
              style={styles.toolbar}
              onSubmit={(event) => {
                event.preventDefault();
                const entryId = String(
                  new FormData(event.currentTarget).get('entryId') ?? '',
                ).trim();
                if (entryId) {
                  void handleCreate({}, 'stream-' + entryId, entryId);
                }
              }}
            >
              <label htmlFor="intent-stream-id">{t`Redis stream entry ID`}</label>
              <input
                data-testid="intent-stream-id"
                id="intent-stream-id"
                name="entryId"
                required
                maxLength={33}
                pattern="[1-9][0-9]{12}-(0|[1-9][0-9]{0,18})"
              />
              <button
                style={styles.buttonSecondary}
                type="submit"
                disabled={mutating || loading}
              >{t`Import signed signals`}</button>
            </form>
            <p
              style={styles.subtitle}
            >{t`Use the event ID from the workspace stream or paste a consent receipt with matching signals in the form below.`}</p>
          </section>
        )}
        <R26FeatureControlPanel
          rateOptions={{
            baseUrl,
            authToken,
            apiKey,
            useAlias: aliasRouteEnabled,
          }}
          key={activeFeature}
          catalogOptions={{
            baseUrl,
            apiKey,
            authToken,
            useAlias: aliasRouteEnabled,
          }}
          featureKey={activeFeature}
          featureLabel={activeMeta.label}
          featureDescription={activeMeta.description}
          fields={fields}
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
          onReload={refresh}
          onStreamCheckpoints={handleStreamCheckpoints}
          recordTestIdPrefix={`r26-batch${batch}-record`}
          emptyStateTestId={`r26-batch${batch}-empty-state`}
        />

        {sseSnapshot && (
          <section
            style={styles.card}
            data-testid={`r26-batch${batch}-sse-snapshot`}
            aria-label={t`SSE Stream Snapshot`}
          >
            <h2 style={styles.sectionTitle}>
              {t`SSE Stream Snapshot (`}
              {activeFeature}
              {t`) — HTTP`} {sseSnapshot.status}
            </h2>
            <p style={styles.subtitle}>
              {sseSnapshot.events.length === 1
                ? t`Captured at ${sseSnapshot.fetchedAt} (1 event frame)`
                : t`Captured at ${sseSnapshot.fetchedAt} (${sseSnapshot.events.length} event frames)`}
            </p>
            <pre style={styles.codeBlock}>
              {sseSnapshot.raw || t`(empty stream snapshot)`}
            </pre>
          </section>
        )}
      </div>
    </div>
  );
};
