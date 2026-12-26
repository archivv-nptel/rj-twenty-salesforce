import { t } from '@lingui/core/macro';
import templates from '../templates/batch16.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F76',
    get label() {
      return t`Mobile Offline-First Field Sales Companion & Voice Log`;
    },
    get description() {
      return t`Offline-resilient mobile companion syncing field check-ins, CRDT draft updates, and encrypted voice-to-CRM call logs when connectivity returns.`;
    },
    defaultTemplate: templates['R26-F76'],
  },
  {
    key: 'R26-F77',
    get label() {
      return t`High-Scale Partitioned Postgres & 10M-Record Indexing`;
    },
    get description() {
      return t`Partition manager and composite BRIN/GIN index orchestrator sustaining sub-50ms CRM queries across 10M+ multi-tenant records.`;
    },
    defaultTemplate: templates['R26-F77'],
  },
  {
    key: 'R26-F78',
    get label() {
      return t`Autonomous AI Revenue Ops Copilot & Pipeline Hygiene Bot`;
    },
    get description() {
      return t`Continuous RevOps copilot detecting stale deals, missing next steps, duplicate accounts, and forecast slippage with human-reviewed remediation plans.`;
    },
    defaultTemplate: templates['R26-F78'],
  },
  {
    key: 'R26-F79',
    get label() {
      return t`Open-Weight AI Model Research, Deal-Risk Enrichment & Forecasting`;
    },
    get description() {
      return t`Self-hosted open-weight model evaluation harness scoring deal risk, enriching buyer signals, and calibrating quarterly revenue forecasts.`;
    },
    defaultTemplate: templates['R26-F79'],
  },
  {
    key: 'R26-F80',
    get label() {
      return t`Autonomous Natural-Language AI Execution`;
    },
    get description() {
      return t`Policy-guarded natural-language command planner translating revops intent into audited, reversible multi-step CRM executions.`;
    },
    defaultTemplate: templates['R26-F80'],
  },
];
type R26Batch16ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch16ConsolePage = (props: R26Batch16ConsolePageProps) => (
  <R26ConsolePage options={props} batch={16} catalog={FEATURE_CATALOG} />
);
export default R26Batch16ConsolePage;
