import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F21',
    label: 'Edge Caching & Latency',
    description:
      'Edge CDN cache policies, stale-while-revalidate windows, streaming compression, and p99 latency optimization targets.',
    defaultTemplate: {
      cachePolicy: 'stale-while-revalidate',
      ttlSeconds: 300,
      staleWhileRevalidateSeconds: 600,
      streamingCompression: 'br',
      targetP99LatencyMs: 85,
    },
  },
  {
    key: 'R26-F22',
    label: 'CRDT Multiplayer Co-Editing',
    description:
      'R11 conflict-free replicated data type (CRDT) co-editing rooms, live cursor presence throttling, and snapshot compaction rules.',
    defaultTemplate: {
      crdtEngine: 'yjs-v13',
      presenceTtlSeconds: 45,
      cursorThrottleMs: 50,
      conflictStrategy: 'LAST_WRITE_WINS_MERGED',
      snapshotCompactionIntervalMs: 30000,
    },
  },
  {
    key: 'R26-F23',
    label: 'Embedded Analytics Dashboards',
    description:
      'R37 embedded executive dashboards, row-level security query scopes, cache refresh intervals, and export format controls.',
    defaultTemplate: {
      dashboardSlug: 'exec-revenue-overview',
      refreshIntervalSeconds: 60,
      rowLevelSecurityScope: 'workspace_id',
      queryCacheTtlSeconds: 120,
      allowedExportFormats: ['csv', 'pdf', 'png'],
    },
  },
  {
    key: 'R26-F24',
    label: 'Deterministic PDF Reports',
    description:
      'R01 deterministic branded PDF report rendering, fixed layout seeds, page geometry, and audit watermark policies.',
    defaultTemplate: {
      templateVersion: 'r01-exec-report-v2',
      brandTheme: 'twenty-enterprise-light',
      pageSize: 'A4',
      deterministicSeed: 'sha256-fixed-layout-v1',
      watermarkEnabled: true,
    },
  },
  {
    key: 'R26-F25',
    label: 'Feature Flags & Rollout SDK',
    description:
      'R16 controlled rollout feature flags, percentage bucketing, segment targeting, kill switches, and SDK evaluation modes.',
    defaultTemplate: {
      flagKey: 'crm_batch5_streaming_v1',
      rolloutPercentage: 25,
      targetingSegment: 'enterprise_beta',
      killSwitchEnabled: false,
      sdkEvaluationMode: 'EDGE_LOCAL_CACHE',
    },
  },
];
type R26Batch5ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch5ConsolePage = (props: R26Batch5ConsolePageProps) => (
  <R26ConsolePage {...props} batch={5} catalog={FEATURE_CATALOG} />
);
