import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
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
type R26Batch14ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch14ConsolePage = (props: R26Batch14ConsolePageProps) => (
  <R26ConsolePage {...props} batch={14} catalog={FEATURE_CATALOG} />
);
export default R26Batch14ConsolePage;
