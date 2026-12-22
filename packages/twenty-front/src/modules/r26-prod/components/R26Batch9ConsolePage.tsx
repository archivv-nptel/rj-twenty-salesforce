import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F41',
    label: 'Polymorphic Custom Objects & Computed Rollup Fields',
    description:
      'Polymorphic custom object schema definitions supporting multi-target relations and incremental computed rollup aggregations.',
    defaultTemplate: {
      objectApiName: 'contractMilestone',
      polymorphicTargets: ['company', 'opportunity', 'project'],
      rollupField: 'totalCommittedValue',
      aggregation: 'SUM',
      recomputeMode: 'INCREMENTAL_SYNC',
    },
  },
  {
    key: 'R26-F42',
    label: 'Visual Formula Fields & Dependency DAG Engine',
    description:
      'Declarative visual formula field expressions compiled and evaluated via an acyclic dependency DAG with cycle detection.',
    defaultTemplate: {
      formulaName: 'netWeightedPipeline',
      expression: 'amount * (probability / 100) - discountAmount',
      dependencies: ['amount', 'probability', 'discountAmount'],
      cycleCheck: 'STRICT_DAG',
      cacheStrategy: 'INVALIDATE_ON_WRITE',
    },
  },
  {
    key: 'R26-F43',
    label: 'Bi-Temporal Record History & Point-in-Time Pipeline Replay',
    description:
      'Bi-temporal record versioning tracking valid time and transaction time for deterministic point-in-time pipeline replay.',
    defaultTemplate: {
      entityType: 'opportunity',
      asOfValidTime: '2026-12-01T00:00:00Z',
      asOfTransactionTime: '2026-12-15T00:00:00Z',
      replayMode: 'DRY_RUN_DIFF',
      includeStageTransitions: true,
    },
  },
  {
    key: 'R26-F44',
    label: 'Zero-Downtime Sandbox Environments & Schema Promotion',
    description:
      'Isolated sandbox environments with blue-green schema migration plans, automated drift verification, and zero-downtime promotion.',
    defaultTemplate: {
      sandboxId: 'sbx-release-26-09',
      sourceEnv: 'staging',
      targetEnv: 'production',
      promotionStrategy: 'EXPAND_CONTRACT',
      rollbackEnabled: true,
    },
  },
  {
    key: 'R26-F45',
    label: 'Hierarchical Rollup Forecasting',
    description:
      'Multi-tier organizational rollup forecasting aggregating rep commits, manager overrides, and quota attainment across periods.',
    defaultTemplate: {
      fiscalPeriod: 'FY2027-Q1',
      hierarchyRoot: 'global-revenue',
      forecastCategories: ['COMMIT', 'BEST_CASE', 'PIPELINE'],
      allowManagerOverride: true,
      currency: 'USD',
    },
  },
];
type R26Batch9ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch9ConsolePage = (props: R26Batch9ConsolePageProps) => (
  <R26ConsolePage {...props} batch={9} catalog={FEATURE_CATALOG} />
);
export default R26Batch9ConsolePage;
