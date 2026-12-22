import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F71',
    label: 'Zero-Downtime Salesforce & HubSpot One-Click Migrator',
    description:
      'Dual-write shadow migrator importing Salesforce and HubSpot objects, custom fields, and history with parity checksums and instant cutover rollback.',
    defaultTemplate: {
      sourceCrm: 'SALESFORCE',
      migrationWave: 'WAVE_1_CORE_OBJECTS',
      objects: ['Account', 'Contact', 'Opportunity'],
      cutoverMode: 'ZERO_DOWNTIME_DUAL_WRITE',
      batchSize: 500,
      parityCheckEnabled: true,
      dryRun: false,
    },
    fields: [
      {
        name: 'sourceCrm',
        label: 'Source CRM',
        type: 'select',
        required: true,
        defaultValue: 'SALESFORCE',
        options: [
          { label: 'Salesforce', value: 'SALESFORCE' },
          { label: 'HubSpot', value: 'HUBSPOT' },
        ],
      },
      {
        name: 'migrationWave',
        label: 'Migration Wave',
        type: 'text',
        required: true,
        defaultValue: 'WAVE_1_CORE_OBJECTS',
      },
      {
        name: 'cutoverMode',
        label: 'Cutover Mode',
        type: 'select',
        required: true,
        defaultValue: 'ZERO_DOWNTIME_DUAL_WRITE',
        options: [
          {
            label: 'Zero-Downtime Dual Write',
            value: 'ZERO_DOWNTIME_DUAL_WRITE',
          },
          { label: 'Shadow Read Only', value: 'SHADOW_READ_ONLY' },
          { label: 'Immediate Cutover', value: 'IMMEDIATE_CUTOVER' },
        ],
      },
      {
        name: 'batchSize',
        label: 'Batch Size',
        type: 'number',
        required: true,
        min: 1,
        max: 10000,
        defaultValue: 500,
      },
      {
        name: 'parityCheckEnabled',
        label: 'Parity Check Enabled',
        type: 'boolean',
        defaultValue: true,
      },
      {
        name: 'dryRun',
        label: 'Dry Run',
        type: 'boolean',
        defaultValue: false,
      },
    ],
  },
  {
    key: 'R26-F72',
    label: 'Granular R22 ReBAC Row, Field & Territory Security',
    description:
      'Relationship-based access control policy engine enforcing row-level ownership, field masking, and hierarchical territory visibility across CRM records.',
    defaultTemplate: {
      policyKey: 'EMEA_ENTERPRISE_TERRITORY_V2',
      objectName: 'opportunity',
      scopeType: 'ROW_FIELD_TERRITORY',
      territoryPath: 'global/emea/dach',
      allowedRoles: ['account_executive', 'regional_vp'],
      maskedFields: ['internalMarginPct', 'legalHoldNotes'],
      denyByDefault: true,
    },
    fields: [
      {
        name: 'policyKey',
        label: 'Policy Key',
        type: 'text',
        required: true,
        defaultValue: 'EMEA_ENTERPRISE_TERRITORY_V2',
      },
      {
        name: 'objectName',
        label: 'Object Name',
        type: 'text',
        required: true,
        defaultValue: 'opportunity',
      },
      {
        name: 'scopeType',
        label: 'Scope Type',
        type: 'select',
        required: true,
        defaultValue: 'ROW_FIELD_TERRITORY',
        options: [
          { label: 'Row + Field + Territory', value: 'ROW_FIELD_TERRITORY' },
          { label: 'Row Only', value: 'ROW_ONLY' },
          { label: 'Field Masking', value: 'FIELD_MASKING' },
        ],
      },
      {
        name: 'territoryPath',
        label: 'Territory Path',
        type: 'text',
        required: true,
        defaultValue: 'global/emea/dach',
      },
      {
        name: 'denyByDefault',
        label: 'Deny By Default',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    key: 'R26-F73',
    label: 'Production Revenue MCP Server for P3 Kestrel Agents',
    description:
      'Scoped Model Context Protocol server exposing audited revenue read/action tools, rate limits, and human-approval gates to P3 Kestrel agents.',
    defaultTemplate: {
      serverKey: 'kestrel-revenue-mcp-prod',
      agentClass: 'P3_KESTREL',
      enabledTools: [
        'search_opportunities',
        'forecast_rollup',
        'draft_renewal_brief',
      ],
      requireHumanApproval: true,
      maxCallsPerMinute: 120,
      auditTrailMode: 'FULL_PAYLOAD_HASH',
    },
    fields: [
      {
        name: 'serverKey',
        label: 'Server Key',
        type: 'text',
        required: true,
        defaultValue: 'kestrel-revenue-mcp-prod',
      },
      {
        name: 'agentClass',
        label: 'Agent Class',
        type: 'select',
        required: true,
        defaultValue: 'P3_KESTREL',
        options: [
          { label: 'P3 Kestrel', value: 'P3_KESTREL' },
          { label: 'Read-Only Analyst', value: 'READ_ONLY_ANALYST' },
        ],
      },
      {
        name: 'maxCallsPerMinute',
        label: 'Max Calls Per Minute',
        type: 'number',
        required: true,
        min: 1,
        max: 10000,
        defaultValue: 120,
      },
      {
        name: 'auditTrailMode',
        label: 'Audit Trail Mode',
        type: 'select',
        required: true,
        defaultValue: 'FULL_PAYLOAD_HASH',
        options: [
          { label: 'Full Payload Hash', value: 'FULL_PAYLOAD_HASH' },
          { label: 'Metadata Only', value: 'METADATA_ONLY' },
        ],
      },
      {
        name: 'requireHumanApproval',
        label: 'Require Human Approval',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    key: 'R26-F74',
    label: 'GraphQL + SQL-Over-API Read Replica for RevOps & R37',
    description:
      'Isolated read-replica gateway serving bounded GraphQL and parameterized SQL queries for RevOps dashboards and R37 analytics workloads.',
    defaultTemplate: {
      replicaPool: 'revops-r37-readonly-01',
      queryEngine: 'SQL_OVER_API',
      allowedSchemas: ['crm_gold', 'revops_marts'],
      maxRowLimit: 10000,
      statementTimeoutMs: 5000,
      readConsistency: 'EVENTUAL_MAX_2S_LAG',
    },
    fields: [
      {
        name: 'replicaPool',
        label: 'Replica Pool',
        type: 'text',
        required: true,
        defaultValue: 'revops-r37-readonly-01',
      },
      {
        name: 'queryEngine',
        label: 'Query Engine',
        type: 'select',
        required: true,
        defaultValue: 'SQL_OVER_API',
        options: [
          { label: 'SQL Over API', value: 'SQL_OVER_API' },
          { label: 'GraphQL Read Only', value: 'GRAPHQL_READ_ONLY' },
        ],
      },
      {
        name: 'maxRowLimit',
        label: 'Max Row Limit',
        type: 'number',
        required: true,
        min: 1,
        max: 100000,
        defaultValue: 10000,
      },
      {
        name: 'statementTimeoutMs',
        label: 'Statement Timeout (ms)',
        type: 'number',
        required: true,
        min: 100,
        max: 60000,
        defaultValue: 5000,
      },
      {
        name: 'readConsistency',
        label: 'Read Consistency',
        type: 'select',
        required: true,
        defaultValue: 'EVENTUAL_MAX_2S_LAG',
        options: [
          { label: 'Eventual (Max 2s Lag)', value: 'EVENTUAL_MAX_2S_LAG' },
          {
            label: 'Strong Read After Write',
            value: 'STRONG_READ_AFTER_WRITE',
          },
        ],
      },
    ],
  },
  {
    key: 'R26-F75',
    label: 'Sovereign Air-Gapped & Regional Data-Residency Shards',
    description:
      'Tenant shard placement controller enforcing EU/US/APAC residency boundaries, customer-managed KMS keys, and air-gapped egress policies.',
    defaultTemplate: {
      shardId: 'shard-eu-central-1a',
      residencyRegion: 'EU_CENTRAL_1',
      airGappedMode: true,
      kmsKeyArnAlias: 'alias/twenty-eu-cmk-prod',
      crossRegionReplication: 'DENY_ALL',
      egressAllowlist: ['internal-proxy.eu.example'],
    },
    fields: [
      {
        name: 'shardId',
        label: 'Shard ID',
        type: 'text',
        required: true,
        defaultValue: 'shard-eu-central-1a',
      },
      {
        name: 'residencyRegion',
        label: 'Residency Region',
        type: 'select',
        required: true,
        defaultValue: 'EU_CENTRAL_1',
        options: [
          { label: 'EU Central 1', value: 'EU_CENTRAL_1' },
          { label: 'US East 1', value: 'US_EAST_1' },
          { label: 'AP South 1', value: 'AP_SOUTH_1' },
        ],
      },
      {
        name: 'kmsKeyArnAlias',
        label: 'KMS Key Alias',
        type: 'text',
        required: true,
        defaultValue: 'alias/twenty-eu-cmk-prod',
      },
      {
        name: 'crossRegionReplication',
        label: 'Cross-Region Replication',
        type: 'select',
        required: true,
        defaultValue: 'DENY_ALL',
        options: [
          { label: 'Deny All', value: 'DENY_ALL' },
          { label: 'Same Sovereignty Zone', value: 'SAME_ZONE_ONLY' },
        ],
      },
      {
        name: 'airGappedMode',
        label: 'Air-Gapped Mode',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
];
type R26Batch15ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch15ConsolePage = (props: R26Batch15ConsolePageProps) => (
  <R26ConsolePage {...props} batch={15} catalog={FEATURE_CATALOG} />
);
export default R26Batch15ConsolePage;
