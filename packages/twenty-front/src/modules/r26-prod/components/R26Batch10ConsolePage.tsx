import { t } from '@lingui/core/macro';
import templates from '../templates/batch10.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F46',
    get label() {
      return t`Dynamic Territory Assignment & Quota Attainment Ledger`;
    },
    get description() {
      return t`Rule-based dynamic territory assignment with real-time quota attainment ledger entries and immutable audit reconciliation.`;
    },
    defaultTemplate: templates['R26-F46'],
  },
  {
    key: 'R26-F47',
    get label() {
      return t`Multi-Currency FX Normalization & Split Credit Attribution`;
    },
    get description() {
      return t`Multi-currency foreign exchange normalization engine with multi-owner revenue split credit attribution and basis-point rounding checks.`;
    },
    defaultTemplate: templates['R26-F47'],
  },
  {
    key: 'R26-F48',
    get label() {
      return t`AI Pipeline Slippage & Waterfall Change Analyzer`;
    },
    get description() {
      return t`AI-assisted pipeline slippage detection and period-over-period waterfall bridge breakdown across created, expanded, slipped, and closed deals.`;
    },
    defaultTemplate: templates['R26-F48'],
  },
  {
    key: 'R26-F49',
    get label() {
      return t`Multi-Year Renewal, Expansion & Contraction Cohort Engine`;
    },
    get description() {
      return t`Multi-year subscription cohort engine calculating gross retention, net dollar retention, expansion, and contraction trajectories.`;
    },
    defaultTemplate: templates['R26-F49'],
  },
  {
    key: 'R26-F50',
    get label() {
      return t`Zero-Click R10 Call-to-MEDDPICC Auto-Populator`;
    },
    get description() {
      return t`Zero-click ingestion of R10 call transcripts to extract and auto-populate structured MEDDPICC qualification fields with confidence scores.`;
    },
    defaultTemplate: templates['R26-F50'],
  },
];
type R26Batch10ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch10ConsolePage = (props: R26Batch10ConsolePageProps) => (
  <R26ConsolePage options={props} batch={10} catalog={FEATURE_CATALOG} />
);
export default R26Batch10ConsolePage;
