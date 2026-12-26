/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch9ApiError,
  R26_BATCH9_ENDPOINTS,
  createR26Batch9Record,
  deleteR26Batch9Record,
  fetchR26Batch9SseSnapshot,
  listR26Batch9Records,
  toggleR26Batch9DegradedMode,
  updateR26Batch9Record,
} from '@/r26-prod/api/r26Batch9Client';
import R26Batch9ConsolePageDefault, {
  R26Batch9ConsolePage,
} from '@/r26-prod/components/R26Batch9ConsolePage';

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

describe('R26Batch9ConsolePage & r26Batch9Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('exports R26Batch9ConsolePage as both named and default export', () => {
    expect(R26Batch9ConsolePageDefault).toBe(R26Batch9ConsolePage);
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 9 feature tabs and empty state', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch9ConsolePage),
    );
    expect(html).toContain('R26 Batch 9 Production CRUD Console');
    expect(html).toContain('R26-F41');
    expect(html).toContain('R26-F42');
    expect(html).toContain('R26-F43');
    expect(html).toContain('R26-F44');
    expect(html).toContain('R26-F45');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch9-empty-state');
  });

  it('SSR renders loading, error, degraded, and success UI states cleanly', () => {
    const loadingHtml = renderToStaticMarkup(
      React.createElement(R26Batch9ConsolePage, {
        initialFeature: 'R26-F41',
        initialLoading: true,
      }),
    );
    expect(loadingHtml).toContain('r26-batch9-loading-status');
    expect(loadingHtml).toContain('Loading R26-F41 records...');
    expect(loadingHtml).not.toContain('r26-batch9-empty-state');

    const errorHtml = renderToStaticMarkup(
      React.createElement(R26Batch9ConsolePage, {
        initialFeature: 'R26-F42',
        initialError: {
          status: 503,
          message: 'Formula DAG engine unreachable',
        },
      }),
    );
    expect(errorHtml).toContain('r26-batch9-error-banner');
    expect(errorHtml).toContain('HTTP 503:');
    expect(errorHtml).toContain('Formula DAG engine unreachable');

    const degradedHtml = renderToStaticMarkup(
      React.createElement(R26Batch9ConsolePage, {
        initialFeature: 'R26-F43',
        initialDegradedMode: true,
      }),
    );
    expect(degradedHtml).toContain('r26-batch9-degraded-banner');
    expect(degradedHtml).toContain('Degraded Mode Active for R26-F43');
    expect(degradedHtml).toContain('Disable Degraded Mode');

    const successRecord = {
      id: 'rec-b9-ssr-1',
      featureKey: 'R26-F45' as const,
      status: 'ACTIVE',
      version: 3,
      auditChecksum: 'c'.repeat(64),
      payload: { fiscalPeriod: 'FY2027-Q1', hierarchyRoot: 'global-revenue' },
    };
    const successHtml = renderToStaticMarkup(
      React.createElement(R26Batch9ConsolePage, {
        initialFeature: 'R26-F45',
        initialRecords: [successRecord],
        initialSuccess: {
          message: 'Created record rec-b9-ssr-1',
          record: successRecord,
        },
      }),
    );
    expect(successHtml).toContain('r26-batch9-success-banner');
    expect(successHtml).toContain('Created record rec-b9-ssr-1');
    expect(successHtml).toContain('r26-batch9-record-rec-b9-ssr-1');
    expect(successHtml).toContain('global-revenue');
  });

  it('maps all 5 Batch 9 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH9_ENDPOINTS['R26-F41']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/polymorphic-custom-objects-computed-rollup-fields',
      alias: '/api/v2/r26/f41/polymorphic-objects-rollups',
    });
    expect(R26_BATCH9_ENDPOINTS['R26-F42']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/visual-formula-fields-dependency-dag-engine',
      alias: '/api/v2/r26/f42/visual-formula-dag',
    });
    expect(R26_BATCH9_ENDPOINTS['R26-F43']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/bi-temporal-record-history-point-in-time-pipeline-replay',
      alias: '/api/v2/r26/f43/bitemporal-pipeline-replay',
    });
    expect(R26_BATCH9_ENDPOINTS['R26-F44']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/zero-downtime-sandbox-environments-schema-promotion',
      alias: '/api/v2/r26/f44/sandbox-schema-promotion',
    });
    expect(R26_BATCH9_ENDPOINTS['R26-F45']).toEqual({
      primary: '/api/v2/rj_twenty_salesforce/hierarchical-rollup-forecasting',
      alias: '/api/v2/r26/f45/hierarchical-forecasting',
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
        expect(headers['authorization']).toBe('Bearer signed-batch9-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 901\nevent: state\ndata: {"feature":"R26-F41","ok":true}\n\nid: 902\nevent: audit\ndata: {"recomputeMode":"INCREMENTAL_SYNC"}\n\n',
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
              tenantId: 'ws-9',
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
              id: 'rec-b9-1',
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
                id: 'rec-b9-1',
                status: 'ACTIVE',
                payload: {
                  aggregation: 'AVG',
                  recomputeMode: 'INCREMENTAL_SYNC',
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
          expect(headers['idempotency-key']).toBe('idem-b9-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b9-1',
                status: 'ACTIVE',
                payload: {
                  objectApiName: 'contractMilestone',
                  aggregation: 'SUM',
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
    const opts = { authToken: 'signed-batch9-token' };

    const listed = await listR26Batch9Records('R26-F41', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH9_ENDPOINTS['R26-F41'].primary);

    const created = await createR26Batch9Record(
      'R26-F41',
      {
        objectApiName: 'contractMilestone',
        aggregation: 'SUM',
      },
      'idem-b9-001',
      opts,
    );
    expect(created.id).toBe('rec-b9-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch9Record(
      'R26-F41',
      'rec-b9-1',
      { aggregation: 'AVG', recomputeMode: 'INCREMENTAL_SYNC' },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch9DegradedMode('R26-F41', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch9SseSnapshot(
      'R26-F41',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '901',
      event: 'state',
      data: '{"feature":"R26-F41","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '902',
      event: 'audit',
      data: '{"recomputeMode":"INCREMENTAL_SYNC"}',
    });

    const deleted = await deleteR26Batch9Record('R26-F41', 'rec-b9-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch9Records('R26-F45', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH9_ENDPOINTS['R26-F45'].alias);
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
      await updateR26Batch9Record('R26-F42', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch9-token',
      });
      throw new Error('Expected updateR26Batch9Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch9ApiError);
      const apiErr = err as R26Batch9ApiError;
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
      await createR26Batch9Record(
        'R26-F45',
        { fiscalPeriod: 'FY2027-Q1' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch9-token' },
      );
      throw new Error('Expected createR26Batch9Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch9ApiError);
      const apiErr = err as R26Batch9ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
