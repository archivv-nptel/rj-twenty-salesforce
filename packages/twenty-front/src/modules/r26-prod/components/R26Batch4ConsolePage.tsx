import { t } from '@lingui/core/macro';
import templates from '../templates/batch4.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F16',
    get label() {
      return t`OpenAPI & gRPC Typed SDKs`;
    },
    get description() {
      return t`Frozen v1.0 OpenAPI/gRPC contract versions, typed client SDK grants, and deprecation compatibility policies.`;
    },
    defaultTemplate: templates['R26-F16'],
  },
  {
    key: 'R26-F17',
    get label() {
      return t`Storage Partitioning & Backup`;
    },
    get description() {
      return t`PostgreSQL range partitioning schedules, cold object-store tiering buckets, and point-in-time recovery policies.`;
    },
    defaultTemplate: templates['R26-F17'],
  },
  {
    key: 'R26-F18',
    get label() {
      return t`Zero-Knowledge E2EE Vault`;
    },
    get description() {
      return t`R08 zero-knowledge end-to-end encrypted sensitive vault mode, client-held key wrapping, and blind-index policies.`;
    },
    defaultTemplate: templates['R26-F18'],
  },
  {
    key: 'R26-F19',
    get label() {
      return t`Zero-Friction Importer & Templates`;
    },
    get description() {
      return t`Interactive workspace onboarding templates, schema auto-mapping thresholds, and dry-run import pipelines.`;
    },
    defaultTemplate: templates['R26-F19'],
  },
  {
    key: 'R26-F20',
    get label() {
      return t`Stripe Usage Metering & Billing`;
    },
    get description() {
      return t`Stripe usage-based metering events, seat entitlements, overage pricing tiers, and self-serve billing portal rules.`;
    },
    defaultTemplate: templates['R26-F20'],
  },
];
type R26Batch4ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch4ConsolePage = (props: R26Batch4ConsolePageProps) => (
  <R26ConsolePage options={props} batch={4} catalog={FEATURE_CATALOG} />
);
