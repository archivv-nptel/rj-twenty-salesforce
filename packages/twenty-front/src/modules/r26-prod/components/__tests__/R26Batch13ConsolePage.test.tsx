/** @jest-environment node */
import React from 'react';
import { importIntentEntry } from '@/r26-prod/api/r26Client';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch13ApiError,
  R26_BATCH13_ENDPOINTS,
  createR26Batch13Record,
  deleteR26Batch13Record,
  fetchR26Batch13SseSnapshot,
  listR26Batch13Records,
  toggleR26Batch13DegradedMode,
  updateR26Batch13Record,
} from '@/r26-prod/api/r26Batch13Client';
import R26Batch13ConsolePageDefault, {
  R26Batch13ConsolePage,
} from '@/r26-prod/components/R26Batch13ConsolePage';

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

describe('R26Batch13ConsolePage & r26Batch13Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('exports R26Batch13ConsolePage as both named and default export', () => {
    expect(R26Batch13ConsolePageDefault).toBe(R26Batch13ConsolePage);
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 13 feature codes, titles, usage counters, and empty state', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch13ConsolePage, { initialUsageCount: 7 }),
    );
    expect(html).toContain('R26 Batch 13 Production CRUD Console');
    expect(html).toContain('R26-F61');
    expect(html).toContain(
      'Multi-Touch Attribution Ledger (R12 Social + R05 Web + R07)',
    );
    expect(html).toContain('R26-F62');
    expect(html).toContain('Signal-Based Buying-Intent Trigger Feed');
    expect(html).toContain('R26-F63');
    expect(html).toContain(
      'R16 Outbound Sequence &amp; Pricing-Offer A/B Testing',
    );
    expect(html).toContain('R26-F64');
    expect(html).toContain(
      'Parent-Child Global Account Hierarchy &amp; Whitespace Matrix',
    );
    expect(html).toContain('R26-F65');
    expect(html).toContain(
      'Live R21 Support-Health &amp; Churn-Risk Account Sidebar',
    );
    expect(html).toContain('/api/v2/r26/f61/multi-touch-attribution');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch13-usage-counters');
    expect(html).toContain('7');
    expect(html).toContain('r26-batch13-empty-state');
  });

  it('imports one stream entry through the workspace alias with CSRF protection', async () => {
    const entryId = '1798900000000-2';
    const record = await importIntentEntry(entryId, {
      baseUrl: 'https://crm.example',
      useAlias: true,
      fetchImpl: async (url, init) => {
        expect(String(url)).toBe(
          'https://crm.example/api/v2/r26/f62/buying-intent-feed/stream/import',
        );
        expect(init?.method).toBe('POST');
        expect(init?.credentials).toBe('include');
        expect(new Headers(init?.headers).get('x-r26-request')).toBe('1');
        expect(init?.body).toBe(JSON.stringify({ entryId }));
        return Response.json(
          {
            record: {
              id: 'intent-entry',
              auditChecksum: 'a'.repeat(64),
              version: 1,
              status: 'COMPLETED',
              payloadJson: { accountId: 'account' },
            },
          },
          { status: 201 },
        );
      },
    });
    expect(record.payload.accountId).toBe('account');
  });

  it('SSR renders loading, error, degraded, and success UI states cleanly', () => {
    const loadingHtml = renderToStaticMarkup(
      React.createElement(R26Batch13ConsolePage, {
        initialFeature: 'R26-F61',
        initialLoading: true,
      }),
    );
    expect(loadingHtml).toContain('r26-batch13-loading-status');
    expect(loadingHtml).toContain('Loading R26-F61 records...');
    expect(loadingHtml).not.toContain('r26-batch13-empty-state');

    const errorHtml = renderToStaticMarkup(
      React.createElement(R26Batch13ConsolePage, {
        initialFeature: 'R26-F62',
        initialError: {
          status: 503,
          message: 'Buying intent feed unreachable',
        },
      }),
    );
    expect(errorHtml).toContain('r26-batch13-error-banner');
    expect(errorHtml).toContain('HTTP 503:');
    expect(errorHtml).toContain('Buying intent feed unreachable');
    expect(errorHtml).toContain('intent-stream-id');
    expect(errorHtml).toContain('Import signed signals');
    expect(errorHtml).toContain('/api/v2/r26/f62/buying-intent-feed');

    const degradedHtml = renderToStaticMarkup(
      React.createElement(R26Batch13ConsolePage, {
        initialFeature: 'R26-F63',
        initialDegradedMode: true,
      }),
    );
    expect(degradedHtml).toContain('r26-batch13-degraded-banner');
    expect(degradedHtml).toContain('Degraded Mode Active for R26-F63');
    expect(degradedHtml).toContain('Disable Degraded Mode');
    expect(degradedHtml).toContain('/api/v2/r26/f63/outbound-ab-testing');

    const hierarchyHtml = renderToStaticMarkup(
      React.createElement(R26Batch13ConsolePage, {
        initialFeature: 'R26-F64',
        useAlias: true,
      }),
    );
    expect(hierarchyHtml).toContain(
      '/api/v2/r26/f64/account-hierarchy-whitespace',
    );

    const successRecord = {
      id: 'rec-b13-ssr-1',
      featureKey: 'R26-F65' as const,
      status: 'ACTIVE',
      version: 3,
      auditChecksum: 'f'.repeat(64),
      payload: { accountId: 'acc-ent-6501', churnRiskBand: 'ELEVATED' },
    };
    const successHtml = renderToStaticMarkup(
      React.createElement(R26Batch13ConsolePage, {
        initialFeature: 'R26-F65',
        initialRecords: [successRecord],
        initialSuccess: {
          message: 'Created record rec-b13-ssr-1',
          record: successRecord,
        },
      }),
    );
    expect(successHtml).toContain('r26-batch13-success-banner');
    expect(successHtml).toContain('Created record rec-b13-ssr-1');
    expect(successHtml).toContain('r26-batch13-record-rec-b13-ssr-1');
    expect(successHtml).toContain('acc-ent-6501');
    expect(successHtml).toContain('/api/v2/r26/f65/support-health-sidebar');
  });

  it('maps all 5 Batch 13 features to exact alias REST endpoints', () => {
    expect(R26_BATCH13_ENDPOINTS['R26-F61'].alias).toBe(
      '/api/v2/r26/f61/multi-touch-attribution',
    );
    expect(R26_BATCH13_ENDPOINTS['R26-F62'].alias).toBe(
      '/api/v2/r26/f62/buying-intent-feed',
    );
    expect(R26_BATCH13_ENDPOINTS['R26-F63'].alias).toBe(
      '/api/v2/r26/f63/outbound-ab-testing',
    );
    expect(R26_BATCH13_ENDPOINTS['R26-F64'].alias).toBe(
      '/api/v2/r26/f64/account-hierarchy-whitespace',
    );
    expect(R26_BATCH13_ENDPOINTS['R26-F65'].alias).toBe(
      '/api/v2/r26/f65/support-health-sidebar',
    );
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
        expect(headers['authorization']).toBe('Bearer signed-batch13-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 4001\nevent: state\ndata: {"feature":"R26-F61","ok":true}\n\nid: 4002\nevent: audit\ndata: {"attributionModel":"W_SHAPED"}\n\n',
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
              tenantId: 'ws-13',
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
              id: 'rec-b13-1',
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
                id: 'rec-b13-1',
                status: 'ACTIVE',
                payload: {
                  opportunityId: 'opp-ent-6101',
                  attributionModel: 'TIME_DECAY',
                },
                auditChecksum: 'c'.repeat(64),
                version: 2,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (init.method === 'POST') {
          expect(headers['idempotency-key']).toBe('idem-b13-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b13-1',
                status: 'ACTIVE',
                payload: {
                  opportunityId: 'opp-ent-6101',
                  attributionModel: 'W_SHAPED',
                },
                auditChecksum: 'd'.repeat(64),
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
    const opts = { authToken: 'signed-batch13-token' };

    const listed = await listR26Batch13Records('R26-F61', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH13_ENDPOINTS['R26-F61'].primary);

    const created = await createR26Batch13Record(
      'R26-F61',
      {
        opportunityId: 'opp-ent-6101',
        attributionModel: 'W_SHAPED',
      },
      'idem-b13-001',
      opts,
    );
    expect(created.id).toBe('rec-b13-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch13Record(
      'R26-F61',
      'rec-b13-1',
      { opportunityId: 'opp-ent-6101', attributionModel: 'TIME_DECAY' },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch13DegradedMode('R26-F61', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch13SseSnapshot(
      'R26-F61',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '4001',
      event: 'state',
      data: '{"feature":"R26-F61","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '4002',
      event: 'audit',
      data: '{"attributionModel":"W_SHAPED"}',
    });

    const deleted = await deleteR26Batch13Record('R26-F61', 'rec-b13-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch13Records('R26-F65', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH13_ENDPOINTS['R26-F65'].alias);
  });

  it('rejects POST requests missing Idempotency-Key before calling fetch', async () => {
    const spyFetch = jest.fn() as unknown as typeof fetch;
    global.fetch = spyFetch;

    await expect(
      createR26Batch13Record('R26-F61', { opportunityId: 'opp-1' }, '   ', {
        authToken: 'signed-batch13-token',
      }),
    ).rejects.toBeInstanceOf(R26Batch13ApiError);
    expect(spyFetch).not.toHaveBeenCalled();
  });

  it('surfaces HTTP 409 Conflict optimistic locking errors cleanly', async () => {
    const conflictFetch = jest.fn(async () => {
      return new Response(
        JSON.stringify({
          code: 'VERSION_CONFLICT',
          message: 'Expected version 1, actual version 4',
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    global.fetch = conflictFetch;

    try {
      await updateR26Batch13Record('R26-F62', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch13-token',
      });
      throw new Error('Expected updateR26Batch13Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch13ApiError);
      const apiErr = err as R26Batch13ApiError;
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
      await createR26Batch13Record(
        'R26-F63',
        { experimentName: 'Q4 Annual Prepay vs Ramp Offer' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch13-token' },
      );
      throw new Error('Expected createR26Batch13Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch13ApiError);
      const apiErr = err as R26Batch13ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
