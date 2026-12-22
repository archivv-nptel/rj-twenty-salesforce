import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F11',
    label: 'Telemetry & Usage Metering',
    description:
      'R07 telemetry error capture, usage metering hooks, quota counters, and error-budget sampling policies.',
    defaultTemplate: {
      serviceName: 'twenty-crm-api',
      metricType: 'API_USAGE',
      errorBudgetRemaining: 0.994,
      tokensConsumed: 48200,
      samplingRate: 0.25,
    },
  },
  {
    key: 'R26-F12',
    label: 'Typed MCP Server Contract',
    description:
      'Typed Model Context Protocol server tool schemas, JSON Schema validation contracts, and execution limits.',
    defaultTemplate: {
      serverName: 'twenty-crm-mcp',
      protocolVersion: '2026-03-26',
      toolName: 'crm.opportunities.upsert',
      strictJsonSchema: true,
      maxConcurrency: 16,
    },
  },
  {
    key: 'R26-F13',
    label: 'CloudEvents Workflow Bridge',
    description:
      'R03 CloudEvents v1.0 durable workflow bridge subscriptions, dead-letter queues, and retry policies.',
    defaultTemplate: {
      specversion: '1.0',
      type: 'com.twenty.crm.deal.stage_changed',
      source: '/crm/workspaces/prod-01',
      workflowEngine: 'temporal',
      retryPolicy: { maxAttempts: 5, backoffMs: 1000 },
    },
  },
  {
    key: 'R26-F14',
    label: 'Hybrid Search Adapter',
    description:
      'R24 hybrid lexical + vector search adapter configurations, BM25/embedding weights, and cross-encoder reranking.',
    defaultTemplate: {
      adapterName: 'pgvector-bm25-primary',
      indexName: 'crm_entities_v3',
      lexicalWeight: 0.4,
      vectorWeight: 0.6,
      topK: 25,
      rerankModel: 'cross-encoder-v2',
    },
  },
  {
    key: 'R26-F15',
    label: 'Contract & Load CI Suite',
    description:
      'Automated contract, load, and regression CI quality gates, latency budgets, and release verification runs.',
    defaultTemplate: {
      suiteName: 'r26-release-gate',
      targetVus: 250,
      p95LatencyBudgetMs: 180,
      contractSchemaCheck: true,
      regressionThresholdPct: 2.5,
    },
  },
];
type R26Batch3ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch3ConsolePage = (props: R26Batch3ConsolePageProps) => (
  <R26ConsolePage {...props} batch={3} catalog={FEATURE_CATALOG} />
);
