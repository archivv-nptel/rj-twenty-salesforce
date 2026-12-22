import { t } from '@lingui/core/macro';
import templates from '../templates/batch14.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F66',
    get label() {
      return t`Partner & Channel PRM Deal-Registration Portal`;
    },
    get description() {
      return t`Channel partner portal managing deal registrations, conflict checks, tier-based margin protection, and approval SLAs across reseller ecosystems.`;
    },
    defaultTemplate: templates['R26-F66'],
  },
  {
    key: 'R26-F67',
    get label() {
      return t`Customer-Success Renewal Playbooks & Health Timeline`;
    },
    get description() {
      return t`Renewal orchestration workbench combining multi-factor account health timelines, automated QBR playbooks, and expansion risk triggers.`;
    },
    defaultTemplate: templates['R26-F67'],
  },
  {
    key: 'R26-F68',
    get label() {
      return t`Real-Time Fuzzy Deduplication & Golden-Record Merge`;
    },
    get description() {
      return t`Streaming entity-resolution engine detecting duplicate accounts and contacts via trigram/Jaro-Winkler scoring with deterministic golden-record survivorship.`;
    },
    defaultTemplate: templates['R26-F68'],
  },
  {
    key: 'R26-F69',
    get label() {
      return t`Bidirectional Warehouse Reverse-ETL (Snowflake/BQ/CH)`;
    },
    get description() {
      return t`Bi-directional sync pipeline connecting Snowflake, BigQuery, and ClickHouse marts with CRM objects using cursor checkpoints and schema-drift guards.`;
    },
    defaultTemplate: templates['R26-F69'],
  },
  {
    key: 'R26-F70',
    get label() {
      return t`Autonomous Web/Filing Account Enrichment Worker`;
    },
    get description() {
      return t`Asynchronous worker harvesting public corporate filings, domain signals, and firmographic updates to enrich account records with cited provenance.`;
    },
    defaultTemplate: templates['R26-F70'],
  },
];
type R26Batch14ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch14ConsolePage = (props: R26Batch14ConsolePageProps) => (
  <R26ConsolePage options={props} batch={14} catalog={FEATURE_CATALOG} />
);
export default R26Batch14ConsolePage;
