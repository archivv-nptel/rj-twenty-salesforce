/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch4ApiError,
  R26_BATCH4_ENDPOINTS,
  createR26Batch4Record,
  deleteR26Batch4Record,
  fetchR26Batch4SseSnapshot,
  listR26Batch4Records,
  toggleR26Batch4DegradedMode,
  updateR26Batch4Record,
} from '@/r26-prod/api/r26Batch4Client';
import { R26Batch4ConsolePage } from '@/r26-prod/components/R26Batch4ConsolePage';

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

describe('R26Batch4ConsolePage & r26Batch4Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 4 feature tabs and controls', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch4ConsolePage),
    );
    expect(html).toContain('R26 Batch 4 Production CRUD Console');
    expect(html).toContain('R26-F16');
    expect(html).toContain('R26-F17');
    expect(html).toContain('R26-F18');
    expect(html).toContain('R26-F19');
    expect(html).toContain('R26-F20');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch4-empty-state');
  });

  it('maps all 5 Batch 4 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH4_ENDPOINTS['R26-F16']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/frozen-v1-0-openapi-grpc-typed-client-sdks',
      alias: '/api/v2/r26/f16/openapi-sdk-grants',
    });
    expect(R26_BATCH4_ENDPOINTS['R26-F17']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/postgres-object-store-partitioning-backup',
      alias: '/api/v2/r26/f17/storage-partitioning',
    });
    expect(R26_BATCH4_ENDPOINTS['R26-F18']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r08-zero-knowledge-e2ee-sensitive-vault-mode',
      alias: '/api/v2/r26/f18/e2ee-vault',
    });
    expect(R26_BATCH4_ENDPOINTS['R26-F19']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/zero-friction-importer-interactive-templates',
      alias: '/api/v2/r26/f19/onboarding-importer',
    });
    expect(R26_BATCH4_ENDPOINTS['R26-F20']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/stripe-usage-metering-self-serve-billing',
      alias: '/api/v2/r26/f20/billing-entitlements',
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
        expect(headers['authorization']).toBe('Bearer signed-batch4-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 301\nevent: state\ndata: {"feature":"R26-F16","ok":true}\n\nid: 302\nevent: billing\ndata: {"includedSeats":50}\n\n',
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
              tenantId: 'ws-4',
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
              id: 'rec-b4-1',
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
                id: 'rec-b4-1',
                status: 'ACTIVE',
                payload: { deprecationPolicyDays: 730 },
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
          expect(headers['idempotency-key']).toBe('idem-b4-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b4-1',
                status: 'ACTIVE',
                payload: {
                  contractVersion: 'v1.0.0',
                  transport: 'openapi+grpc',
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
    const opts = { authToken: 'signed-batch4-token' };

    const listed = await listR26Batch4Records('R26-F16', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH4_ENDPOINTS['R26-F16'].primary);

    const created = await createR26Batch4Record(
      'R26-F16',
      { contractVersion: 'v1.0.0', transport: 'openapi+grpc' },
      'idem-b4-001',
      opts,
    );
    expect(created.id).toBe('rec-b4-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch4Record(
      'R26-F16',
      'rec-b4-1',
      { deprecationPolicyDays: 730 },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch4DegradedMode('R26-F16', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch4SseSnapshot(
      'R26-F16',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '301',
      event: 'state',
      data: '{"feature":"R26-F16","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '302',
      event: 'billing',
      data: '{"includedSeats":50}',
    });

    const deleted = await deleteR26Batch4Record('R26-F16', 'rec-b4-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch4Records('R26-F20', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH4_ENDPOINTS['R26-F20'].alias);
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
      await updateR26Batch4Record('R26-F18', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch4-token',
      });
      throw new Error('Expected updateR26Batch4Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch4ApiError);
      const apiErr = err as R26Batch4ApiError;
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
      await createR26Batch4Record(
        'R26-F20',
        { planCode: 'enterprise_scale_annual' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch4-token' },
      );
      throw new Error('Expected createR26Batch4Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch4ApiError);
      const apiErr = err as R26Batch4ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
