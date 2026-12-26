/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch3ApiError,
  R26_BATCH3_ENDPOINTS,
  createR26Batch3Record,
  deleteR26Batch3Record,
  fetchR26Batch3SseSnapshot,
  listR26Batch3Records,
  toggleR26Batch3DegradedMode,
  updateR26Batch3Record,
} from '@/r26-prod/api/r26Batch3Client';
import { R26Batch3ConsolePage } from '@/r26-prod/components/R26Batch3ConsolePage';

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

describe('R26Batch3ConsolePage & r26Batch3Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 3 feature tabs and controls', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch3ConsolePage),
    );
    expect(html).toContain('R26 Batch 3 Production CRUD Console');
    expect(html).toContain('R26-F11');
    expect(html).toContain('R26-F12');
    expect(html).toContain('R26-F13');
    expect(html).toContain('R26-F14');
    expect(html).toContain('R26-F15');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch3-empty-state');
  });

  it('maps all 5 Batch 3 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH3_ENDPOINTS['R26-F11']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r07-telemetry-error-usage-metering-hook',
      alias: '/api/v2/r26/f11/telemetry-metering',
    });
    expect(R26_BATCH3_ENDPOINTS['R26-F12']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/typed-mcp-server-tool-schema-contract',
      alias: '/api/v2/r26/f12/mcp-server',
    });
    expect(R26_BATCH3_ENDPOINTS['R26-F13']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r03-cloudevents-durable-workflow-bridge',
      alias: '/api/v2/r26/f13/cloudevents-bridge',
    });
    expect(R26_BATCH3_ENDPOINTS['R26-F14']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r24-hybrid-lexical-vector-search-adapter',
      alias: '/api/v2/r26/f14/search-adapter',
    });
    expect(R26_BATCH3_ENDPOINTS['R26-F15']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/automated-contract-load-regression-ci-suite',
      alias: '/api/v2/r26/f15/ci-quality-suite',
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
        expect(headers['authorization']).toBe('Bearer signed-batch3-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 201\nevent: state\ndata: {"feature":"R26-F11","ok":true}\n\nid: 202\nevent: metrics\ndata: {"tokensConsumed":48200}\n\n',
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
              tenantId: 'ws-3',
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
              id: 'rec-b3-1',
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
                id: 'rec-b3-1',
                status: 'ACTIVE',
                payload: { samplingRate: 0.5 },
                auditChecksum: 'e'.repeat(64),
                version: 2,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (init.method === 'POST') {
          expect(headers['idempotency-key']).toBe('idem-b3-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b3-1',
                status: 'ACTIVE',
                payload: { serviceName: 'twenty-crm-api', samplingRate: 0.25 },
                auditChecksum: 'f'.repeat(64),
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
    const opts = { authToken: 'signed-batch3-token' };

    const listed = await listR26Batch3Records('R26-F11', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH3_ENDPOINTS['R26-F11'].primary);

    const created = await createR26Batch3Record(
      'R26-F11',
      { serviceName: 'twenty-crm-api', samplingRate: 0.25 },
      'idem-b3-001',
      opts,
    );
    expect(created.id).toBe('rec-b3-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch3Record(
      'R26-F11',
      'rec-b3-1',
      { samplingRate: 0.5 },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch3DegradedMode('R26-F11', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch3SseSnapshot(
      'R26-F11',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '201',
      event: 'state',
      data: '{"feature":"R26-F11","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '202',
      event: 'metrics',
      data: '{"tokensConsumed":48200}',
    });

    const deleted = await deleteR26Batch3Record('R26-F11', 'rec-b3-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch3Records('R26-F15', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH3_ENDPOINTS['R26-F15'].alias);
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
      await updateR26Batch3Record('R26-F13', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch3-token',
      });
      throw new Error('Expected updateR26Batch3Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch3ApiError);
      const apiErr = err as R26Batch3ApiError;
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
      await createR26Batch3Record(
        'R26-F15',
        { suiteName: 'r26-release-gate' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch3-token' },
      );
      throw new Error('Expected createR26Batch3Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch3ApiError);
      const apiErr = err as R26Batch3ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
