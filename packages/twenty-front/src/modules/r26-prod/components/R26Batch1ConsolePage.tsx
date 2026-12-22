import { t } from '@lingui/core/macro';
import templates from '../templates/batch1.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F01',
    get label() {
      return t`Territory ReBAC`;
    },
    get description() {
      return t`Territory & field-level relationship-based access control policies.`;
    },
    defaultTemplate: templates['R26-F01'],
  },
  {
    key: 'R26-F02',
    get label() {
      return t`Deal-to-Cash`;
    },
    get description() {
      return t`R20/R33 billing, e-signature, and invoice synchronization state.`;
    },
    defaultTemplate: templates['R26-F02'],
  },
  {
    key: 'R26-F03',
    get label() {
      return t`Account Research`;
    },
    get description() {
      return t`Autonomous AI account research briefings, signals, and enrichment runs.`;
    },
    defaultTemplate: templates['R26-F03'],
  },
  {
    key: 'R26-F04',
    get label() {
      return t`Email Edge Sync`;
    },
    get description() {
      return t`R25 omnichannel email edge synchronization checkpoints and mailboxes.`;
    },
    defaultTemplate: templates['R26-F04'],
  },
  {
    key: 'R26-F05',
    get label() {
      return t`Revenue Forecasting`;
    },
    get description() {
      return t`AI revenue forecasting scenarios, pipeline weighting, and BI snapshots.`;
    },
    defaultTemplate: templates['R26-F05'],
  },
];
type R26Batch1ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch1ConsolePage = (props: R26Batch1ConsolePageProps) => (
  <R26ConsolePage options={props} batch={1} catalog={FEATURE_CATALOG} />
);
