/** @jest-environment node */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  emailReviewDraft,
  R26FeatureControlPanel,
  type R26ControlPanelRecord,
  type R26FormFieldDefinition,
} from '@/r26-prod/components/R26FeatureControlPanel';

const TEST_FIELDS: readonly R26FormFieldDefinition[] = [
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
    defaultValue: 'WAVE_1',
    placeholder: 'e.g. WAVE_1_CORE',
  },
  {
    name: 'batchSize',
    label: 'Batch Size',
    type: 'number',
    required: true,
    min: 1,
    max: 5000,
    defaultValue: 500,
  },
  {
    name: 'dryRun',
    label: 'Dry Run Mode',
    type: 'boolean',
    defaultValue: false,
  },
];

const TEST_RECORDS: readonly R26ControlPanelRecord[] = [
  {
    id: 'rec-alpha',
    name: 'Enterprise SFDC Wave',
    status: 'ACTIVE',
    version: 3,
    auditChecksum: 'sha256-alpha',
    payload: {
      sourceCrm: 'SALESFORCE',
      migrationWave: 'WAVE_1_CORE',
      batchSize: 500,
      dryRun: false,
    },
  },
  {
    id: 'rec-beta',
    name: 'HubSpot Contacts',
    status: 'COMPLETED',
    version: 5,
    payload: {
      sourceCrm: 'HUBSPOT',
      migrationWave: 'WAVE_2_CONTACTS',
      batchSize: 250,
      dryRun: true,
    },
  },
  {
    id: 'rec-gamma',
    name: 'Fallback Sync',
    status: 'DEGRADED',
    version: 2,
    payload: {
      sourceCrm: 'SALESFORCE',
      migrationWave: 'WAVE_3_FALLBACK',
      batchSize: 100,
      dryRun: true,
    },
  },
  {
    id: 'rec-delta',
    name: 'Broken Pipeline',
    status: 'FAILED',
    version: 1,
    payload: {
      sourceCrm: 'HUBSPOT',
      migrationWave: 'WAVE_4_ERR',
      batchSize: 50,
      dryRun: false,
    },
  },
];

describe('R26FeatureControlPanel', () => {
  it('renders structured typed form fields (select, text, number, boolean) and Advanced JSON toggle', () => {
    const html = renderToStaticMarkup(
      createElement(R26FeatureControlPanel, {
        featureKey: 'R26-F71',
        featureLabel: 'SFDC / HubSpot Migrator',
        featureDescription: 'Zero-downtime Bulk API 2.0 migrator',
        fields: TEST_FIELDS,
        records: [],
        idempotencyKey: 'idem-structured-001',
        defaultTemplate: { extraMeta: 'preserved' },
      }),
    );

    expect(html).toContain('SFDC / HubSpot Migrator');
    expect(html).toContain('Source CRM');
    expect(html).toContain('Salesforce');
    expect(html).toContain('HubSpot');
    expect(html).toContain('Migration Wave');
    expect(html).toContain('Batch Size');
    expect(html).toContain('Dry Run Mode');
    expect(html).toContain('data-testid="r26-toggle-json-mode"');
    expect(html).toContain('Advanced JSON');
    expect(html).toContain('idem-structured-001');
  });

  it('renders live search input, status filter options, version badges, and Stream Checkpoints buttons', () => {
    const html = renderToStaticMarkup(
      createElement(R26FeatureControlPanel, {
        featureKey: 'R26-F71',
        featureLabel: 'Migrator',
        fields: TEST_FIELDS,
        records: TEST_RECORDS,
        onStreamCheckpoints: jest.fn(async () => []),
      }),
    );

    expect(html).toContain('data-testid="r26-record-search"');
    expect(html).toContain('data-testid="r26-status-filter"');
    expect(html).toContain('ALL');
    expect(html).toContain('ACTIVE');
    expect(html).toContain('COMPLETED');
    expect(html).toContain('DEGRADED');
    expect(html).toContain('FAILED');
    expect(html).toContain('rec-alpha');
    expect(html).toContain('v3');
    expect(html).toContain('v5');
    expect(html).toContain('v2');
    expect(html).toContain('v1');
    expect(html).toContain('data-testid="r26-sse-stream-btn"');
    expect(html).toContain('Stream Checkpoints');
  });

  it('renders 409 Conflict banner, degraded-mode banner, error banner, and success banner', () => {
    const html = renderToStaticMarkup(
      createElement(R26FeatureControlPanel, {
        featureKey: 'R26-F74',
        featureLabel: 'Read Replica',
        fields: TEST_FIELDS,
        records: TEST_RECORDS,
        degradedMode: true,
        conflictMessage:
          '409 Conflict: record version changed to v4; reload required',
        errorMessage: 'Replica connection timed out',
        successMessage: 'Query plan saved successfully',
      }),
    );

    expect(html).toContain(
      '409 Conflict: record version changed to v4; reload required',
    );
    expect(html).toContain('Replica connection timed out');
    expect(html).toContain('Query plan saved successfully');
    expect(html.toLowerCase()).toContain('degraded');
  });

  it('renders loading and empty states cleanly', () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(R26FeatureControlPanel, {
        featureKey: 'R26-F73',
        fields: TEST_FIELDS,
        records: [],
        loading: true,
        emptyStateTestId: 'r26-f73-empty',
      }),
    );
    expect(loadingHtml).not.toContain('r26-f73-empty');
    expect(loadingHtml).toContain('data-testid="r26-sse-log"');

    const emptyHtml = renderToStaticMarkup(
      createElement(R26FeatureControlPanel, {
        featureKey: 'R26-F73',
        fields: TEST_FIELDS,
        records: [],
        loading: false,
        emptyStateTestId: 'r26-f73-empty',
      }),
    );
    expect(emptyHtml).toContain('r26-f73-empty');
  });
});

it('offers undo only for a reversible candidate merge', () => {
  const render = (featureKey: string, reversible: boolean) =>
    renderToStaticMarkup(
      createElement(R26FeatureControlPanel, {
        featureKey,
        fields: [],
        records: [{ ...TEST_RECORDS[0], payload: { dedupe: { reversible } } }],
        onUpdate: jest.fn(),
      }),
    );
  expect(render('R26-F68', true)).toContain('Undo merge');
  expect(render('R26-F68', false)).not.toContain('Undo merge');
  expect(render('R26-F66', true)).not.toContain('Undo merge');
});

it('shows a conflict warning without offering to undo a rejected merge', () => {
  const html = renderToStaticMarkup(
    createElement(R26FeatureControlPanel, {
      featureKey: 'R26-F68',
      fields: [],
      records: [
        {
          ...TEST_RECORDS[0],
          payload: {
            dedupe: { reversible: false, reviewPairCount: 1, clusters: [] },
          },
        },
      ],
      onUpdate: jest.fn(),
    }),
  );
  expect(html).toContain(
    'Conflicting email addresses or domains were kept separate.',
  );
  expect(html).not.toContain('Undo merge');
});

it('omits only the null review disposition without mutating the saved email', () => {
  const saved = { reviewDisposition: null, subject: 'subject' };
  expect(emailReviewDraft(saved)).toEqual({ subject: 'subject' });
  expect(saved.reviewDisposition).toBeNull();
  expect(emailReviewDraft({ reviewDisposition: 'FLAGGED' })).toEqual({
    reviewDisposition: 'FLAGGED',
  });
});
