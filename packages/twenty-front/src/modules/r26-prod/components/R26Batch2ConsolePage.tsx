import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F06',
    label: 'Hybrid CRM Search',
    description:
      'R24 sub-second hybrid lexical + vector CRM search indexes, queries, and reranking policies.',
    defaultTemplate: {
      query: 'enterprise renewal q4',
      indexName: 'crm_accounts_v2',
      hybridWeight: { bm25: 0.45, vector: 0.55 },
      topK: 20,
      filters: { stage: 'NEGOTIATION' },
    },
  },
  {
    key: 'R26-F07',
    label: 'WebRTC Sales Dialer',
    description:
      'R27 embedded WebRTC sales dialer sessions, SIP trunk routing, call recording, and dispositions.',
    defaultTemplate: {
      contactPhone: '+14155550199',
      sipRegion: 'us-west-2',
      recordingEnabled: true,
      disposition: 'CONNECTED',
      durationSeconds: 185,
    },
  },
  {
    key: 'R26-F08',
    label: 'Zero-Loss CRM Migrator',
    description:
      'Salesforce & HubSpot zero-loss migration runs, field mappings, checksum verification, and cutover state.',
    defaultTemplate: {
      sourceCrm: 'salesforce',
      migrationMode: 'INCREMENTAL_SYNC',
      objects: ['Account', 'Contact', 'Opportunity'],
      batchSize: 500,
      verifyChecksums: true,
    },
  },
  {
    key: 'R26-F09',
    label: 'AuthZed ReBAC Isolation',
    description:
      'R22 AuthZed SpiceDB relationship-based access control tuples, tenant boundaries, and ZedToken guards.',
    defaultTemplate: {
      namespace: 'crm/workspace',
      relation: 'tenant_member',
      objectId: 'workspace-prod-01',
      subjectType: 'user',
      consistencyMode: 'AT_LEAST_AS_FRESH',
    },
  },
  {
    key: 'R26-F10',
    label: 'AI Router & DLP Guardrails',
    description:
      'R38 unified AI model routing policies, PII/DLP redaction rules, token budgets, and fallback chains.',
    defaultTemplate: {
      routeName: 'sales-copilot-prod',
      primaryModel: 'gemini-2.5-pro',
      fallbackModel: 'gemini-2.5-flash',
      dlpPolicies: ['PII_EMAIL', 'CREDIT_CARD', 'SSN'],
      maxTokensPerMinute: 120000,
    },
  },
];
type R26Batch2ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch2ConsolePage = (props: R26Batch2ConsolePageProps) => (
  <R26ConsolePage {...props} batch={2} catalog={FEATURE_CATALOG} />
);
