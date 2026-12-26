/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch2ApiError,
  R26_BATCH2_ENDPOINTS,
  createR26Batch2Record,
  deleteR26Batch2Record,
  fetchR26Batch2SseSnapshot,
  listR26Batch2Records,
  toggleR26Batch2DegradedMode,
  updateR26Batch2Record,
} from '@/r26-prod/api/r26Batch2Client';
import { R26Batch2ConsolePage } from '@/r26-prod/components/R26Batch2ConsolePage';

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

describe('R26Batch2ConsolePage & r26Batch2Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 2 feature tabs and controls', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch2ConsolePage),
    );
    expect(html).toContain('R26 Batch 2 Production CRUD Console');
    expect(html).toContain('R26-F06');
    expect(html).toContain('R26-F07');
    expect(html).toContain('R26-F08');
    expect(html).toContain('R26-F09');
    expect(html).toContain('R26-F10');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch2-empty-state');
  });

  it('maps all 5 Batch 2 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH2_ENDPOINTS['R26-F06']).toEqual({
      primary: '/api/v2/rj_twenty_salesforce/r24-sub-second-hybrid-crm-search',
      alias: '/api/v2/r26/f06/hybrid-search',
    });
    expect(R26_BATCH2_ENDPOINTS['R26-F07']).toEqual({
      primary: '/api/v2/rj_twenty_salesforce/r27-embedded-webrtc-sales-dialer',
      alias: '/api/v2/r26/f07/webrtc-dialer',
    });
    expect(R26_BATCH2_ENDPOINTS['R26-F08']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/salesforce-hubspot-zero-loss-migrator',
      alias: '/api/v2/r26/f08/crm-migrator',
    });
    expect(R26_BATCH2_ENDPOINTS['R26-F09']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r22-authzed-rebac-tenant-isolation',
      alias: '/api/v2/r26/f09/rebac-isolation',
    });
    expect(R26_BATCH2_ENDPOINTS['R26-F10']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r38-unified-ai-router-dlp-guardrails',
      alias: '/api/v2/r26/f10/ai-router-dlp',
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
        expect(headers['authorization']).toBe('Bearer signed-batch2-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 101\nevent: state\ndata: {"feature":"R26-F06","ok":true}\n\nid: 102\nevent: metrics\ndata: {"latencyMs":42}\n\n',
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
              tenantId: 'ws-2',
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
              id: 'rec-b2-1',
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
                id: 'rec-b2-1',
                status: 'ACTIVE',
                payload: { topK: 25 },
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
          expect(headers['idempotency-key']).toBe('idem-b2-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b2-1',
                status: 'ACTIVE',
                payload: { query: 'enterprise renewal q4', topK: 20 },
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
    const opts = { authToken: 'signed-batch2-token' };

    const listed = await listR26Batch2Records('R26-F06', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH2_ENDPOINTS['R26-F06'].primary);

    const created = await createR26Batch2Record(
      'R26-F06',
      { query: 'enterprise renewal q4', topK: 20 },
      'idem-b2-001',
      opts,
    );
    expect(created.id).toBe('rec-b2-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch2Record(
      'R26-F06',
      'rec-b2-1',
      { topK: 25 },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch2DegradedMode('R26-F06', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch2SseSnapshot(
      'R26-F06',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '101',
      event: 'state',
      data: '{"feature":"R26-F06","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '102',
      event: 'metrics',
      data: '{"latencyMs":42}',
    });

    const deleted = await deleteR26Batch2Record('R26-F06', 'rec-b2-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch2Records('R26-F10', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH2_ENDPOINTS['R26-F10'].alias);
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
      await updateR26Batch2Record('R26-F08', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch2-token',
      });
      throw new Error('Expected updateR26Batch2Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch2ApiError);
      const apiErr = err as R26Batch2ApiError;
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
      await createR26Batch2Record(
        'R26-F10',
        { routeName: 'sales-copilot-prod' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch2-token' },
      );
      throw new Error('Expected createR26Batch2Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch2ApiError);
      const apiErr = err as R26Batch2ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
