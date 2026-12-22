import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F16',
    label: 'OpenAPI & gRPC Typed SDKs',
    description:
      'Frozen v1.0 OpenAPI/gRPC contract versions, typed client SDK grants, and deprecation compatibility policies.',
    defaultTemplate: {
      contractVersion: 'v1.0.0',
      transport: 'openapi+grpc',
      sdkLanguages: ['typescript', 'python', 'go'],
      grantScope: 'crm:records:read_write',
      deprecationPolicyDays: 365,
    },
  },
  {
    key: 'R26-F17',
    label: 'Storage Partitioning & Backup',
    description:
      'PostgreSQL range partitioning schedules, cold object-store tiering buckets, and point-in-time recovery policies.',
    defaultTemplate: {
      partitionStrategy: 'RANGE_MONTHLY',
      retentionDays: 2555,
      objectStoreBucket: 'twenty-crm-cold-archive',
      pitrEnabled: true,
      backupWindowUtc: '02:00',
    },
  },
  {
    key: 'R26-F18',
    label: 'Zero-Knowledge E2EE Vault',
    description:
      'R08 zero-knowledge end-to-end encrypted sensitive vault mode, client-held key wrapping, and blind-index policies.',
    defaultTemplate: {
      vaultProfile: 'r08-zk-vault-v1',
      cipherSuite: 'AES-256-GCM',
      keyDerivation: 'Argon2id',
      kmsWrapMode: 'CLIENT_HOLD_YOUR_OWN_KEY',
      blindIndexEnabled: true,
    },
  },
  {
    key: 'R26-F19',
    label: 'Zero-Friction Importer & Templates',
    description:
      'Interactive workspace onboarding templates, schema auto-mapping thresholds, and dry-run import pipelines.',
    defaultTemplate: {
      templateId: 'saas-b2b-pipeline-v2',
      sourceFormat: 'CSV',
      autoMapConfidenceThreshold: 0.85,
      dryRunPreview: true,
      batchSize: 500,
    },
  },
  {
    key: 'R26-F20',
    label: 'Stripe Usage Metering & Billing',
    description:
      'Stripe usage-based metering events, seat entitlements, overage pricing tiers, and self-serve billing portal rules.',
    defaultTemplate: {
      planCode: 'enterprise_scale_annual',
      stripeMeterEventName: 'crm_api_units',
      includedSeats: 50,
      overageUnitPriceCents: 15,
      selfServePortalEnabled: true,
    },
  },
];
type R26Batch4ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch4ConsolePage = (props: R26Batch4ConsolePageProps) => (
  <R26ConsolePage {...props} batch={4} catalog={FEATURE_CATALOG} />
);
