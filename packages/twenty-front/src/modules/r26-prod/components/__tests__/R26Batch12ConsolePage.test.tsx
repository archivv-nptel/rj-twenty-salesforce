/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch12ApiError,
  R26_BATCH12_ENDPOINTS,
  createR26Batch12Record,
  deleteR26Batch12Record,
  fetchR26Batch12SseSnapshot,
  listR26Batch12Records,
  toggleR26Batch12DegradedMode,
  updateR26Batch12Record,
} from '@/r26-prod/api/r26Batch12Client';
import R26Batch12ConsolePageDefault, {
  R26Batch12ConsolePage,
} from '@/r26-prod/components/R26Batch12ConsolePage';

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

describe('R26Batch12ConsolePage & r26Batch12Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('exports R26Batch12ConsolePage as both named and default export', () => {
    expect(R26Batch12ConsolePageDefault).toBe(R26Batch12ConsolePage);
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 12 feature tabs and empty state', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch12ConsolePage),
    );
    expect(html).toContain('R26 Batch 12 Production CRUD Console');
    expect(html).toContain('R26-F56');
    expect(html).toContain('R26-F57');
    expect(html).toContain('R26-F58');
    expect(html).toContain('R26-F59');
    expect(html).toContain('R26-F60');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch12-empty-state');
  });

  it('SSR renders loading, error, degraded, and success UI states cleanly', () => {
    const loadingHtml = renderToStaticMarkup(
      React.createElement(R26Batch12ConsolePage, {
        initialFeature: 'R26-F56',
        initialLoading: true,
      }),
    );
    expect(loadingHtml).toContain('r26-batch12-loading-status');
    expect(loadingHtml).toContain('Loading R26-F56 records...');
    expect(loadingHtml).not.toContain('r26-batch12-empty-state');

    const errorHtml = renderToStaticMarkup(
      React.createElement(R26Batch12ConsolePage, {
        initialFeature: 'R26-F57',
        initialError: {
          status: 503,
          message: 'Quote e-sign invoice pipeline unreachable',
        },
      }),
    );
    expect(errorHtml).toContain('r26-batch12-error-banner');
    expect(errorHtml).toContain('HTTP 503:');
    expect(errorHtml).toContain('Quote e-sign invoice pipeline unreachable');

    const degradedHtml = renderToStaticMarkup(
      React.createElement(R26Batch12ConsolePage, {
        initialFeature: 'R26-F58',
        initialDegradedMode: true,
      }),
    );
    expect(degradedHtml).toContain('r26-batch12-degraded-banner');
    expect(degradedHtml).toContain('Degraded Mode Active for R26-F58');
    expect(degradedHtml).toContain('Disable Degraded Mode');

    const successRecord = {
      id: 'rec-b12-ssr-1',
      featureKey: 'R26-F60' as const,
      status: 'ACTIVE',
      version: 3,
      auditChecksum: 'f'.repeat(64),
      payload: { leadId: 'lead-r18-6001', territoryCode: 'NA-ENT-WEST' },
    };
    const successHtml = renderToStaticMarkup(
      React.createElement(R26Batch12ConsolePage, {
        initialFeature: 'R26-F60',
        initialRecords: [successRecord],
        initialSuccess: {
          message: 'Created record rec-b12-ssr-1',
          record: successRecord,
        },
      }),
    );
    expect(successHtml).toContain('r26-batch12-success-banner');
    expect(successHtml).toContain('Created record rec-b12-ssr-1');
    expect(successHtml).toContain('r26-batch12-record-rec-b12-ssr-1');
    expect(successHtml).toContain('lead-r18-6001');
  });

  it('maps all 5 Batch 12 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH12_ENDPOINTS['R26-F56']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/multi-stage-discount-deal-desk-approval-gate',
      alias: '/api/v2/r26/f56/deal-desk-approval',
    });
    expect(R26_BATCH12_ENDPOINTS['R26-F57']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/one-click-quote-r33-esign-r20-invoice-pipeline',
      alias: '/api/v2/r26/f57/quote-esign-invoice',
    });
    expect(R26_BATCH12_ENDPOINTS['R26-F58']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/usage-based-consumption-tier-deal-estimator',
      alias: '/api/v2/r26/f58/usage-tier-estimator',
    });
    expect(R26_BATCH12_ENDPOINTS['R26-F59']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/native-multi-step-sales-sequences-via-r25-email-edge',
      alias: '/api/v2/r26/f59/native-sales-sequences',
    });
    expect(R26_BATCH12_ENDPOINTS['R26-F60']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r18-instant-lead-to-rep-speed-to-lead-router',
      alias: '/api/v2/r26/f60/speed-to-lead-router',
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
        expect(headers['authorization']).toBe('Bearer signed-batch12-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 3001\nevent: state\ndata: {"feature":"R26-F56","ok":true}\n\nid: 3002\nevent: audit\ndata: {"requestedDiscountPercent":28}\n\n',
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
              tenantId: 'ws-12',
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
              id: 'rec-b12-1',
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
                id: 'rec-b12-1',
                status: 'ACTIVE',
                payload: {
                  quoteId: 'qt-ent-5601',
                  requestedDiscountPercent: 25,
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
          expect(headers['idempotency-key']).toBe('idem-b12-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b12-1',
                status: 'ACTIVE',
                payload: {
                  quoteId: 'qt-ent-5601',
                  requestedDiscountPercent: 28,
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
    const opts = { authToken: 'signed-batch12-token' };

    const listed = await listR26Batch12Records('R26-F56', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH12_ENDPOINTS['R26-F56'].primary);

    const created = await createR26Batch12Record(
      'R26-F56',
      {
        quoteId: 'qt-ent-5601',
        requestedDiscountPercent: 28,
      },
      'idem-b12-001',
      opts,
    );
    expect(created.id).toBe('rec-b12-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch12Record(
      'R26-F56',
      'rec-b12-1',
      { quoteId: 'qt-ent-5601', requestedDiscountPercent: 25 },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch12DegradedMode('R26-F56', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch12SseSnapshot(
      'R26-F56',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '3001',
      event: 'state',
      data: '{"feature":"R26-F56","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '3002',
      event: 'audit',
      data: '{"requestedDiscountPercent":28}',
    });

    const deleted = await deleteR26Batch12Record('R26-F56', 'rec-b12-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch12Records('R26-F60', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH12_ENDPOINTS['R26-F60'].alias);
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
      await updateR26Batch12Record('R26-F57', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch12-token',
      });
      throw new Error('Expected updateR26Batch12Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch12ApiError);
      const apiErr = err as R26Batch12ApiError;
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
      await createR26Batch12Record(
        'R26-F59',
        { sequenceName: 'Enterprise Expansion Outbound v2' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch12-token' },
      );
      throw new Error('Expected createR26Batch12Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch12ApiError);
      const apiErr = err as R26Batch12ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
