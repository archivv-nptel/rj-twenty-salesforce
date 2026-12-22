import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F36',
    label: 'Active-Active Multi-Region Geo-Replication',
    description:
      'Active-active multi-region geo-replication topology with CRDT conflict convergence, quorum failover policies, and regional RPO/RTO targets.',
    defaultTemplate: {
      regions: ['us-east-1', 'eu-central-1', 'ap-south-1'],
      replicationMode: 'ACTIVE_ACTIVE_CRDT',
      conflictPolicy: 'lww-element-set',
      targetRpoSeconds: 5,
      targetRtoSeconds: 30,
    },
  },
  {
    key: 'R26-F37',
    label: 'Cross-Org Federated Sharing & Data Marketplace',
    description:
      'Cross-organization federated data sharing agreements with scoped attribute policies, revocable grants, and marketplace listing controls.',
    defaultTemplate: {
      federationId: 'fed-partner-mesh-01',
      sharingMode: 'ZERO_COPY_VIEW',
      allowedScopes: ['crm:accounts:read', 'analytics:summary:read'],
      marketplacePublished: true,
      autoRevokeAfterDays: 90,
    },
  },
  {
    key: 'R26-F38',
    label: 'Standalone Web Application',
    description:
      'Dedicated standalone web application runtime profile covering bundle manifests, edge routing, CSP policy, and session hydration.',
    defaultTemplate: {
      appProfile: 'twenty-standalone-web-r26',
      routingMode: 'edge-spa-ssr-hybrid',
      cspEnforcement: 'STRICT_NONCE',
      offlineShellEnabled: true,
      releaseChannel: 'stable',
    },
  },
  {
    key: 'R26-F39',
    label: 'Standalone Desktop Application',
    description:
      'Standalone desktop application distribution profile with signed auto-updates, OS keychain integration, and native tray notifications.',
    defaultTemplate: {
      desktopShell: 'electron-hardened-r26',
      platforms: ['darwin-arm64', 'win32-x64', 'linux-appimage'],
      autoUpdateChannel: 'signed-delta',
      keychainStorageEnabled: true,
      sandboxedRenderer: true,
    },
  },
  {
    key: 'R26-F40',
    label: 'Final Platform Integration',
    description:
      'End-to-end R26 final platform integration manifest aggregating cross-batch health checks, contract verification, and GA readiness gates.',
    defaultTemplate: {
      releaseTrain: 'R26-GA',
      includedBatches: ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8'],
      contractVerification: 'PASSED',
      zeroTrustHeaderAudit: 'VERIFIED',
      readinessGate: 'READY_FOR_PROMOTION',
    },
  },
];
type R26Batch8ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch8ConsolePage = (props: R26Batch8ConsolePageProps) => (
  <R26ConsolePage {...props} batch={8} catalog={FEATURE_CATALOG} />
);
export default R26Batch8ConsolePage;
