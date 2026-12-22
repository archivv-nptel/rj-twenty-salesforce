import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F01',
    label: 'Territory ReBAC',
    description:
      'Territory & field-level relationship-based access control policies.',
    defaultTemplate: {
      policyName: 'Regional sales',
      objectName: 'Company',
      nodes: [{ id: 'sales', region: 'Global', allowedFields: ['name'] }],
      edges: [],
    },
  },
  {
    key: 'R26-F02',
    label: 'Deal-to-Cash',
    description:
      'R20/R33 billing, e-signature, and invoice synchronization state.',
    defaultTemplate: {
      dealId: 'deal-2026-001',
      billingProvider: 'stripe',
      signatureStatus: 'SENT',
      currency: 'USD',
      amountCents: 240000,
    },
  },
  {
    key: 'R26-F03',
    label: 'Account Research',
    description:
      'Autonomous AI account research briefings, signals, and enrichment runs.',
    defaultTemplate: {
      accountDomain: 'acme.example.com',
      researchDepth: 'deep',
      focusSignals: ['hiring', 'funding', 'tech-stack'],
    },
  },
  {
    key: 'R26-F04',
    label: 'Email Edge Sync',
    description:
      'R25 omnichannel email edge synchronization checkpoints and mailboxes.',
    defaultTemplate: {
      mailboxProvider: 'gmail',
      syncCursor: 'cursor-initial-001',
      direction: 'BIDIRECTIONAL',
      batchSize: 50,
    },
  },
  {
    key: 'R26-F05',
    label: 'Revenue Forecasting',
    description:
      'AI revenue forecasting scenarios, pipeline weighting, and BI snapshots.',
    defaultTemplate: {
      fiscalQuarter: 'FY26-Q4',
      modelTier: 'ensemble-v2',
      confidenceInterval: 0.9,
      commitTargetCents: 125000000,
    },
  },
];
type R26Batch1ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch1ConsolePage = (props: R26Batch1ConsolePageProps) => (
  <R26ConsolePage {...props} batch={1} catalog={FEATURE_CATALOG} />
);
