import { t } from '@lingui/core/macro';
import { doNotTranslate } from 'twenty-shared/i18n';
import React, { useState } from 'react';

export interface R26ProdFeatureItem {
  readonly code: string;
  readonly name: string;
}

export interface R26ProdBatchItem {
  readonly batchNumber: number;
  readonly title: string;
  readonly range: string;
  readonly routePath: string;
  readonly features: readonly R26ProdFeatureItem[];
}

export interface R26ProdHubPageProps {
  readonly initialQuery?: string;
}

export const R26_PROD_BATCHES: readonly R26ProdBatchItem[] = [
  {
    batchNumber: 1,
    get title() {
      return t`Core Revenue, Access & AI Research`;
    },
    range: doNotTranslate('R26-F01–R26-F05'),
    routePath: '/r26-prod/batch1',
    features: [
      {
        code: 'R26-F01',
        get name() {
          return t`Territory ReBAC`;
        },
      },
      {
        code: 'R26-F02',
        get name() {
          return t`Deal-to-Cash`;
        },
      },
      {
        code: 'R26-F03',
        get name() {
          return t`Account Research`;
        },
      },
      {
        code: 'R26-F04',
        get name() {
          return t`Email Edge Sync`;
        },
      },
      {
        code: 'R26-F05',
        get name() {
          return t`Revenue Forecasting`;
        },
      },
    ],
  },
  {
    batchNumber: 2,
    get title() {
      return t`Search, Dialer, Migration & AI Guardrails`;
    },
    range: doNotTranslate('R26-F06–R26-F10'),
    routePath: '/r26-prod/batch2',
    features: [
      {
        code: 'R26-F06',
        get name() {
          return t`Hybrid CRM Search`;
        },
      },
      {
        code: 'R26-F07',
        get name() {
          return t`WebRTC Sales Dialer`;
        },
      },
      {
        code: 'R26-F08',
        get name() {
          return t`Zero-Loss CRM Migrator`;
        },
      },
      {
        code: 'R26-F09',
        get name() {
          return t`AuthZed ReBAC Isolation`;
        },
      },
      {
        code: 'R26-F10',
        get name() {
          return t`AI Router & DLP Guardrails`;
        },
      },
    ],
  },
  {
    batchNumber: 3,
    get title() {
      return t`Telemetry, MCP, Events & CI Gates`;
    },
    range: doNotTranslate('R26-F11–R26-F15'),
    routePath: '/r26-prod/batch3',
    features: [
      {
        code: 'R26-F11',
        get name() {
          return t`Telemetry & Usage Metering`;
        },
      },
      {
        code: 'R26-F12',
        get name() {
          return t`Typed MCP Server Contract`;
        },
      },
      {
        code: 'R26-F13',
        get name() {
          return t`CloudEvents Workflow Bridge`;
        },
      },
      {
        code: 'R26-F14',
        get name() {
          return t`Hybrid Search Adapter`;
        },
      },
      {
        code: 'R26-F15',
        get name() {
          return t`Contract & Load CI Suite`;
        },
      },
    ],
  },
  {
    batchNumber: 4,
    get title() {
      return t`SDKs, Storage, E2EE Vault & Billing`;
    },
    range: doNotTranslate('R26-F16–R26-F20'),
    routePath: '/r26-prod/batch4',
    features: [
      {
        code: 'R26-F16',
        get name() {
          return t`OpenAPI & gRPC Typed SDKs`;
        },
      },
      {
        code: 'R26-F17',
        get name() {
          return t`Storage Partitioning & Backup`;
        },
      },
      {
        code: 'R26-F18',
        get name() {
          return t`Zero-Knowledge E2EE Vault`;
        },
      },
      {
        code: 'R26-F19',
        get name() {
          return t`Zero-Friction Importer & Templates`;
        },
      },
      {
        code: 'R26-F20',
        get name() {
          return t`Stripe Usage Metering & Billing`;
        },
      },
    ],
  },
  {
    batchNumber: 5,
    get title() {
      return t`Edge Latency, CRDT, BI & Rollouts`;
    },
    range: doNotTranslate('R26-F21–R26-F25'),
    routePath: '/r26-prod/batch5',
    features: [
      {
        code: 'R26-F21',
        get name() {
          return t`Edge Caching & Latency`;
        },
      },
      {
        code: 'R26-F22',
        get name() {
          return t`CRDT Multiplayer Co-Editing`;
        },
      },
      {
        code: 'R26-F23',
        get name() {
          return t`Embedded Analytics Dashboards`;
        },
      },
      {
        code: 'R26-F24',
        get name() {
          return t`Deterministic PDF Reports`;
        },
      },
      {
        code: 'R26-F25',
        get name() {
          return t`Feature Flags & Rollout SDK`;
        },
      },
    ],
  },
  {
    batchNumber: 6,
    get title() {
      return t`Enterprise Identity, Graph RAG & Multimodal AI`;
    },
    range: doNotTranslate('R26-F26–R26-F30'),
    routePath: '/r26-prod/batch6',
    features: [
      {
        code: 'R26-F26',
        get name() {
          return t`Branded Email Edge & Reply Pipe`;
        },
      },
      {
        code: 'R26-F27',
        get name() {
          return t`SSO, SCIM & Immutable Audit Log`;
        },
      },
      {
        code: 'R26-F28',
        get name() {
          return t`LightRAG Multi-Hop Context`;
        },
      },
      {
        code: 'R26-F29',
        get name() {
          return t`Multilingual TTS & Voice Commands`;
        },
      },
      {
        code: 'R26-F30',
        get name() {
          return t`Neural OCR & Attachment Ingestion`;
        },
      },
    ],
  },
  {
    batchNumber: 7,
    get title() {
      return t`Sovereign Deployment, Plugins, i18n & Agents`;
    },
    range: doNotTranslate('R26-F31–R26-F35'),
    routePath: '/r26-prod/batch7',
    features: [
      {
        code: 'R26-F31',
        get name() {
          return t`Air-Gapped Sovereign Helm Bundle`;
        },
      },
      {
        code: 'R26-F32',
        get name() {
          return t`Sandboxed Plugin Marketplace Runtime`;
        },
      },
      {
        code: 'R26-F33',
        get name() {
          return t`Full i18n, RTL & Regional Compliance`;
        },
      },
      {
        code: 'R26-F34',
        get name() {
          return t`Offline-First PWA & Push Alerts`;
        },
      },
      {
        code: 'R26-F35',
        get name() {
          return t`Self-Optimizing Autonomous Agent v2`;
        },
      },
    ],
  },
  {
    batchNumber: 8,
    get title() {
      return t`Multi-Region, Federation & Standalone Clients`;
    },
    range: doNotTranslate('R26-F36–R26-F40'),
    routePath: '/r26-prod/batch8',
    features: [
      {
        code: 'R26-F36',
        get name() {
          return t`Active-Active Multi-Region Geo-Replication`;
        },
      },
      {
        code: 'R26-F37',
        get name() {
          return t`Cross-Org Federated Sharing & Data Marketplace`;
        },
      },
      {
        code: 'R26-F38',
        get name() {
          return t`Standalone Web Application`;
        },
      },
      {
        code: 'R26-F39',
        get name() {
          return t`Standalone Desktop Application`;
        },
      },
      {
        code: 'R26-F40',
        get name() {
          return t`Final Platform Integration`;
        },
      },
    ],
  },
  {
    batchNumber: 9,
    get title() {
      return t`Extensibility, Formulas, History & Sandboxes`;
    },
    range: doNotTranslate('R26-F41–R26-F45'),
    routePath: '/r26-prod/batch9',
    features: [
      {
        code: 'R26-F41',
        get name() {
          return t`Polymorphic Custom Objects & Computed Rollup Fields`;
        },
      },
      {
        code: 'R26-F42',
        get name() {
          return t`Visual Formula Fields & Dependency DAG Engine`;
        },
      },
      {
        code: 'R26-F43',
        get name() {
          return t`Bi-Temporal Record History & Point-in-Time Pipeline Replay`;
        },
      },
      {
        code: 'R26-F44',
        get name() {
          return t`Zero-Downtime Sandbox Environments & Schema Promotion`;
        },
      },
      {
        code: 'R26-F45',
        get name() {
          return t`Hierarchical Rollup Forecasting`;
        },
      },
    ],
  },
  {
    batchNumber: 10,
    get title() {
      return t`Quota Ledgers, FX, Cohorts & MEDDPICC AI`;
    },
    range: doNotTranslate('R26-F46–R26-F50'),
    routePath: '/r26-prod/batch10',
    features: [
      {
        code: 'R26-F46',
        get name() {
          return t`Dynamic Territory Assignment & Quota Attainment Ledger`;
        },
      },
      {
        code: 'R26-F47',
        get name() {
          return t`Multi-Currency FX Normalization & Split Credit Attribution`;
        },
      },
      {
        code: 'R26-F48',
        get name() {
          return t`AI Pipeline Slippage & Waterfall Change Analyzer`;
        },
      },
      {
        code: 'R26-F49',
        get name() {
          return t`Multi-Year Renewal, Expansion & Contraction Cohort Engine`;
        },
      },
      {
        code: 'R26-F50',
        get name() {
          return t`Zero-Click R10 Call-to-MEDDPICC Auto-Populator`;
        },
      },
    ],
  },
  {
    batchNumber: 11,
    get title() {
      return t`Buyer Committee, Deal Rooms, Intel & CPQ`;
    },
    range: doNotTranslate('R26-F51–R26-F55'),
    routePath: '/r26-prod/batch11',
    features: [
      {
        code: 'R26-F51',
        get name() {
          return t`Buyer Committee Org Chart & Champion Risk Detector`;
        },
      },
      {
        code: 'R26-F52',
        get name() {
          return t`Mutual Action Plan & Shared Digital Deal Room`;
        },
      },
      {
        code: 'R26-F53',
        get name() {
          return t`Competitive Win/Loss & Objection Intelligence Miner`;
        },
      },
      {
        code: 'R26-F54',
        get name() {
          return t`Relationship Strength & Email/Calendar Decay Scorer`;
        },
      },
      {
        code: 'R26-F55',
        get name() {
          return t`Native CPQ Quote Builder & Product Catalog Pricer`;
        },
      },
    ],
  },
  {
    batchNumber: 12,
    get title() {
      return t`Deal Desk, Quote-to-Cash & Speed-to-Lead`;
    },
    range: doNotTranslate('R26-F56–R26-F60'),
    routePath: '/r26-prod/batch12',
    features: [
      {
        code: 'R26-F56',
        get name() {
          return t`Multi-Stage Discount & Deal-Desk Approval Gate`;
        },
      },
      {
        code: 'R26-F57',
        get name() {
          return t`One-Click Quote → R33 E-Sign → R20 Invoice Pipeline`;
        },
      },
      {
        code: 'R26-F58',
        get name() {
          return t`Usage-Based & Consumption-Tier Deal Estimator`;
        },
      },
      {
        code: 'R26-F59',
        get name() {
          return t`Native Multi-Step Sales Sequences via R25 Email Edge`;
        },
      },
      {
        code: 'R26-F60',
        get name() {
          return t`R18 Instant Lead-to-Rep Speed-to-Lead Router`;
        },
      },
    ],
  },
  {
    batchNumber: 13,
    get title() {
      return t`Attribution, Intent Signals, A/B & Account Hierarchy`;
    },
    range: doNotTranslate('R26-F61–R26-F65'),
    routePath: '/r26-prod/batch13',
    features: [
      {
        code: 'R26-F61',
        get name() {
          return t`Multi-Touch Attribution Ledger (R12 Social + R05 Web + R07)`;
        },
      },
      {
        code: 'R26-F62',
        get name() {
          return t`Signal-Based Buying-Intent Trigger Feed`;
        },
      },
      {
        code: 'R26-F63',
        get name() {
          return t`R16 Outbound Sequence & Pricing-Offer A/B Testing`;
        },
      },
      {
        code: 'R26-F64',
        get name() {
          return t`Parent-Child Global Account Hierarchy & Whitespace Matrix`;
        },
      },
      {
        code: 'R26-F65',
        get name() {
          return t`Live R21 Support-Health & Churn-Risk Account Sidebar`;
        },
      },
    ],
  },
  {
    batchNumber: 14,
    get title() {
      return t`PRM Portal, CS Renewals, Dedupe, Reverse-ETL & Enrichment`;
    },
    range: doNotTranslate('R26-F66–R26-F70'),
    routePath: '/r26-prod/batch14',
    features: [
      {
        code: 'R26-F66',
        get name() {
          return t`Partner & Channel PRM Deal-Registration Portal`;
        },
      },
      {
        code: 'R26-F67',
        get name() {
          return t`Customer-Success Renewal Playbooks & Health Timeline`;
        },
      },
      {
        code: 'R26-F68',
        get name() {
          return t`Real-Time Fuzzy Deduplication & Golden-Record Merge`;
        },
      },
      {
        code: 'R26-F69',
        get name() {
          return t`Bidirectional Warehouse Reverse-ETL (Snowflake/BQ/CH)`;
        },
      },
      {
        code: 'R26-F70',
        get name() {
          return t`Autonomous Web/Filing Account Enrichment Worker`;
        },
      },
    ],
  },
  {
    batchNumber: 15,
    get title() {
      return t`Migration, ReBAC Security, MCP Server, Read Replica & Sovereignty`;
    },
    range: doNotTranslate('R26-F71–R26-F75'),
    routePath: '/r26-prod/batch15',
    features: [
      {
        code: 'R26-F71',
        get name() {
          return t`Zero-Downtime Salesforce & HubSpot One-Click Migrator`;
        },
      },
      {
        code: 'R26-F72',
        get name() {
          return t`Granular R22 ReBAC Row, Field & Territory Security`;
        },
      },
      {
        code: 'R26-F73',
        get name() {
          return t`Production Revenue MCP Server for P3 Kestrel Agents`;
        },
      },
      {
        code: 'R26-F74',
        get name() {
          return t`GraphQL + SQL-Over-API Read Replica for RevOps & R37`;
        },
      },
      {
        code: 'R26-F75',
        get name() {
          return t`Sovereign Air-Gapped & Regional Data-Residency Shards`;
        },
      },
    ],
  },
  {
    batchNumber: 16,
    get title() {
      return t`Mobile Offline Companion, 10M+ Postgres, AI RevOps, Open-Weight Models & NL Execution`;
    },
    range: doNotTranslate('R26-F76–R26-F80'),
    routePath: '/r26-prod/batch16',
    features: [
      {
        code: 'R26-F76',
        get name() {
          return t`Mobile Offline-First Field-Sales Companion & Voice Log`;
        },
      },
      {
        code: 'R26-F77',
        get name() {
          return t`High-Scale Partitioned Postgres & 10M+ Record Indexing`;
        },
      },
      {
        code: 'R26-F78',
        get name() {
          return t`Autonomous AI Revenue-Ops Copilot (Pipeline Hygiene Bot)`;
        },
      },
      {
        code: 'R26-F79',
        get name() {
          return t`Open-Weight AI Model Research (Deal Risk, Enrichment & Forecasting)`;
        },
      },
      {
        code: 'R26-F80',
        get name() {
          return t`Autonomous Natural-Language AI Execution`;
        },
      },
    ],
  },
];

const styles: Record<string, React.CSSProperties> = {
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
    maxWidth: '1200px',
    margin: doNotTranslate('0 auto'),
    display: 'flex',
    flexDirection: 'column',
    gap: '20px',
  },
  header: {
    backgroundColor: 'var(--t-background-primary, Canvas)',
    border: '1px solid var(--t-border-color-medium, ButtonBorder)',
    borderRadius: '10px',
    padding: '20px 24px',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  title: {
    margin: 0,
    fontSize: '22px',
    fontWeight: 700,
    color: 'var(--t-font-color-primary, CanvasText)',
  },
  subtitle: {
    margin: 0,
    fontSize: '14px',
    color: 'var(--t-font-color-secondary, CanvasText)',
  },
  metricsBar: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
    gap: '12px',
  },
  metricCard: {
    backgroundColor: 'var(--t-background-primary, Canvas)',
    border: '1px solid var(--t-border-color-medium, ButtonBorder)',
    borderRadius: '10px',
    padding: '14px 18px',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  metricLabel: {
    fontSize: '12px',
    fontWeight: 600,
    color: 'var(--t-font-color-secondary, CanvasText)',
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
  },
  metricValue: {
    fontSize: '20px',
    fontWeight: 700,
    color: 'var(--t-font-color-primary, CanvasText)',
  },
  searchContainer: {
    backgroundColor: 'var(--t-background-primary, Canvas)',
    border: '1px solid var(--t-border-color-medium, ButtonBorder)',
    borderRadius: '10px',
    padding: '14px 18px',
    display: 'flex',
    flexWrap: 'wrap',
    gap: '12px',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  searchInput: {
    flex: doNotTranslate('1 1 280px'),
    padding: '10px 14px',
    borderRadius: '8px',
    border: '1px solid var(--t-border-color-strong, ButtonBorder)',
    fontSize: '14px',
    color: 'var(--t-font-color-primary, CanvasText)',
    backgroundColor: 'var(--t-background-primary, Canvas)',
    outline: 'none',
  },
  searchMeta: {
    fontSize: '13px',
    color: 'var(--t-font-color-secondary, CanvasText)',
    fontWeight: 500,
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
    gap: '16px',
  },
  card: {
    backgroundColor: 'var(--t-background-primary, Canvas)',
    border: '1px solid var(--t-border-color-medium, ButtonBorder)',
    borderRadius: '10px',
    padding: '18px 20px',
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    justifyContent: 'space-between',
  },
  cardHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '10px',
  },
  batchTag: {
    display: 'inline-block',
    padding: '3px 8px',
    borderRadius: '9999px',
    backgroundColor: 'var(--t-background-transparent-blue, Canvas)',
    color: 'var(--t-color-blue, CanvasText)',
    fontSize: '11px',
    fontWeight: 700,
    border: '1px solid var(--t-border-color-blue, ButtonBorder)',
  },
  rangeTag: {
    fontSize: '12px',
    fontWeight: 600,
    color: 'var(--t-font-color-secondary, CanvasText)',
    whiteSpace: 'nowrap',
  },
  cardTitle: {
    margin: '6px 0 0',
    fontSize: '16px',
    fontWeight: 700,
    color: 'var(--t-font-color-primary, CanvasText)',
  },
  featureList: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  featureBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    padding: '4px 8px',
    borderRadius: '6px',
    backgroundColor: 'var(--t-background-tertiary, Canvas)',
    border: '1px solid var(--t-border-color-medium, ButtonBorder)',
    fontSize: '12px',
    color: 'var(--t-font-color-primary, CanvasText)',
  },
  featureCode: {
    fontWeight: 700,
    color: 'var(--t-font-color-primary, CanvasText)',
  },
  consoleLink: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '9px 14px',
    borderRadius: '8px',
    backgroundColor: 'var(--t-color-blue, Highlight)',
    color: 'var(--t-font-color-on-accent, HighlightText)',
    textDecoration: 'none',
    fontSize: '13px',
    fontWeight: 600,
    alignSelf: 'flex-start',
  },
  emptyState: {
    backgroundColor: 'var(--t-background-primary, Canvas)',
    border: '1px dashed var(--t-border-color-strong, ButtonBorder)',
    borderRadius: '10px',
    padding: '32px',
    textAlign: 'center',
    color: 'var(--t-font-color-secondary, CanvasText)',
    fontSize: '14px',
  },
};

function matchesQuery(
  batch: R26ProdBatchItem,
  normalizedQuery: string,
): boolean {
  if (!normalizedQuery) {
    return true;
  }

  if (
    batch.title.toLowerCase().includes(normalizedQuery) ||
    batch.range.toLowerCase().includes(normalizedQuery) ||
    batch.routePath.toLowerCase().includes(normalizedQuery) ||
    `batch ${batch.batchNumber}`.includes(normalizedQuery) ||
    `batch${batch.batchNumber}`.includes(normalizedQuery)
  ) {
    return true;
  }

  return batch.features.some(
    (feature) =>
      feature.code.toLowerCase().includes(normalizedQuery) ||
      feature.name.toLowerCase().includes(normalizedQuery),
  );
}

export const R26ProdHubPage = ({
  initialQuery = '',
}: R26ProdHubPageProps): React.ReactElement => {
  const [query, setQuery] = useState<string>(initialQuery);
  const normalizedQuery = query.trim().toLowerCase();

  const totalBatches = R26_PROD_BATCHES.length;
  const totalFeatures = R26_PROD_BATCHES.reduce(
    (sum, batch) => sum + batch.features.length,
    0,
  );

  const filteredBatches = R26_PROD_BATCHES.filter((batch) =>
    matchesQuery(batch, normalizedQuery),
  );

  return (
    <main style={styles.page} data-testid="r26-prod-hub-page">
      <div style={styles.container}>
        <header style={styles.header}>
          <h1 style={styles.title}>{t`R26 Production Navigation Hub`}</h1>
          <p style={styles.subtitle}>
            {t`Open a batch or select a feature. Availability depends on the modules installed in this workspace.`}{' '}
          </p>
        </header>

        <section
          aria-label={t`R26 Production Summary Metrics`}
          data-testid="r26-hub-metrics"
          style={styles.metricsBar}
        >
          <div style={styles.metricCard}>
            <span style={styles.metricLabel}>{t`Implemented Batches`}</span>
            <span style={styles.metricValue}>
              {totalBatches} {t`Batches`}
            </span>
          </div>
          <div style={styles.metricCard}>
            <span style={styles.metricLabel}>{t`Production Features`}</span>
            <span style={styles.metricValue}>
              {totalFeatures} {t`Production Features`}{' '}
            </span>
          </div>
          <div style={styles.metricCard}>
            <span style={styles.metricLabel}>{t`Feature Range`}</span>
            <span style={styles.metricValue}>
              {doNotTranslate('R26-F01–R26-F80')}
            </span>
          </div>
        </section>

        <section style={styles.searchContainer}>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t`Filter by feature code (e.g. R26-F55), feature name, or batch title...`}
            aria-label={t`Search R26 batches and features`}
            data-testid="r26-hub-search"
            style={styles.searchInput}
          />
          <span style={styles.searchMeta} data-testid="r26-hub-result-count">
            {t`Showing ${filteredBatches.length} of ${totalBatches} batches`}{' '}
          </span>
        </section>

        {filteredBatches.length === 0 ? (
          <div style={styles.emptyState} data-testid="r26-hub-empty">
            {t`No R26 batches or features matched “${query.trim()}”.`}{' '}
          </div>
        ) : (
          <section style={styles.grid} aria-label={t`R26 Batch Consoles`}>
            {filteredBatches.map((batch) => (
              <article
                key={batch.routePath}
                style={styles.card}
                data-testid={`r26-hub-batch-card-${batch.batchNumber}`}
              >
                <div>
                  <div style={styles.cardHeader}>
                    <span style={styles.batchTag}>
                      {t`Batch ${batch.batchNumber}`}
                    </span>
                    <span style={styles.rangeTag}>{batch.range}</span>
                  </div>
                  <h2 style={styles.cardTitle}>{batch.title}</h2>
                </div>

                <ul style={styles.featureList}>
                  {batch.features.map((feature) => (
                    <li
                      key={feature.code}
                      style={styles.featureBadge}
                      data-testid={`r26-hub-feature-${feature.code}`}
                    >
                      <span style={styles.featureCode}>{feature.code}</span>
                      <a href={`${batch.routePath}?feature=${feature.code}`}>
                        {feature.name}
                      </a>
                    </li>
                  ))}
                </ul>

                <a href={batch.routePath} style={styles.consoleLink}>
                  {t`Open Batch ${batch.batchNumber} Console`}{' '}
                </a>
              </article>
            ))}
          </section>
        )}
      </div>
    </main>
  );
};

export default R26ProdHubPage;
