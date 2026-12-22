import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F31',
    label: 'Air-Gapped Sovereign Helm Bundle',
    description:
      'Offline sovereign Docker and Helm deployment bundle with SBOM attestation, local OCI registry mirroring, and FIPS TLS profiles.',
    defaultTemplate: {
      bundleVersion: '2026.12.1',
      registryMirror: 'oci.sovereign-airgap.internal:5000',
      helmChartRelease: 'twenty-sovereign-r26',
      fipsTlsEnabled: true,
      sbomAttestationFormat: 'SPDX-2.3',
    },
  },
  {
    key: 'R26-F32',
    label: 'Sandboxed Plugin Marketplace Runtime',
    description:
      'Isolated plugin marketplace hook runtime with WebAssembly/worker sandboxing, CPU/memory quotas, and signed manifest verification.',
    defaultTemplate: {
      pluginId: 'com.acme.crm-hook-enricher',
      runtimeEngine: 'wasm-isolate-v2',
      maxMemoryMb: 128,
      timeoutMs: 2500,
      signatureVerification: 'ED25519_REQUIRED',
    },
  },
  {
    key: 'R26-F33',
    label: 'Full i18n, RTL & Regional Compliance',
    description:
      'Complete internationalization, right-to-left layout packs, and regional data-residency compliance controls for global workspaces.',
    defaultTemplate: {
      defaultLocale: 'ar-SA',
      rtlLayoutEnabled: true,
      supportedLocales: ['en-US', 'ar-SA', 'he-IL', 'de-DE', 'ja-JP'],
      residencyRegion: 'eu-central-1',
      complianceFrameworks: ['GDPR', 'PDPL', 'SOC2'],
    },
  },
  {
    key: 'R26-F34',
    label: 'Offline-First PWA & Push Alerts',
    description:
      'Offline-first responsive progressive web app sync queue, conflict resolution strategy, and Web Push notification channels.',
    defaultTemplate: {
      cacheStrategy: 'stale-while-revalidate',
      conflictResolution: 'server-version-wins',
      maxOfflineQueueSize: 500,
      pushChannel: 'web-push-vapid-v2',
      syncIntervalSeconds: 30,
    },
  },
  {
    key: 'R26-F35',
    label: 'Self-Optimizing Autonomous Agent v2',
    description:
      'Autonomous domain agent v2 with bounded tool-call budgets, evaluation feedback loops, and human-in-the-loop escalation thresholds.',
    defaultTemplate: {
      agentProfile: 'revenue-ops-optimizer-v2',
      autonomyTier: 'GUARDRAILED_AUTO',
      maxToolCallsPerRun: 15,
      confidenceEscalationThreshold: 0.85,
      feedbackLoopEnabled: true,
    },
  },
];
type R26Batch7ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch7ConsolePage = (props: R26Batch7ConsolePageProps) => (
  <R26ConsolePage {...props} batch={7} catalog={FEATURE_CATALOG} />
);
