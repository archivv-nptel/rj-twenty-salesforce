/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch5ApiError,
  R26_BATCH5_ENDPOINTS,
  createR26Batch5Record,
  deleteR26Batch5Record,
  fetchR26Batch5SseSnapshot,
  listR26Batch5Records,
  toggleR26Batch5DegradedMode,
  updateR26Batch5Record,
} from '@/r26-prod/api/r26Batch5Client';
import { R26Batch5ConsolePage } from '@/r26-prod/components/R26Batch5ConsolePage';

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

describe('R26Batch5ConsolePage & r26Batch5Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 5 feature tabs and controls', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch5ConsolePage),
    );
    expect(html).toContain('R26 Batch 5 Production CRUD Console');
    expect(html).toContain('R26-F21');
    expect(html).toContain('R26-F22');
    expect(html).toContain('R26-F23');
    expect(html).toContain('R26-F24');
    expect(html).toContain('R26-F25');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch5-empty-state');
  });

  it('maps all 5 Batch 5 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH5_ENDPOINTS['R26-F21']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/edge-caching-streaming-latency-optimization',
      alias: '/api/v2/r26/f21/edge-caching',
    });
    expect(R26_BATCH5_ENDPOINTS['R26-F22']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r11-crdt-multiplayer-co-editing-presence',
      alias: '/api/v2/r26/f22/crdt-coediting',
    });
    expect(R26_BATCH5_ENDPOINTS['R26-F23']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r37-embedded-analytics-executive-dashboards',
      alias: '/api/v2/r26/f23/embedded-analytics',
    });
    expect(R26_BATCH5_ENDPOINTS['R26-F24']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r01-deterministic-pdf-branded-report-export',
      alias: '/api/v2/r26/f24/pdf-report-export',
    });
    expect(R26_BATCH5_ENDPOINTS['R26-F25']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r16-feature-flags-controlled-rollout-sdk',
      alias: '/api/v2/r26/f25/feature-flags',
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
        expect(headers['authorization']).toBe('Bearer signed-batch5-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 401\nevent: state\ndata: {"feature":"R26-F21","ok":true}\n\nid: 402\nevent: rollout\ndata: {"rolloutPercentage":25}\n\n',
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
              tenantId: 'ws-5',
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
              id: 'rec-b5-1',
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
                id: 'rec-b5-1',
                status: 'ACTIVE',
                payload: { ttlSeconds: 600 },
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
          expect(headers['idempotency-key']).toBe('idem-b5-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b5-1',
                status: 'ACTIVE',
                payload: {
                  cachePolicy: 'stale-while-revalidate',
                  ttlSeconds: 300,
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
    const opts = { authToken: 'signed-batch5-token' };

    const listed = await listR26Batch5Records('R26-F21', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH5_ENDPOINTS['R26-F21'].primary);

    const created = await createR26Batch5Record(
      'R26-F21',
      { cachePolicy: 'stale-while-revalidate', ttlSeconds: 300 },
      'idem-b5-001',
      opts,
    );
    expect(created.id).toBe('rec-b5-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch5Record(
      'R26-F21',
      'rec-b5-1',
      { ttlSeconds: 600 },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch5DegradedMode('R26-F21', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch5SseSnapshot(
      'R26-F21',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '401',
      event: 'state',
      data: '{"feature":"R26-F21","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '402',
      event: 'rollout',
      data: '{"rolloutPercentage":25}',
    });

    const deleted = await deleteR26Batch5Record('R26-F21', 'rec-b5-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch5Records('R26-F25', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH5_ENDPOINTS['R26-F25'].alias);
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
      await updateR26Batch5Record('R26-F22', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch5-token',
      });
      throw new Error('Expected updateR26Batch5Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch5ApiError);
      const apiErr = err as R26Batch5ApiError;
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
      await createR26Batch5Record(
        'R26-F25',
        { flagKey: 'crm_batch5_streaming_v1' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch5-token' },
      );
      throw new Error('Expected createR26Batch5Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch5ApiError);
      const apiErr = err as R26Batch5ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
