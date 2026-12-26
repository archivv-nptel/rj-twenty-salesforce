/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch11ApiError,
  R26_BATCH11_ENDPOINTS,
  createR26Batch11Record,
  deleteR26Batch11Record,
  fetchR26Batch11SseSnapshot,
  listR26Batch11Records,
  toggleR26Batch11DegradedMode,
  updateR26Batch11Record,
} from '@/r26-prod/api/r26Batch11Client';
import R26Batch11ConsolePageDefault, {
  R26Batch11ConsolePage,
} from '@/r26-prod/components/R26Batch11ConsolePage';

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

describe('R26Batch11ConsolePage & r26Batch11Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('exports R26Batch11ConsolePage as both named and default export', () => {
    expect(R26Batch11ConsolePageDefault).toBe(R26Batch11ConsolePage);
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 11 feature tabs and empty state', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch11ConsolePage),
    );
    expect(html).toContain('R26 Batch 11 Production CRUD Console');
    expect(html).toContain('R26-F51');
    expect(html).toContain('R26-F52');
    expect(html).toContain('R26-F53');
    expect(html).toContain('R26-F54');
    expect(html).toContain('R26-F55');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch11-empty-state');
  });

  it('SSR renders loading, error, degraded, and success UI states cleanly', () => {
    const loadingHtml = renderToStaticMarkup(
      React.createElement(R26Batch11ConsolePage, {
        initialFeature: 'R26-F51',
        initialLoading: true,
      }),
    );
    expect(loadingHtml).toContain('r26-batch11-loading-status');
    expect(loadingHtml).toContain('Loading R26-F51 records...');
    expect(loadingHtml).not.toContain('r26-batch11-empty-state');

    const errorHtml = renderToStaticMarkup(
      React.createElement(R26Batch11ConsolePage, {
        initialFeature: 'R26-F52',
        initialError: {
          status: 503,
          message: 'Deal room service unreachable',
        },
      }),
    );
    expect(errorHtml).toContain('r26-batch11-error-banner');
    expect(errorHtml).toContain('HTTP 503:');
    expect(errorHtml).toContain('Deal room service unreachable');

    const degradedHtml = renderToStaticMarkup(
      React.createElement(R26Batch11ConsolePage, {
        initialFeature: 'R26-F53',
        initialDegradedMode: true,
      }),
    );
    expect(degradedHtml).toContain('r26-batch11-degraded-banner');
    expect(degradedHtml).toContain('Degraded Mode Active for R26-F53');
    expect(degradedHtml).toContain('Disable Degraded Mode');

    const successRecord = {
      id: 'rec-b11-ssr-1',
      featureKey: 'R26-F55' as const,
      status: 'ACTIVE',
      version: 3,
      auditChecksum: 'e'.repeat(64),
      payload: { opportunityId: 'opp-ent-5501', currency: 'USD' },
    };
    const successHtml = renderToStaticMarkup(
      React.createElement(R26Batch11ConsolePage, {
        initialFeature: 'R26-F55',
        initialRecords: [successRecord],
        initialSuccess: {
          message: 'Created record rec-b11-ssr-1',
          record: successRecord,
        },
      }),
    );
    expect(successHtml).toContain('r26-batch11-success-banner');
    expect(successHtml).toContain('Created record rec-b11-ssr-1');
    expect(successHtml).toContain('r26-batch11-record-rec-b11-ssr-1');
    expect(successHtml).toContain('opp-ent-5501');
  });

  it('maps all 5 Batch 11 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH11_ENDPOINTS['R26-F51']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/buyer-committee-org-chart-champion-risk-detector',
      alias: '/api/v2/r26/f51/buyer-committee-org-chart',
    });
    expect(R26_BATCH11_ENDPOINTS['R26-F52']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/mutual-action-plan-shared-digital-deal-room',
      alias: '/api/v2/r26/f52/mutual-action-plan',
    });
    expect(R26_BATCH11_ENDPOINTS['R26-F53']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/competitive-win-loss-objection-intelligence-miner',
      alias: '/api/v2/r26/f53/competitive-win-loss',
    });
    expect(R26_BATCH11_ENDPOINTS['R26-F54']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/relationship-strength-email-calendar-decay-scorer',
      alias: '/api/v2/r26/f54/relationship-decay-scorer',
    });
    expect(R26_BATCH11_ENDPOINTS['R26-F55']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/native-cpq-quote-builder-product-catalog-pricer',
      alias: '/api/v2/r26/f55/cpq-quote-pricer',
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
        expect(headers['authorization']).toBe('Bearer signed-batch11-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 2001\nevent: state\ndata: {"feature":"R26-F51","ok":true}\n\nid: 2002\nevent: audit\ndata: {"detectChampionDeparture":true}\n\n',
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
              tenantId: 'ws-11',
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
              id: 'rec-b11-1',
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
                id: 'rec-b11-1',
                status: 'ACTIVE',
                payload: {
                  opportunityId: 'opp-ent-5101',
                  detectChampionDeparture: true,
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
          expect(headers['idempotency-key']).toBe('idem-b11-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b11-1',
                status: 'ACTIVE',
                payload: {
                  opportunityId: 'opp-ent-5101',
                  singleThreadRiskThreshold: 2,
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
    const opts = { authToken: 'signed-batch11-token' };

    const listed = await listR26Batch11Records('R26-F51', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH11_ENDPOINTS['R26-F51'].primary);

    const created = await createR26Batch11Record(
      'R26-F51',
      {
        opportunityId: 'opp-ent-5101',
        singleThreadRiskThreshold: 2,
      },
      'idem-b11-001',
      opts,
    );
    expect(created.id).toBe('rec-b11-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch11Record(
      'R26-F51',
      'rec-b11-1',
      { opportunityId: 'opp-ent-5101', detectChampionDeparture: true },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch11DegradedMode('R26-F51', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch11SseSnapshot(
      'R26-F51',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '2001',
      event: 'state',
      data: '{"feature":"R26-F51","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '2002',
      event: 'audit',
      data: '{"detectChampionDeparture":true}',
    });

    const deleted = await deleteR26Batch11Record('R26-F51', 'rec-b11-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch11Records('R26-F55', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH11_ENDPOINTS['R26-F55'].alias);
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
      await updateR26Batch11Record('R26-F52', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch11-token',
      });
      throw new Error('Expected updateR26Batch11Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch11ApiError);
      const apiErr = err as R26Batch11ApiError;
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
      await createR26Batch11Record(
        'R26-F55',
        { opportunityId: 'opp-ent-5501' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch11-token' },
      );
      throw new Error('Expected createR26Batch11Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch11ApiError);
      const apiErr = err as R26Batch11ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
