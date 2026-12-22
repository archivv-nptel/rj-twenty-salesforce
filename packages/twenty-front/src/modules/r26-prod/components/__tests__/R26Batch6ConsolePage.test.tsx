/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch6ApiError,
  R26_BATCH6_ENDPOINTS,
  createR26Batch6Record,
  deleteR26Batch6Record,
  fetchR26Batch6SseSnapshot,
  listR26Batch6Records,
  toggleR26Batch6DegradedMode,
  updateR26Batch6Record,
} from '@/r26-prod/api/r26Batch6Client';
import { R26Batch6ConsolePage } from '@/r26-prod/components/R26Batch6ConsolePage';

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

describe('R26Batch6ConsolePage & r26Batch6Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 6 feature tabs and controls', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch6ConsolePage),
    );
    expect(html).toContain('R26 Batch 6 Production CRUD Console');
    expect(html).toContain('R26-F26');
    expect(html).toContain('R26-F27');
    expect(html).toContain('R26-F28');
    expect(html).toContain('R26-F29');
    expect(html).toContain('R26-F30');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch6-empty-state');
  });

  it('maps all 5 Batch 6 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH6_ENDPOINTS['R26-F26']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r25-branded-email-edge-inbound-reply-pipe',
      alias: '/api/v2/r26/f26/branded-email-edge',
    });
    expect(R26_BATCH6_ENDPOINTS['R26-F27']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/sso-saml-oidc-scim-immutable-audit-log',
      alias: '/api/v2/r26/f27/sso-scim-audit',
    });
    expect(R26_BATCH6_ENDPOINTS['R26-F28']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r42-lightrag-multi-hop-context-enrichment',
      alias: '/api/v2/r26/f28/lightrag-context',
    });
    expect(R26_BATCH6_ENDPOINTS['R26-F29']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r02-multilingual-tts-r10-voice-command-mode',
      alias: '/api/v2/r26/f29/voice-tts-command',
    });
    expect(R26_BATCH6_ENDPOINTS['R26-F30']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/r34-neural-ocr-r43-attachment-ingestion',
      alias: '/api/v2/r26/f30/neural-ocr-ingest',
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
        expect(headers['authorization']).toBe('Bearer signed-batch6-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 501\nevent: state\ndata: {"feature":"R26-F26","ok":true}\n\nid: 502\nevent: audit\ndata: {"hashChainAlgorithm":"SHA-256"}\n\n',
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
              tenantId: 'ws-6',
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
              id: 'rec-b6-1',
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
                id: 'rec-b6-1',
                status: 'ACTIVE',
                payload: { maxBounceRatePct: 1.5 },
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
          expect(headers['idempotency-key']).toBe('idem-b6-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b6-1',
                status: 'ACTIVE',
                payload: {
                  senderDomain: 'mail.acme-enterprise.example',
                  dmarcPolicy: 'reject',
                },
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
    const opts = { authToken: 'signed-batch6-token' };

    const listed = await listR26Batch6Records('R26-F26', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH6_ENDPOINTS['R26-F26'].primary);

    const created = await createR26Batch6Record(
      'R26-F26',
      { senderDomain: 'mail.acme-enterprise.example', dmarcPolicy: 'reject' },
      'idem-b6-001',
      opts,
    );
    expect(created.id).toBe('rec-b6-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch6Record(
      'R26-F26',
      'rec-b6-1',
      { maxBounceRatePct: 1.5 },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch6DegradedMode('R26-F26', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch6SseSnapshot(
      'R26-F26',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '501',
      event: 'state',
      data: '{"feature":"R26-F26","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '502',
      event: 'audit',
      data: '{"hashChainAlgorithm":"SHA-256"}',
    });

    const deleted = await deleteR26Batch6Record('R26-F26', 'rec-b6-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch6Records('R26-F30', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH6_ENDPOINTS['R26-F30'].alias);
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
      await updateR26Batch6Record('R26-F27', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch6-token',
      });
      throw new Error('Expected updateR26Batch6Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch6ApiError);
      const apiErr = err as R26Batch6ApiError;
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
      await createR26Batch6Record(
        'R26-F30',
        { ocrEngine: 'neural-layout-v3' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch6-token' },
      );
      throw new Error('Expected createR26Batch6Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch6ApiError);
      const apiErr = err as R26Batch6ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
