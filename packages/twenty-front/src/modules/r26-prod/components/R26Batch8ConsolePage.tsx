import { t } from '@lingui/core/macro';
import templates from '../templates/batch8.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F36',
    get label() {
      return t`Active-Active Multi-Region Geo-Replication`;
    },
    get description() {
      return t`Active-active multi-region geo-replication topology with CRDT conflict convergence, quorum failover policies, and regional RPO/RTO targets.`;
    },
    defaultTemplate: templates['R26-F36'],
  },
  {
    key: 'R26-F37',
    get label() {
      return t`Cross-Org Federated Sharing & Data Marketplace`;
    },
    get description() {
      return t`Cross-organization federated data sharing agreements with scoped attribute policies, revocable grants, and marketplace listing controls.`;
    },
    defaultTemplate: templates['R26-F37'],
  },
  {
    key: 'R26-F38',
    get label() {
      return t`Standalone Web Application`;
    },
    get description() {
      return t`Dedicated standalone web application runtime profile covering bundle manifests, edge routing, CSP policy, and session hydration.`;
    },
    defaultTemplate: templates['R26-F38'],
  },
  {
    key: 'R26-F39',
    get label() {
      return t`Standalone Desktop Application`;
    },
    get description() {
      return t`Standalone desktop application distribution profile with signed auto-updates, OS keychain integration, and native tray notifications.`;
    },
    defaultTemplate: templates['R26-F39'],
  },
  {
    key: 'R26-F40',
    get label() {
      return t`Final Platform Integration`;
    },
    get description() {
      return t`End-to-end R26 final platform integration manifest aggregating cross-batch health checks, contract verification, and GA readiness gates.`;
    },
    defaultTemplate: templates['R26-F40'],
  },
];
type R26Batch8ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch8ConsolePage = (props: R26Batch8ConsolePageProps) => (
  <R26ConsolePage options={props} batch={8} catalog={FEATURE_CATALOG} />
);
export default R26Batch8ConsolePage;
