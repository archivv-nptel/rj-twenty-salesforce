import { t } from '@lingui/core/macro';
import templates from '../templates/batch11.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F51',
    get label() {
      return t`Buyer Committee Org Chart & Champion Risk Detector`;
    },
    get description() {
      return t`Interactive buyer committee org chart mapping economic buyers, champions, blockers, and automated single-threading or departure risk alerts.`;
    },
    defaultTemplate: templates['R26-F51'],
  },
  {
    key: 'R26-F52',
    get label() {
      return t`Mutual Action Plan & Shared Digital Deal Room`;
    },
    get description() {
      return t`Collaborative mutual action plan milestones with external buyer visibility, task ownership, target close sequencing, and deal room document tracking.`;
    },
    defaultTemplate: templates['R26-F52'],
  },
  {
    key: 'R26-F53',
    get label() {
      return t`Competitive Win/Loss & Objection Intelligence Miner`;
    },
    get description() {
      return t`Structured win/loss attribution and objection intelligence mining across closed opportunities, linking competitor mentions to battlecard counters.`;
    },
    defaultTemplate: templates['R26-F53'],
  },
  {
    key: 'R26-F54',
    get label() {
      return t`Relationship Strength & Email/Calendar Decay Scorer`;
    },
    get description() {
      return t`Automated relationship health scoring combining email reciprocity, calendar cadence, response latency, and engagement decay alerts.`;
    },
    defaultTemplate: templates['R26-F54'],
  },
  {
    key: 'R26-F55',
    get label() {
      return t`Native CPQ Quote Builder & Product Catalog Pricer`;
    },
    get description() {
      return t`Native configure-price-quote builder with product catalog bundles, tiered volume discounting, approval guardrails, and PDF quote versioning.`;
    },
    defaultTemplate: templates['R26-F55'],
  },
];
type R26Batch11ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch11ConsolePage = (props: R26Batch11ConsolePageProps) => (
  <R26ConsolePage options={props} batch={11} catalog={FEATURE_CATALOG} />
);
export default R26Batch11ConsolePage;
