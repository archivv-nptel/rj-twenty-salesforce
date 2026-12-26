import { t } from '@lingui/core/macro';
import templates from '../templates/batch13.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F61',
    get label() {
      return t`Multi-Touch Attribution Ledger (R12 Social + R05 Web + R07)`;
    },
    get description() {
      return t`Cross-channel revenue attribution ledger reconciling R12 social campaigns, R05 web sessions, and R07 pipeline events with time-decay and W-shaped weighting.`;
    },
    defaultTemplate: templates['R26-F61'],
  },
  {
    key: 'R26-F62',
    get label() {
      return t`Signal-Based Buying-Intent Trigger Feed`;
    },
    get description() {
      return t`Prioritized account intent feed aggregating pricing-page spikes, executive hiring signals, and integration docs visits into actionable outreach triggers.`;
    },
    defaultTemplate: templates['R26-F62'],
  },
  {
    key: 'R26-F63',
    get label() {
      return t`R16 Outbound Sequence & Pricing-Offer A/B Testing`;
    },
    get description() {
      return t`Controlled experimentation engine splitting R16 outbound sequences and pricing offers across variants with reply-rate, conversion, and statistical lift tracking.`;
    },
    defaultTemplate: templates['R26-F63'],
  },
  {
    key: 'R26-F64',
    get label() {
      return t`Parent-Child Global Account Hierarchy & Whitespace Matrix`;
    },
    get description() {
      return t`Global parent-child corporate family roll-up combining contracted ARR, subsidiary ownership links, and product-line whitespace expansion opportunities.`;
    },
    defaultTemplate: templates['R26-F64'],
  },
  {
    key: 'R26-F65',
    get label() {
      return t`Live R21 Support-Health & Churn-Risk Account Sidebar`;
    },
    get description() {
      return t`Real-time account sidebar streaming R21 ticket backlog severity, SLA breach counts, NPS trends, and composite churn-risk alerts directly on account records.`;
    },
    defaultTemplate: templates['R26-F65'],
  },
];
type R26Batch13ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch13ConsolePage = (props: R26Batch13ConsolePageProps) => (
  <R26ConsolePage options={props} batch={13} catalog={FEATURE_CATALOG} />
);
export default R26Batch13ConsolePage;
