import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F46',
    label: 'Dynamic Territory Assignment & Quota Attainment Ledger',
    description:
      'Rule-based dynamic territory assignment with real-time quota attainment ledger entries and immutable audit reconciliation.',
    defaultTemplate: {
      territoryCode: 'NA-ENT-WEST',
      fiscalQuarter: 'FY2027-Q1',
      quotaAmount: 1250000,
      attainedAmount: 940000,
      assignmentStrategy: 'RULE_BALANCED',
    },
  },
  {
    key: 'R26-F47',
    label: 'Multi-Currency FX Normalization & Split Credit Attribution',
    description:
      'Multi-currency foreign exchange normalization engine with multi-owner revenue split credit attribution and basis-point rounding checks.',
    defaultTemplate: {
      opportunityId: 'opp-fx-2027-01',
      sourceCurrency: 'EUR',
      reportingCurrency: 'USD',
      fxRateSnapshot: 1.0925,
      splitCredits: [
        { ownerId: 'rep-ae-1', shareBps: 7000 },
        { ownerId: 'rep-se-1', shareBps: 3000 },
      ],
    },
  },
  {
    key: 'R26-F48',
    label: 'AI Pipeline Slippage & Waterfall Change Analyzer',
    description:
      'AI-assisted pipeline slippage detection and period-over-period waterfall bridge breakdown across created, expanded, slipped, and closed deals.',
    defaultTemplate: {
      fiscalPeriod: 'FY2027-Q1',
      baselineDate: '2026-12-01T00:00:00Z',
      comparisonDate: '2026-12-19T00:00:00Z',
      slippageThresholdDays: 14,
      includeRiskSignals: true,
    },
  },
  {
    key: 'R26-F49',
    label: 'Multi-Year Renewal, Expansion & Contraction Cohort Engine',
    description:
      'Multi-year subscription cohort engine calculating gross retention, net dollar retention, expansion, and contraction trajectories.',
    defaultTemplate: {
      cohortKey: '2026-Q4-ENT',
      contractTermMonths: 36,
      startingArr: 2400000,
      expansionArr: 420000,
      contractionArr: 90000,
    },
  },
  {
    key: 'R26-F50',
    label: 'Zero-Click R10 Call-to-MEDDPICC Auto-Populator',
    description:
      'Zero-click ingestion of R10 call transcripts to extract and auto-populate structured MEDDPICC qualification fields with confidence scores.',
    defaultTemplate: {
      callId: 'r10-call-9042',
      opportunityId: 'opp-ent-4402',
      autoApplyThreshold: 0.85,
      fields: ['metrics', 'economicBuyer', 'decisionCriteria', 'champion'],
      dryRun: true,
    },
  },
];
type R26Batch10ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch10ConsolePage = (props: R26Batch10ConsolePageProps) => (
  <R26ConsolePage {...props} batch={10} catalog={FEATURE_CATALOG} />
);
export default R26Batch10ConsolePage;
