/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch7ApiError,
  R26_BATCH7_ENDPOINTS,
  createR26Batch7Record,
  deleteR26Batch7Record,
  fetchR26Batch7SseSnapshot,
  listR26Batch7Records,
  toggleR26Batch7DegradedMode,
  updateR26Batch7Record,
} from '@/r26-prod/api/r26Batch7Client';
import { R26Batch7ConsolePage } from '@/r26-prod/components/R26Batch7ConsolePage';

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

describe('R26Batch7ConsolePage & r26Batch7Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 7 feature tabs and controls', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch7ConsolePage),
    );
    expect(html).toContain('R26 Batch 7 Production CRUD Console');
    expect(html).toContain('R26-F31');
    expect(html).toContain('R26-F32');
    expect(html).toContain('R26-F33');
    expect(html).toContain('R26-F34');
    expect(html).toContain('R26-F35');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch7-empty-state');
  });

  it('maps all 5 Batch 7 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH7_ENDPOINTS['R26-F31']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/air-gapped-sovereign-docker-helm-bundle',
      alias: '/api/v2/r26/f31/sovereign-helm-bundle',
    });
    expect(R26_BATCH7_ENDPOINTS['R26-F32']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/sandboxed-plugin-marketplace-hook-runtime',
      alias: '/api/v2/r26/f32/sandboxed-plugin-runtime',
    });
    expect(R26_BATCH7_ENDPOINTS['R26-F33']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/full-i18n-rtl-regional-compliance-pack',
      alias: '/api/v2/r26/f33/i18n-rtl-compliance',
    });
    expect(R26_BATCH7_ENDPOINTS['R26-F34']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/offline-first-responsive-pwa-push-alerts',
      alias: '/api/v2/r26/f34/offline-pwa-sync',
    });
    expect(R26_BATCH7_ENDPOINTS['R26-F35']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/self-optimizing-autonomous-domain-agent-v2',
      alias: '/api/v2/r26/f35/autonomous-agent-v2',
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
        expect(headers['authorization']).toBe('Bearer signed-batch7-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 701\nevent: state\ndata: {"feature":"R26-F31","ok":true}\n\nid: 702\nevent: audit\ndata: {"sbomAttestationFormat":"SPDX-2.3"}\n\n',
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
              tenantId: 'ws-7',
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
              id: 'rec-b7-1',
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
                id: 'rec-b7-1',
                status: 'ACTIVE',
                payload: { fipsTlsEnabled: true, bundleVersion: '2026.12.2' },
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
          expect(headers['idempotency-key']).toBe('idem-b7-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b7-1',
                status: 'ACTIVE',
                payload: {
                  bundleVersion: '2026.12.1',
                  helmChartRelease: 'twenty-sovereign-r26',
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
    const opts = { authToken: 'signed-batch7-token' };

    const listed = await listR26Batch7Records('R26-F31', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH7_ENDPOINTS['R26-F31'].primary);

    const created = await createR26Batch7Record(
      'R26-F31',
      {
        bundleVersion: '2026.12.1',
        helmChartRelease: 'twenty-sovereign-r26',
      },
      'idem-b7-001',
      opts,
    );
    expect(created.id).toBe('rec-b7-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch7Record(
      'R26-F31',
      'rec-b7-1',
      { fipsTlsEnabled: true, bundleVersion: '2026.12.2' },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch7DegradedMode('R26-F31', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch7SseSnapshot(
      'R26-F31',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '701',
      event: 'state',
      data: '{"feature":"R26-F31","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '702',
      event: 'audit',
      data: '{"sbomAttestationFormat":"SPDX-2.3"}',
    });

    const deleted = await deleteR26Batch7Record('R26-F31', 'rec-b7-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch7Records('R26-F35', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH7_ENDPOINTS['R26-F35'].alias);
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
      await updateR26Batch7Record('R26-F32', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch7-token',
      });
      throw new Error('Expected updateR26Batch7Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch7ApiError);
      const apiErr = err as R26Batch7ApiError;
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
      await createR26Batch7Record(
        'R26-F35',
        { agentProfile: 'revenue-ops-optimizer-v2' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch7-token' },
      );
      throw new Error('Expected createR26Batch7Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch7ApiError);
      const apiErr = err as R26Batch7ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
