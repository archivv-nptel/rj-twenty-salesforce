/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch8ApiError,
  R26_BATCH8_ENDPOINTS,
  createR26Batch8Record,
  deleteR26Batch8Record,
  fetchR26Batch8SseSnapshot,
  listR26Batch8Records,
  toggleR26Batch8DegradedMode,
  updateR26Batch8Record,
} from '@/r26-prod/api/r26Batch8Client';
import R26Batch8ConsolePageDefault, {
  R26Batch8ConsolePage,
} from '@/r26-prod/components/R26Batch8ConsolePage';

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

describe('R26Batch8ConsolePage & r26Batch8Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('exports R26Batch8ConsolePage as both named and default export', () => {
    expect(R26Batch8ConsolePageDefault).toBe(R26Batch8ConsolePage);
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 8 feature tabs and empty state', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch8ConsolePage),
    );
    expect(html).toContain('R26 Batch 8 Production CRUD Console');
    expect(html).toContain('R26-F36');
    expect(html).toContain('R26-F37');
    expect(html).toContain('R26-F38');
    expect(html).toContain('R26-F39');
    expect(html).toContain('R26-F40');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch8-empty-state');
  });

  it('SSR renders loading, error, degraded, and success UI states cleanly', () => {
    const loadingHtml = renderToStaticMarkup(
      React.createElement(R26Batch8ConsolePage, {
        initialFeature: 'R26-F36',
        initialLoading: true,
      }),
    );
    expect(loadingHtml).toContain('r26-batch8-loading-status');
    expect(loadingHtml).toContain('Loading R26-F36 records...');
    expect(loadingHtml).not.toContain('r26-batch8-empty-state');

    const errorHtml = renderToStaticMarkup(
      React.createElement(R26Batch8ConsolePage, {
        initialFeature: 'R26-F37',
        initialError: {
          status: 503,
          message: 'Federation registry unreachable',
        },
      }),
    );
    expect(errorHtml).toContain('r26-batch8-error-banner');
    expect(errorHtml).toContain('HTTP 503:');
    expect(errorHtml).toContain('Federation registry unreachable');

    const degradedHtml = renderToStaticMarkup(
      React.createElement(R26Batch8ConsolePage, {
        initialFeature: 'R26-F38',
        initialDegradedMode: true,
      }),
    );
    expect(degradedHtml).toContain('r26-batch8-degraded-banner');
    expect(degradedHtml).toContain('Degraded Mode Active for R26-F38');
    expect(degradedHtml).toContain('Disable Degraded Mode');

    const successRecord = {
      id: 'rec-b8-ssr-1',
      featureKey: 'R26-F40' as const,
      status: 'ACTIVE',
      version: 3,
      auditChecksum: 'c'.repeat(64),
      payload: { releaseTrain: 'R26-GA', readinessGate: 'READY_FOR_PROMOTION' },
    };
    const successHtml = renderToStaticMarkup(
      React.createElement(R26Batch8ConsolePage, {
        initialFeature: 'R26-F40',
        initialRecords: [successRecord],
        initialSuccess: {
          message: 'Created record rec-b8-ssr-1',
          record: successRecord,
        },
      }),
    );
    expect(successHtml).toContain('r26-batch8-success-banner');
    expect(successHtml).toContain('Created record rec-b8-ssr-1');
    expect(successHtml).toContain('r26-batch8-record-rec-b8-ssr-1');
    expect(successHtml).toContain('READY_FOR_PROMOTION');
  });

  it('maps all 5 Batch 8 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH8_ENDPOINTS['R26-F36']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/active-active-multi-region-geo-replication',
      alias: '/api/v2/r26/f36/multi-region-geo-replication',
    });
    expect(R26_BATCH8_ENDPOINTS['R26-F37']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/cross-org-federated-sharing-data-marketplace',
      alias: '/api/v2/r26/f37/cross-org-federation',
    });
    expect(R26_BATCH8_ENDPOINTS['R26-F38']).toEqual({
      primary: '/api/v2/rj_twenty_salesforce/standalone-web-application',
      alias: '/api/v2/r26/f38/standalone-web-app',
    });
    expect(R26_BATCH8_ENDPOINTS['R26-F39']).toEqual({
      primary: '/api/v2/rj_twenty_salesforce/standalone-desktop-application',
      alias: '/api/v2/r26/f39/standalone-desktop-app',
    });
    expect(R26_BATCH8_ENDPOINTS['R26-F40']).toEqual({
      primary: '/api/v2/rj_twenty_salesforce/final-platform-integration',
      alias: '/api/v2/r26/f40/final-platform-integration',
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
        expect(headers['authorization']).toBe('Bearer signed-batch8-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 801\nevent: state\ndata: {"feature":"R26-F36","ok":true}\n\nid: 802\nevent: audit\ndata: {"replicationMode":"ACTIVE_ACTIVE_CRDT"}\n\n',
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
              tenantId: 'ws-8',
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
              id: 'rec-b8-1',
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
                id: 'rec-b8-1',
                status: 'ACTIVE',
                payload: {
                  targetRpoSeconds: 2,
                  replicationMode: 'ACTIVE_ACTIVE_CRDT',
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
          expect(headers['idempotency-key']).toBe('idem-b8-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b8-1',
                status: 'ACTIVE',
                payload: {
                  regions: ['us-east-1', 'eu-central-1'],
                  replicationMode: 'ACTIVE_ACTIVE_CRDT',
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
    const opts = { authToken: 'signed-batch8-token' };

    const listed = await listR26Batch8Records('R26-F36', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH8_ENDPOINTS['R26-F36'].primary);

    const created = await createR26Batch8Record(
      'R26-F36',
      {
        regions: ['us-east-1', 'eu-central-1'],
        replicationMode: 'ACTIVE_ACTIVE_CRDT',
      },
      'idem-b8-001',
      opts,
    );
    expect(created.id).toBe('rec-b8-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch8Record(
      'R26-F36',
      'rec-b8-1',
      { targetRpoSeconds: 2, replicationMode: 'ACTIVE_ACTIVE_CRDT' },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch8DegradedMode('R26-F36', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch8SseSnapshot(
      'R26-F36',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '801',
      event: 'state',
      data: '{"feature":"R26-F36","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '802',
      event: 'audit',
      data: '{"replicationMode":"ACTIVE_ACTIVE_CRDT"}',
    });

    const deleted = await deleteR26Batch8Record('R26-F36', 'rec-b8-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch8Records('R26-F40', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH8_ENDPOINTS['R26-F40'].alias);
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
      await updateR26Batch8Record('R26-F37', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch8-token',
      });
      throw new Error('Expected updateR26Batch8Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch8ApiError);
      const apiErr = err as R26Batch8ApiError;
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
      await createR26Batch8Record(
        'R26-F40',
        { releaseTrain: 'R26-GA' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch8-token' },
      );
      throw new Error('Expected createR26Batch8Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch8ApiError);
      const apiErr = err as R26Batch8ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
