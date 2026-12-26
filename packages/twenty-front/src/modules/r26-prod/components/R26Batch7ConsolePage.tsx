import { t } from '@lingui/core/macro';
import templates from '../templates/batch7.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F31',
    get label() {
      return t`Air-Gapped Sovereign Helm Bundle`;
    },
    get description() {
      return t`Offline sovereign Docker and Helm deployment bundle with SBOM attestation, local OCI registry mirroring, and FIPS TLS profiles.`;
    },
    defaultTemplate: templates['R26-F31'],
  },
  {
    key: 'R26-F32',
    get label() {
      return t`Sandboxed Plugin Marketplace Runtime`;
    },
    get description() {
      return t`Isolated plugin marketplace hook runtime with WebAssembly/worker sandboxing, CPU/memory quotas, and signed manifest verification.`;
    },
    defaultTemplate: templates['R26-F32'],
  },
  {
    key: 'R26-F33',
    get label() {
      return t`Full i18n, RTL & Regional Compliance`;
    },
    get description() {
      return t`Complete internationalization, right-to-left layout packs, and regional data-residency compliance controls for global workspaces.`;
    },
    defaultTemplate: templates['R26-F33'],
  },
  {
    key: 'R26-F34',
    get label() {
      return t`Offline-First PWA & Push Alerts`;
    },
    get description() {
      return t`Offline-first responsive progressive web app sync queue, conflict resolution strategy, and Web Push notification channels.`;
    },
    defaultTemplate: templates['R26-F34'],
  },
  {
    key: 'R26-F35',
    get label() {
      return t`Self-Optimizing Autonomous Agent v2`;
    },
    get description() {
      return t`Autonomous domain agent v2 with bounded tool-call budgets, evaluation feedback loops, and human-in-the-loop escalation thresholds.`;
    },
    defaultTemplate: templates['R26-F35'],
  },
];
type R26Batch7ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch7ConsolePage = (props: R26Batch7ConsolePageProps) => (
  <R26ConsolePage options={props} batch={7} catalog={FEATURE_CATALOG} />
);
