import { t } from '@lingui/core/macro';
import templates from '../templates/batch6.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F26',
    get label() {
      return t`Branded Email Edge & Reply Pipe`;
    },
    get description() {
      return t`R25 branded outbound email edge routing, DKIM/DMARC verification, inbound reply threading, and bounce threshold policies.`;
    },
    defaultTemplate: templates['R26-F26'],
  },
  {
    key: 'R26-F27',
    get label() {
      return t`SSO, SCIM & Immutable Audit Log`;
    },
    get description() {
      return t`Enterprise SAML/OIDC single sign-on, SCIM 2.0 directory provisioning, and tamper-evident immutable audit log retention.`;
    },
    defaultTemplate: templates['R26-F27'],
  },
  {
    key: 'R26-F28',
    get label() {
      return t`LightRAG Multi-Hop Context`;
    },
    get description() {
      return t`R42 LightRAG multi-hop graph-augmented retrieval, hop depth controls, entity ranking limits, and grounded citation rules.`;
    },
    defaultTemplate: templates['R26-F28'],
  },
  {
    key: 'R26-F29',
    get label() {
      return t`Multilingual TTS & Voice Commands`;
    },
    get description() {
      return t`R02 multilingual text-to-speech synthesis and R10 real-time voice command mode with locale fallbacks and wake thresholds.`;
    },
    defaultTemplate: templates['R26-F29'],
  },
  {
    key: 'R26-F30',
    get label() {
      return t`Neural OCR & Attachment Ingestion`;
    },
    get description() {
      return t`R34 neural document OCR pipelines and R43 attachment ingestion with MIME allow-lists, table extraction, and malware scanning.`;
    },
    defaultTemplate: templates['R26-F30'],
  },
];
type R26Batch6ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch6ConsolePage = (props: R26Batch6ConsolePageProps) => (
  <R26ConsolePage options={props} batch={6} catalog={FEATURE_CATALOG} />
);
