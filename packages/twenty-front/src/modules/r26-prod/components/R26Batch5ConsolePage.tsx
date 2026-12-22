import { t } from '@lingui/core/macro';
import templates from '../templates/batch5.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F21',
    get label() {
      return t`Edge Caching & Latency`;
    },
    get description() {
      return t`Edge CDN cache policies, stale-while-revalidate windows, streaming compression, and p99 latency optimization targets.`;
    },
    defaultTemplate: templates['R26-F21'],
  },
  {
    key: 'R26-F22',
    get label() {
      return t`CRDT Multiplayer Co-Editing`;
    },
    get description() {
      return t`R11 conflict-free replicated data type (CRDT) co-editing rooms, live cursor presence throttling, and snapshot compaction rules.`;
    },
    defaultTemplate: templates['R26-F22'],
  },
  {
    key: 'R26-F23',
    get label() {
      return t`Embedded Analytics Dashboards`;
    },
    get description() {
      return t`R37 embedded executive dashboards, row-level security query scopes, cache refresh intervals, and export format controls.`;
    },
    defaultTemplate: templates['R26-F23'],
  },
  {
    key: 'R26-F24',
    get label() {
      return t`Deterministic PDF Reports`;
    },
    get description() {
      return t`R01 deterministic branded PDF report rendering, fixed layout seeds, page geometry, and audit watermark policies.`;
    },
    defaultTemplate: templates['R26-F24'],
  },
  {
    key: 'R26-F25',
    get label() {
      return t`Feature Flags & Rollout SDK`;
    },
    get description() {
      return t`R16 controlled rollout feature flags, percentage bucketing, segment targeting, kill switches, and SDK evaluation modes.`;
    },
    defaultTemplate: templates['R26-F25'],
  },
];
type R26Batch5ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch5ConsolePage = (props: R26Batch5ConsolePageProps) => (
  <R26ConsolePage options={props} batch={5} catalog={FEATURE_CATALOG} />
);
