import { t } from '@lingui/core/macro';
import templates from '../templates/batch9.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F41',
    get label() {
      return t`Polymorphic Custom Objects & Computed Rollup Fields`;
    },
    get description() {
      return t`Polymorphic custom object schema definitions supporting multi-target relations and incremental computed rollup aggregations.`;
    },
    defaultTemplate: templates['R26-F41'],
  },
  {
    key: 'R26-F42',
    get label() {
      return t`Visual Formula Fields & Dependency DAG Engine`;
    },
    get description() {
      return t`Declarative visual formula field expressions compiled and evaluated via an acyclic dependency DAG with cycle detection.`;
    },
    fields: [
      {
        name: 'objectApiName',
        label: t`Object API name`,
        type: 'text',
        required: true,
        defaultValue: templates['R26-F42'].objectApiName,
      },
      {
        name: 'sourceRecordId',
        label: t`Workspace record ID`,
        type: 'text',
        description: t`Use Quote, QuotaLedger or FxCredit and a record ID to read saved amounts. Leave blank for sample values. Use Advanced JSON to change sample values.`,
      },
    ],
    defaultTemplate: templates['R26-F42'],
  },
  {
    key: 'R26-F43',
    get label() {
      return t`Bi-Temporal Record History & Point-in-Time Pipeline Replay`;
    },
    get description() {
      return t`Bi-temporal record versioning tracking valid time and transaction time for deterministic point-in-time pipeline replay.`;
    },
    defaultTemplate: templates['R26-F43'],
  },
  {
    key: 'R26-F44',
    get label() {
      return t`Zero-Downtime Sandbox Environments & Schema Promotion`;
    },
    get description() {
      return t`Isolated sandbox environments with blue-green schema migration plans, automated drift verification, and zero-downtime promotion.`;
    },
    defaultTemplate: templates['R26-F44'],
  },
  {
    key: 'R26-F45',
    get label() {
      return t`Hierarchical Rollup Forecasting`;
    },
    get description() {
      return t`Multi-tier organizational rollup forecasting aggregating rep commits, manager overrides, and quota attainment across periods.`;
    },
    defaultTemplate: templates['R26-F45'],
  },
];
type R26Batch9ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch9ConsolePage = (props: R26Batch9ConsolePageProps) => (
  <R26ConsolePage options={props} batch={9} catalog={FEATURE_CATALOG} />
);
export default R26Batch9ConsolePage;
