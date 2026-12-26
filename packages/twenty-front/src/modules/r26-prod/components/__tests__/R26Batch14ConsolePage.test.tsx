/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch14ApiError,
  R26_BATCH14_ENDPOINTS,
  createR26Batch14Record,
  deleteR26Batch14Record,
  fetchR26Batch14SseSnapshot,
  listR26Batch14Records,
  toggleR26Batch14DegradedMode,
  updateR26Batch14Record,
} from '@/r26-prod/api/r26Batch14Client';
import R26Batch14ConsolePageDefault, {
  R26Batch14ConsolePage,
} from '@/r26-prod/components/R26Batch14ConsolePage';

const FORBIDDEN_SPOOFABLE_HEADERS = [
  'x-tenant-id',
  'x-actor-id',
  'x-actor-roles',
  'x-actor-permissions',
];

function normalizeHeaders(
  headersInit: RequestInit['headers'],
): Record<string, string> {
  const normalized: Record<string, string> = {};
  if (headersInit instanceof Headers) {
    headersInit.forEach((value, key) => {
      normalized[key.toLowerCase()] = value;
    });
  } else if (Array.isArray(headersInit)) {
    for (const [key, value] of headersInit) {
      normalized[key.toLowerCase()] = value;
    }
  } else if (headersInit) {
    for (const [key, value] of Object.entries(headersInit)) {
      normalized[key.toLowerCase()] = value;
    }
  }
  return normalized;
}

function assertNoSpoofableHeaders(headersInit: RequestInit['headers']): void {
  const normalized = normalizeHeaders(headersInit);
  for (const forbidden of FORBIDDEN_SPOOFABLE_HEADERS) {
    expect(normalized[forbidden]).toBeUndefined();
  }
}

describe('R26Batch14ConsolePage & r26Batch14Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('exports R26Batch14ConsolePage as both named and default export', () => {
    expect(R26Batch14ConsolePageDefault).toBe(R26Batch14ConsolePage);
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 14 feature codes, titles, usage counters, route toggle, and empty state', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch14ConsolePage, { initialUsageCount: 9 }),
    );
    expect(html).toContain('R26 Batch 14 Production CRUD Console');
    expect(html).toContain('R26-F66');
    expect(html).toContain(
      'Partner &amp; Channel PRM Deal-Registration Portal',
    );
    expect(html).toContain('R26-F67');
    expect(html).toContain(
      'Customer-Success Renewal Playbooks &amp; Health Timeline',
    );
    expect(html).toContain('R26-F68');
    expect(html).toContain(
      'Real-Time Fuzzy Deduplication &amp; Golden-Record Merge',
    );
    expect(html).toContain('R26-F69');
    expect(html).toContain(
      'Bidirectional Warehouse Reverse-ETL (Snowflake/BQ/CH)',
    );
    expect(html).toContain('R26-F70');
    expect(html).toContain('Autonomous Web/Filing Account Enrichment Worker');
    expect(html).toContain('/api/v2/r26/f66/partner-prm-deal-reg');
    expect(html).toContain('r26-batch14-route-toggle');
    expect(html).toContain('Use Alias Route');
    expect(html).toContain('PRIMARY');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch14-usage-counters');
    expect(html).toContain('9');
    expect(html).toContain('r26-batch14-empty-state');
  });

  it('SSR renders loading, error, degraded, alias route, and success UI states cleanly', () => {
    const loadingHtml = renderToStaticMarkup(
      React.createElement(R26Batch14ConsolePage, {
        initialFeature: 'R26-F66',
        initialLoading: true,
      }),
    );
    expect(loadingHtml).toContain('r26-batch14-loading-status');
    expect(loadingHtml).toContain('Loading R26-F66 records...');
    expect(loadingHtml).not.toContain('r26-batch14-empty-state');

    const errorHtml = renderToStaticMarkup(
      React.createElement(R26Batch14ConsolePage, {
        initialFeature: 'R26-F67',
        initialError: {
          status: 503,
          message: 'Renewal playbook service unavailable',
        },
      }),
    );
    expect(errorHtml).toContain('r26-batch14-error-banner');
    expect(errorHtml).toContain('HTTP 503:');
    expect(errorHtml).toContain('Renewal playbook service unavailable');
    expect(errorHtml).toContain('/api/v2/r26/f67/cs-renewal-playbooks');

    const degradedHtml = renderToStaticMarkup(
      React.createElement(R26Batch14ConsolePage, {
        initialFeature: 'R26-F68',
        initialDegradedMode: true,
      }),
    );
    expect(degradedHtml).toContain('r26-batch14-degraded-banner');
    expect(degradedHtml).toContain('Degraded Mode Active for R26-F68');
    expect(degradedHtml).toContain('Disable Degraded Mode');
    expect(degradedHtml).toContain('/api/v2/r26/f68/fuzzy-dedupe-merge');

    const warehouseAliasHtml = renderToStaticMarkup(
      React.createElement(R26Batch14ConsolePage, {
        initialFeature: 'R26-F69',
        useAlias: true,
      }),
    );
    expect(warehouseAliasHtml).toContain(
      '/api/v2/r26/f69/warehouse-reverse-etl',
    );
    expect(warehouseAliasHtml).toContain('Use Primary Route');
    expect(warehouseAliasHtml).toContain('ALIAS');

    const successRecord = {
      id: 'rec-b14-ssr-1',
      featureKey: 'R26-F70' as const,
      status: 'ACTIVE',
      version: 2,
      auditChecksum: 'e'.repeat(64),
      payload: {
        accountId: 'acc-ent-7001',
        domain: 'acme-industrial.example',
      },
    };
    const successHtml = renderToStaticMarkup(
      React.createElement(R26Batch14ConsolePage, {
        initialFeature: 'R26-F70',
        initialRecords: [successRecord],
        initialSuccess: {
          message: 'Created record rec-b14-ssr-1',
          record: successRecord,
        },
      }),
    );
    expect(successHtml).toContain('r26-batch14-success-banner');
    expect(successHtml).toContain('Created record rec-b14-ssr-1');
    expect(successHtml).toContain('r26-batch14-record-rec-b14-ssr-1');
    expect(successHtml).toContain('acme-industrial.example');
    expect(successHtml).toContain('/api/v2/r26/f70/account-enrichment-worker');
  });

  it('maps all 5 Batch 14 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH14_ENDPOINTS['R26-F66']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/partner-channel-prm-deal-registration-portal',
      alias: '/api/v2/r26/f66/partner-prm-deal-reg',
    });
    expect(R26_BATCH14_ENDPOINTS['R26-F67']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/customer-success-renewal-playbooks-health-timeline',
      alias: '/api/v2/r26/f67/cs-renewal-playbooks',
    });
    expect(R26_BATCH14_ENDPOINTS['R26-F68']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/real-time-fuzzy-deduplication-golden-record-merge',
      alias: '/api/v2/r26/f68/fuzzy-dedupe-merge',
    });
    expect(R26_BATCH14_ENDPOINTS['R26-F69']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/bidirectional-warehouse-reverse-etl-snowflake-bq-ch',
      alias: '/api/v2/r26/f69/warehouse-reverse-etl',
    });
    expect(R26_BATCH14_ENDPOINTS['R26-F70']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/autonomous-web-filing-account-enrichment-worker',
      alias: '/api/v2/r26/f70/account-enrichment-worker',
    });
  });

  it('executes authenticated list, create (with Idempotency-Key), optimistic PATCH, DELETE, degraded toggle, and SSE fetch with Bearer auth and zero spoofable headers', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const mockFetch = jest.fn(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        calls.push({ url, init });
        assertNoSpoofableHeaders(init.headers);
        expect(init.credentials).toBe('include');

        const headers = normalizeHeaders(init.headers);
        expect(headers['authorization']).toBe('Bearer signed-batch14-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 5001\nevent: state\ndata: {"feature":"R26-F66","ok":true}\n\nid: 5002\nevent: audit\ndata: {"registrationStatus":"APPROVED"}\n\n',
            {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' },
            },
          );
        }
        if (url.endsWith('/degraded-mode')) {
          expect(headers['idempotency-key']).toBeTruthy();
          return new Response(
            JSON.stringify({
              tenantId: 'ws-14',
              degraded: true,
              degradedMode: true,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (init.method === 'DELETE') {
          return new Response(
            JSON.stringify({
              deleted: true,
              id: 'rec-b14-1',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (init.method === 'PATCH') {
          const parsedBody = JSON.parse(String(init.body)) as Record<
            string,
            unknown
          >;
          expect(parsedBody.expectedVersion).toBe(1);
          return new Response(
            JSON.stringify({
              record: {
                id: 'rec-b14-1',
                status: 'ACTIVE',
                payload: {
                  partnerId: 'prt-emea-6601',
                  registrationStatus: 'APPROVED',
                },
                auditChecksum: 'a'.repeat(64),
                version: 2,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (init.method === 'POST') {
          expect(headers['idempotency-key']).toBe('idem-b14-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b14-1',
                status: 'ACTIVE',
                payload: {
                  partnerId: 'prt-emea-6601',
                  registrationStatus: 'PENDING_REVIEW',
                },
                auditChecksum: 'b'.repeat(64),
                version: 1,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ records: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    ) as unknown as typeof fetch;

    global.fetch = mockFetch;
    const opts = { authToken: 'signed-batch14-token' };

    const listed = await listR26Batch14Records('R26-F66', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH14_ENDPOINTS['R26-F66'].primary);

    const created = await createR26Batch14Record(
      'R26-F66',
      {
        partnerId: 'prt-emea-6601',
        registrationStatus: 'PENDING_REVIEW',
      },
      'idem-b14-001',
      opts,
    );
    expect(created.id).toBe('rec-b14-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch14Record(
      'R26-F66',
      'rec-b14-1',
      { partnerId: 'prt-emea-6601', registrationStatus: 'APPROVED' },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch14DegradedMode('R26-F66', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch14SseSnapshot(
      'R26-F66',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '5001',
      event: 'state',
      data: '{"feature":"R26-F66","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '5002',
      event: 'audit',
      data: '{"registrationStatus":"APPROVED"}',
    });

    const deleted = await deleteR26Batch14Record('R26-F66', 'rec-b14-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch14Records('R26-F70', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH14_ENDPOINTS['R26-F70'].alias);
  });

  it('rejects POST requests missing Idempotency-Key before calling fetch', async () => {
    const spyFetch = jest.fn() as unknown as typeof fetch;
    global.fetch = spyFetch;

    await expect(
      createR26Batch14Record('R26-F66', { partnerId: 'prt-1' }, '   ', {
        authToken: 'signed-batch14-token',
      }),
    ).rejects.toBeInstanceOf(R26Batch14ApiError);
    expect(spyFetch).not.toHaveBeenCalled();
  });

  it('surfaces HTTP 409 Conflict optimistic locking errors cleanly', async () => {
    const conflictFetch = jest.fn(async () => {
      return new Response(
        JSON.stringify({
          code: 'VERSION_CONFLICT',
          message: 'Expected version 1, actual version 3',
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    global.fetch = conflictFetch;

    try {
      await updateR26Batch14Record('R26-F68', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch14-token',
      });
      throw new Error('Expected updateR26Batch14Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch14ApiError);
      const apiErr = err as R26Batch14ApiError;
      expect(apiErr.status).toBe(409);
      expect(apiErr.code).toBe('VERSION_CONFLICT');
      expect(apiErr.message).toContain('Expected version 1');
    }
  });

  it('surfaces HTTP 429 Rate Limit errors cleanly', async () => {
    const rateLimitFetch = jest.fn(async () => {
      return new Response(
        JSON.stringify({
          code: 'RATE_LIMITED',
          message: 'Too many requests for tenant quota window',
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    global.fetch = rateLimitFetch;

    try {
      await createR26Batch14Record(
        'R26-F69',
        { connectorType: 'SNOWFLAKE' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch14-token' },
      );
      throw new Error('Expected createR26Batch14Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch14ApiError);
      const apiErr = err as R26Batch14ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
