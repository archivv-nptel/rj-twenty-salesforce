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
    title: 'Core Revenue, Access & AI Research',
    range: 'R26-F01–R26-F05',
    routePath: '/r26-prod/batch1',
    features: [
      { code: 'R26-F01', name: 'Territory ReBAC' },
      { code: 'R26-F02', name: 'Deal-to-Cash' },
      { code: 'R26-F03', name: 'Account Research' },
      { code: 'R26-F04', name: 'Email Edge Sync' },
      { code: 'R26-F05', name: 'Revenue Forecasting' },
    ],
  },
  {
    batchNumber: 2,
    title: 'Search, Dialer, Migration & AI Guardrails',
    range: 'R26-F06–R26-F10',
    routePath: '/r26-prod/batch2',
    features: [
      { code: 'R26-F06', name: 'Hybrid CRM Search' },
      { code: 'R26-F07', name: 'WebRTC Sales Dialer' },
      { code: 'R26-F08', name: 'Zero-Loss CRM Migrator' },
      { code: 'R26-F09', name: 'AuthZed ReBAC Isolation' },
      { code: 'R26-F10', name: 'AI Router & DLP Guardrails' },
    ],
  },
  {
    batchNumber: 3,
    title: 'Telemetry, MCP, Events & CI Gates',
    range: 'R26-F11–R26-F15',
    routePath: '/r26-prod/batch3',
    features: [
      { code: 'R26-F11', name: 'Telemetry & Usage Metering' },
      { code: 'R26-F12', name: 'Typed MCP Server Contract' },
      { code: 'R26-F13', name: 'CloudEvents Workflow Bridge' },
      { code: 'R26-F14', name: 'Hybrid Search Adapter' },
      { code: 'R26-F15', name: 'Contract & Load CI Suite' },
    ],
  },
  {
    batchNumber: 4,
    title: 'SDKs, Storage, E2EE Vault & Billing',
    range: 'R26-F16–R26-F20',
    routePath: '/r26-prod/batch4',
    features: [
      { code: 'R26-F16', name: 'OpenAPI & gRPC Typed SDKs' },
      { code: 'R26-F17', name: 'Storage Partitioning & Backup' },
      { code: 'R26-F18', name: 'Zero-Knowledge E2EE Vault' },
      { code: 'R26-F19', name: 'Zero-Friction Importer & Templates' },
      { code: 'R26-F20', name: 'Stripe Usage Metering & Billing' },
    ],
  },
  {
    batchNumber: 5,
    title: 'Edge Latency, CRDT, BI & Rollouts',
    range: 'R26-F21–R26-F25',
    routePath: '/r26-prod/batch5',
    features: [
      { code: 'R26-F21', name: 'Edge Caching & Latency' },
      { code: 'R26-F22', name: 'CRDT Multiplayer Co-Editing' },
      { code: 'R26-F23', name: 'Embedded Analytics Dashboards' },
      { code: 'R26-F24', name: 'Deterministic PDF Reports' },
      { code: 'R26-F25', name: 'Feature Flags & Rollout SDK' },
    ],
  },
  {
    batchNumber: 6,
    title: 'Enterprise Identity, Graph RAG & Multimodal AI',
    range: 'R26-F26–R26-F30',
    routePath: '/r26-prod/batch6',
    features: [
      { code: 'R26-F26', name: 'Branded Email Edge & Reply Pipe' },
      { code: 'R26-F27', name: 'SSO, SCIM & Immutable Audit Log' },
      { code: 'R26-F28', name: 'LightRAG Multi-Hop Context' },
      { code: 'R26-F29', name: 'Multilingual TTS & Voice Commands' },
      { code: 'R26-F30', name: 'Neural OCR & Attachment Ingestion' },
    ],
  },
  {
    batchNumber: 7,
    title: 'Sovereign Deployment, Plugins, i18n & Agents',
    range: 'R26-F31–R26-F35',
    routePath: '/r26-prod/batch7',
    features: [
      { code: 'R26-F31', name: 'Air-Gapped Sovereign Helm Bundle' },
      { code: 'R26-F32', name: 'Sandboxed Plugin Marketplace Runtime' },
      { code: 'R26-F33', name: 'Full i18n, RTL & Regional Compliance' },
      { code: 'R26-F34', name: 'Offline-First PWA & Push Alerts' },
      { code: 'R26-F35', name: 'Self-Optimizing Autonomous Agent v2' },
    ],
  },
  {
    batchNumber: 8,
    title: 'Multi-Region, Federation & Standalone Clients',
    range: 'R26-F36–R26-F40',
    routePath: '/r26-prod/batch8',
    features: [
      { code: 'R26-F36', name: 'Active-Active Multi-Region Geo-Replication' },
      {
        code: 'R26-F37',
        name: 'Cross-Org Federated Sharing & Data Marketplace',
      },
      { code: 'R26-F38', name: 'Standalone Web Application' },
      { code: 'R26-F39', name: 'Standalone Desktop Application' },
      { code: 'R26-F40', name: 'Final Platform Integration' },
    ],
  },
  {
    batchNumber: 9,
    title: 'Extensibility, Formulas, History & Sandboxes',
    range: 'R26-F41–R26-F45',
    routePath: '/r26-prod/batch9',
    features: [
      {
        code: 'R26-F41',
        name: 'Polymorphic Custom Objects & Computed Rollup Fields',
      },
      {
        code: 'R26-F42',
        name: 'Visual Formula Fields & Dependency DAG Engine',
      },
      {
        code: 'R26-F43',
        name: 'Bi-Temporal Record History & Point-in-Time Pipeline Replay',
      },
      {
        code: 'R26-F44',
        name: 'Zero-Downtime Sandbox Environments & Schema Promotion',
      },
      { code: 'R26-F45', name: 'Hierarchical Rollup Forecasting' },
    ],
  },
  {
    batchNumber: 10,
    title: 'Quota Ledgers, FX, Cohorts & MEDDPICC AI',
    range: 'R26-F46–R26-F50',
    routePath: '/r26-prod/batch10',
    features: [
      {
        code: 'R26-F46',
        name: 'Dynamic Territory Assignment & Quota Attainment Ledger',
      },
      {
        code: 'R26-F47',
        name: 'Multi-Currency FX Normalization & Split Credit Attribution',
      },
      {
        code: 'R26-F48',
        name: 'AI Pipeline Slippage & Waterfall Change Analyzer',
      },
      {
        code: 'R26-F49',
        name: 'Multi-Year Renewal, Expansion & Contraction Cohort Engine',
      },
      {
        code: 'R26-F50',
        name: 'Zero-Click R10 Call-to-MEDDPICC Auto-Populator',
      },
    ],
  },
  {
    batchNumber: 11,
    title: 'Buyer Committee, Deal Rooms, Intel & CPQ',
    range: 'R26-F51–R26-F55',
    routePath: '/r26-prod/batch11',
    features: [
      {
        code: 'R26-F51',
        name: 'Buyer Committee Org Chart & Champion Risk Detector',
      },
      {
        code: 'R26-F52',
        name: 'Mutual Action Plan & Shared Digital Deal Room',
      },
      {
        code: 'R26-F53',
        name: 'Competitive Win/Loss & Objection Intelligence Miner',
      },
      {
        code: 'R26-F54',
        name: 'Relationship Strength & Email/Calendar Decay Scorer',
      },
      {
        code: 'R26-F55',
        name: 'Native CPQ Quote Builder & Product Catalog Pricer',
      },
    ],
  },
  {
    batchNumber: 12,
    title: 'Deal Desk, Quote-to-Cash & Speed-to-Lead',
    range: 'R26-F56–R26-F60',
    routePath: '/r26-prod/batch12',
    features: [
      {
        code: 'R26-F56',
        name: 'Multi-Stage Discount & Deal-Desk Approval Gate',
      },
      {
        code: 'R26-F57',
        name: 'One-Click Quote → R33 E-Sign → R20 Invoice Pipeline',
      },
      {
        code: 'R26-F58',
        name: 'Usage-Based & Consumption-Tier Deal Estimator',
      },
      {
        code: 'R26-F59',
        name: 'Native Multi-Step Sales Sequences via R25 Email Edge',
      },
      { code: 'R26-F60', name: 'R18 Instant Lead-to-Rep Speed-to-Lead Router' },
    ],
  },
  {
    batchNumber: 13,
    title: 'Attribution, Intent Signals, A/B & Account Hierarchy',
    range: 'R26-F61–R26-F65',
    routePath: '/r26-prod/batch13',
    features: [
      {
        code: 'R26-F61',
        name: 'Multi-Touch Attribution Ledger (R12 Social + R05 Web + R07)',
      },
      {
        code: 'R26-F62',
        name: 'Signal-Based Buying-Intent Trigger Feed',
      },
      {
        code: 'R26-F63',
        name: 'R16 Outbound Sequence & Pricing-Offer A/B Testing',
      },
      {
        code: 'R26-F64',
        name: 'Parent-Child Global Account Hierarchy & Whitespace Matrix',
      },
      {
        code: 'R26-F65',
        name: 'Live R21 Support-Health & Churn-Risk Account Sidebar',
      },
    ],
  },
  {
    batchNumber: 14,
    title: 'PRM Portal, CS Renewals, Dedupe, Reverse-ETL & Enrichment',
    range: 'R26-F66–R26-F70',
    routePath: '/r26-prod/batch14',
    features: [
      {
        code: 'R26-F66',
        name: 'Partner & Channel PRM Deal-Registration Portal',
      },
      {
        code: 'R26-F67',
        name: 'Customer-Success Renewal Playbooks & Health Timeline',
      },
      {
        code: 'R26-F68',
        name: 'Real-Time Fuzzy Deduplication & Golden-Record Merge',
      },
      {
        code: 'R26-F69',
        name: 'Bidirectional Warehouse Reverse-ETL (Snowflake/BQ/CH)',
      },
      {
        code: 'R26-F70',
        name: 'Autonomous Web/Filing Account Enrichment Worker',
      },
    ],
  },
  {
    batchNumber: 15,
    title: 'Migration, ReBAC Security, MCP Server, Read Replica & Sovereignty',
    range: 'R26-F71–R26-F75',
    routePath: '/r26-prod/batch15',
    features: [
      {
        code: 'R26-F71',
        name: 'Zero-Downtime Salesforce & HubSpot One-Click Migrator',
      },
      {
        code: 'R26-F72',
        name: 'Granular R22 ReBAC Row, Field & Territory Security',
      },
      {
        code: 'R26-F73',
        name: 'Production Revenue MCP Server for P3 Kestrel Agents',
      },
      {
        code: 'R26-F74',
        name: 'GraphQL + SQL-Over-API Read Replica for RevOps & R37',
      },
      {
        code: 'R26-F75',
        name: 'Sovereign Air-Gapped & Regional Data-Residency Shards',
      },
    ],
  },
  {
    batchNumber: 16,
    title:
      'Mobile Offline Companion, 10M+ Postgres, AI RevOps, Open-Weight Models & NL Execution',
    range: 'R26-F76–R26-F80',
    routePath: '/r26-prod/batch16',
    features: [
      {
        code: 'R26-F76',
        name: 'Mobile Offline-First Field-Sales Companion & Voice Log',
      },
      {
        code: 'R26-F77',
        name: 'High-Scale Partitioned Postgres & 10M+ Record Indexing',
      },
      {
        code: 'R26-F78',
        name: 'Autonomous AI Revenue-Ops Copilot (Pipeline Hygiene Bot)',
      },
      {
        code: 'R26-F79',
        name: 'Open-Weight AI Model Research (Deal Risk, Enrichment & Forecasting)',
      },
      {
        code: 'R26-F80',
        name: 'Autonomous Natural-Language AI Execution',
      },
    ],
  },
];

const styles: Record<string, React.CSSProperties> = {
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
    maxWidth: '1200px',
    margin: '0 auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '20px',
  },
  header: {
    backgroundColor: '#ffffff',
    border: '1px solid #e2e8f0',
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
    color: '#0f172a',
  },
  subtitle: {
    margin: 0,
    fontSize: '14px',
    color: '#475569',
  },
  metricsBar: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
    gap: '12px',
  },
  metricCard: {
    backgroundColor: '#ffffff',
    border: '1px solid #e2e8f0',
    borderRadius: '10px',
    padding: '14px 18px',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  metricLabel: {
    fontSize: '12px',
    fontWeight: 600,
    color: '#64748b',
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
  },
  metricValue: {
    fontSize: '20px',
    fontWeight: 700,
    color: '#0f172a',
  },
  searchContainer: {
    backgroundColor: '#ffffff',
    border: '1px solid #e2e8f0',
    borderRadius: '10px',
    padding: '14px 18px',
    display: 'flex',
    flexWrap: 'wrap',
    gap: '12px',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  searchInput: {
    flex: '1 1 280px',
    padding: '10px 14px',
    borderRadius: '8px',
    border: '1px solid #cbd5e1',
    fontSize: '14px',
    color: '#0f172a',
    backgroundColor: '#ffffff',
    outline: 'none',
  },
  searchMeta: {
    fontSize: '13px',
    color: '#475569',
    fontWeight: 500,
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
    gap: '16px',
  },
  card: {
    backgroundColor: '#ffffff',
    border: '1px solid #e2e8f0',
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
    backgroundColor: '#eff6ff',
    color: '#1d4ed8',
    fontSize: '11px',
    fontWeight: 700,
    border: '1px solid #bfdbfe',
  },
  rangeTag: {
    fontSize: '12px',
    fontWeight: 600,
    color: '#475569',
    whiteSpace: 'nowrap',
  },
  cardTitle: {
    margin: '6px 0 0',
    fontSize: '16px',
    fontWeight: 700,
    color: '#0f172a',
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
    backgroundColor: '#f1f5f9',
    border: '1px solid #e2e8f0',
    fontSize: '12px',
    color: '#334155',
  },
  featureCode: {
    fontWeight: 700,
    color: '#0f172a',
  },
  consoleLink: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '9px 14px',
    borderRadius: '8px',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    textDecoration: 'none',
    fontSize: '13px',
    fontWeight: 600,
    alignSelf: 'flex-start',
  },
  emptyState: {
    backgroundColor: '#ffffff',
    border: '1px dashed #cbd5e1',
    borderRadius: '10px',
    padding: '32px',
    textAlign: 'center',
    color: '#475569',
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
          <h1 style={styles.title}>R26 Production Navigation Hub</h1>
          <p style={styles.subtitle}>
            Open a batch or select a feature. Availability depends on the
            modules installed in this workspace.
          </p>
        </header>

        <section
          aria-label="R26 Production Summary Metrics"
          data-testid="r26-hub-metrics"
          style={styles.metricsBar}
        >
          <div style={styles.metricCard}>
            <span style={styles.metricLabel}>Implemented Batches</span>
            <span style={styles.metricValue}>{totalBatches} Batches</span>
          </div>
          <div style={styles.metricCard}>
            <span style={styles.metricLabel}>Production Features</span>
            <span style={styles.metricValue}>
              {totalFeatures} Production Features
            </span>
          </div>
          <div style={styles.metricCard}>
            <span style={styles.metricLabel}>Feature Range</span>
            <span style={styles.metricValue}>R26-F01–R26-F80</span>
          </div>
        </section>

        <section style={styles.searchContainer}>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter by feature code (e.g. R26-F55), feature name, or batch title..."
            aria-label="Search R26 batches and features"
            data-testid="r26-hub-search"
            style={styles.searchInput}
          />
          <span style={styles.searchMeta} data-testid="r26-hub-result-count">
            Showing {filteredBatches.length} of {totalBatches} batches
          </span>
        </section>

        {filteredBatches.length === 0 ? (
          <div style={styles.emptyState} data-testid="r26-hub-empty">
            No R26 batches or features matched &ldquo;{query.trim()}&rdquo;.
          </div>
        ) : (
          <section style={styles.grid} aria-label="R26 Batch Consoles">
            {filteredBatches.map((batch) => (
              <article
                key={batch.routePath}
                style={styles.card}
                data-testid={`r26-hub-batch-card-${batch.batchNumber}`}
              >
                <div>
                  <div style={styles.cardHeader}>
                    <span style={styles.batchTag}>
                      Batch {batch.batchNumber}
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
                  Open Batch {batch.batchNumber} Console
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
