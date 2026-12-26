import { t } from '@lingui/core/macro';
import templates from '../templates/batch3.json';
import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F11',
    get label() {
      return t`Telemetry & Usage Metering`;
    },
    get description() {
      return t`R07 telemetry error capture, usage metering hooks, quota counters, and error-budget sampling policies.`;
    },
    defaultTemplate: templates['R26-F11'],
  },
  {
    key: 'R26-F12',
    get label() {
      return t`Typed MCP Server Contract`;
    },
    get description() {
      return t`Typed Model Context Protocol server tool schemas, JSON Schema validation contracts, and execution limits.`;
    },
    defaultTemplate: templates['R26-F12'],
  },
  {
    key: 'R26-F13',
    get label() {
      return t`CloudEvents Workflow Bridge`;
    },
    get description() {
      return t`R03 CloudEvents v1.0 durable workflow bridge subscriptions, dead-letter queues, and retry policies.`;
    },
    defaultTemplate: templates['R26-F13'],
  },
  {
    key: 'R26-F14',
    get label() {
      return t`Hybrid Search Adapter`;
    },
    get description() {
      return t`R24 hybrid lexical + vector search adapter configurations, BM25/embedding weights, and cross-encoder reranking.`;
    },
    defaultTemplate: templates['R26-F14'],
  },
  {
    key: 'R26-F15',
    get label() {
      return t`Contract & Load CI Suite`;
    },
    get description() {
      return t`Automated contract, load, and regression CI quality gates, latency budgets, and release verification runs.`;
    },
    defaultTemplate: templates['R26-F15'],
  },
];
type R26Batch3ConsolePageProps = Omit<R26ConsolePageProps, 'catalog' | 'batch'>;
export const R26Batch3ConsolePage = (props: R26Batch3ConsolePageProps) => (
  <R26ConsolePage options={props} batch={3} catalog={FEATURE_CATALOG} />
);
