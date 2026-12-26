import { t } from '@lingui/core/macro';
import templates from '../templates/batch2.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F06',
    get label() {
      return t`Hybrid CRM Search`;
    },
    get description() {
      return t`R24 sub-second hybrid lexical + vector CRM search indexes, queries, and reranking policies.`;
    },
    defaultTemplate: templates['R26-F06'],
  },
  {
    key: 'R26-F07',
    get label() {
      return t`WebRTC Sales Dialer`;
    },
    get description() {
      return t`R27 embedded WebRTC sales dialer sessions, SIP trunk routing, call recording, and dispositions.`;
    },
    defaultTemplate: templates['R26-F07'],
  },
  {
    key: 'R26-F08',
    get label() {
      return t`Zero-Loss CRM Migrator`;
    },
    get description() {
      return t`Salesforce & HubSpot zero-loss migration runs, field mappings, checksum verification, and cutover state.`;
    },
    defaultTemplate: templates['R26-F08'],
  },
  {
    key: 'R26-F09',
    get label() {
      return t`AuthZed ReBAC Isolation`;
    },
    get description() {
      return t`R22 AuthZed SpiceDB relationship-based access control tuples, tenant boundaries, and ZedToken guards.`;
    },
    defaultTemplate: templates['R26-F09'],
  },
  {
    key: 'R26-F10',
    get label() {
      return t`AI Router & DLP Guardrails`;
    },
    get description() {
      return t`R38 unified AI model routing policies, PII/DLP redaction rules, token budgets, and fallback chains.`;
    },
    defaultTemplate: templates['R26-F10'],
  },
];
type R26Batch2ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch2ConsolePage = (props: R26Batch2ConsolePageProps) => (
  <R26ConsolePage options={props} batch={2} catalog={FEATURE_CATALOG} />
);
