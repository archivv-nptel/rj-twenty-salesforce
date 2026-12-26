import { t } from '@lingui/core/macro';
import templates from '../templates/batch12.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F56',
    get label() {
      return t`Multi-Stage Discount & Deal Desk Approval Gate`;
    },
    get description() {
      return t`Tiered discount approval routing across Sales Manager, VP Revenue, Finance, and Legal deal desk gates with SLA escalation tracking.`;
    },
    defaultTemplate: templates['R26-F56'],
  },
  {
    key: 'R26-F57',
    get label() {
      return t`One-Click Quote -> R33 E-Sign -> R20 Invoice Pipeline`;
    },
    get description() {
      return t`Automated closed-won handoff chaining finalized CPQ quotes into R33 e-signature envelopes and R20 invoice generation with idempotent state checks.`;
    },
    defaultTemplate: templates['R26-F57'],
  },
  {
    key: 'R26-F58',
    get label() {
      return t`Usage-Based Consumption Tier Deal Estimator`;
    },
    get description() {
      return t`Interactive consumption modeling across volume tiers, overage curves, committed minimums, and projected ARR sensitivity bands.`;
    },
    defaultTemplate: templates['R26-F58'],
  },
  {
    key: 'R26-F59',
    get label() {
      return t`Native Multi-Step Sales Sequences via R25 Email Edge`;
    },
    get description() {
      return t`Multi-step outbound cadence orchestration dispatching personalized emails through R25 Email Edge with reply-stop rules and throttling safeguards.`;
    },
    defaultTemplate: templates['R26-F59'],
  },
  {
    key: 'R26-F60',
    get label() {
      return t`R18 Instant Lead-to-Rep Speed-to-Lead Router`;
    },
    get description() {
      return t`Real-time inbound lead assignment from R18 triggers to available sales reps using round-robin, territory fit, and SLA fallback escalation.`;
    },
    defaultTemplate: templates['R26-F60'],
  },
];
type R26Batch12ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch12ConsolePage = (props: R26Batch12ConsolePageProps) => (
  <R26ConsolePage options={props} batch={12} catalog={FEATURE_CATALOG} />
);
export default R26Batch12ConsolePage;
