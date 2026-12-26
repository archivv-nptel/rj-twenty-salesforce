import { t } from '@lingui/core/macro';
import templates from '../templates/batch15.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F71',
    get label() {
      return t`Zero-Downtime Salesforce & HubSpot One-Click Migrator`;
    },
    get description() {
      return t`Dual-write shadow migrator importing Salesforce and HubSpot objects, custom fields, and history with parity checksums and instant cutover rollback.`;
    },
    defaultTemplate: templates['R26-F71'],
  },
  {
    key: 'R26-F72',
    get label() {
      return t`Granular R22 ReBAC Row, Field & Territory Security`;
    },
    get description() {
      return t`Relationship-based access control policy engine enforcing row-level ownership, field masking, and hierarchical territory visibility across CRM records.`;
    },
    defaultTemplate: templates['R26-F72'],
  },
  {
    key: 'R26-F73',
    get label() {
      return t`Production Revenue MCP Server for P3 Kestrel Agents`;
    },
    get description() {
      return t`Scoped Model Context Protocol server exposing audited revenue read/action tools, rate limits, and human-approval gates to P3 Kestrel agents.`;
    },
    defaultTemplate: templates['R26-F73'],
  },
  {
    key: 'R26-F74',
    get label() {
      return t`GraphQL + SQL-Over-API Read Replica for RevOps & R37`;
    },
    get description() {
      return t`Isolated read-replica gateway serving bounded GraphQL and parameterized SQL queries for RevOps dashboards and R37 analytics workloads.`;
    },
    defaultTemplate: templates['R26-F74'],
  },
  {
    key: 'R26-F75',
    get label() {
      return t`Sovereign Air-Gapped & Regional Data-Residency Shards`;
    },
    get description() {
      return t`Tenant shard placement controller enforcing EU/US/APAC residency boundaries, customer-managed KMS keys, and air-gapped egress policies.`;
    },
    defaultTemplate: templates['R26-F75'],
  },
];
type R26Batch15ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch15ConsolePage = (props: R26Batch15ConsolePageProps) => (
  <R26ConsolePage options={props} batch={15} catalog={FEATURE_CATALOG} />
);
export default R26Batch15ConsolePage;
