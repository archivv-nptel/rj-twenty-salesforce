import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F26',
    label: 'Branded Email Edge & Reply Pipe',
    description:
      'R25 branded outbound email edge routing, DKIM/DMARC verification, inbound reply threading, and bounce threshold policies.',
    defaultTemplate: {
      senderDomain: 'mail.acme-enterprise.example',
      dkimSelector: 'r25edge2026',
      inboundReplyPipe: 'crm-thread-matcher-v2',
      dmarcPolicy: 'reject',
      maxBounceRatePct: 2.5,
    },
  },
  {
    key: 'R26-F27',
    label: 'SSO, SCIM & Immutable Audit Log',
    description:
      'Enterprise SAML/OIDC single sign-on, SCIM 2.0 directory provisioning, and tamper-evident immutable audit log retention.',
    defaultTemplate: {
      ssoProtocol: 'OIDC',
      idpIssuer: 'https://idp.acme-enterprise.example',
      scimProvisioningEnabled: true,
      auditRetentionDays: 2555,
      hashChainAlgorithm: 'SHA-256',
    },
  },
  {
    key: 'R26-F28',
    label: 'LightRAG Multi-Hop Context',
    description:
      'R42 LightRAG multi-hop graph-augmented retrieval, hop depth controls, entity ranking limits, and grounded citation rules.',
    defaultTemplate: {
      retrievalMode: 'hybrid-graph-vector',
      maxHops: 3,
      topKEntities: 12,
      embeddingModel: 'text-embedding-3-large',
      citationsRequired: true,
    },
  },
  {
    key: 'R26-F29',
    label: 'Multilingual TTS & Voice Commands',
    description:
      'R02 multilingual text-to-speech synthesis and R10 real-time voice command mode with locale fallbacks and wake thresholds.',
    defaultTemplate: {
      defaultLocale: 'en-US',
      supportedLocales: ['en-US', 'es-ES', 'fr-FR', 'hi-IN'],
      voiceProfile: 'neural-neutral-v2',
      audioFormat: 'opus',
      wakeConfidenceThreshold: 0.82,
    },
  },
  {
    key: 'R26-F30',
    label: 'Neural OCR & Attachment Ingestion',
    description:
      'R34 neural document OCR pipelines and R43 attachment ingestion with MIME allow-lists, table extraction, and malware scanning.',
    defaultTemplate: {
      ocrEngine: 'neural-layout-v3',
      allowedMimeTypes: ['application/pdf', 'image/png', 'image/jpeg'],
      maxAttachmentSizeMb: 25,
      extractTables: true,
      malwareScanPolicy: 'BLOCK_UNTIL_CLEAN',
    },
  },
];
type R26Batch6ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch6ConsolePage = (props: R26Batch6ConsolePageProps) => (
  <R26ConsolePage {...props} batch={6} catalog={FEATURE_CATALOG} />
);
