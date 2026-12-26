/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch10ApiError,
  R26_BATCH10_ENDPOINTS,
  createR26Batch10Record,
  deleteR26Batch10Record,
  fetchR26Batch10SseSnapshot,
  listR26Batch10Records,
  toggleR26Batch10DegradedMode,
  updateR26Batch10Record,
} from '@/r26-prod/api/r26Batch10Client';
import R26Batch10ConsolePageDefault, {
  R26Batch10ConsolePage,
} from '@/r26-prod/components/R26Batch10ConsolePage';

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

describe('R26Batch10ConsolePage & r26Batch10Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('exports R26Batch10ConsolePage as both named and default export', () => {
    expect(R26Batch10ConsolePageDefault).toBe(R26Batch10ConsolePage);
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 10 feature tabs and empty state', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch10ConsolePage),
    );
    expect(html).toContain('R26 Batch 10 Production CRUD Console');
    expect(html).toContain('R26-F46');
    expect(html).toContain('R26-F47');
    expect(html).toContain('R26-F48');
    expect(html).toContain('R26-F49');
    expect(html).toContain('R26-F50');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch10-empty-state');
  });

  it('SSR renders loading, error, degraded, and success UI states cleanly', () => {
    const loadingHtml = renderToStaticMarkup(
      React.createElement(R26Batch10ConsolePage, {
        initialFeature: 'R26-F46',
        initialLoading: true,
      }),
    );
    expect(loadingHtml).toContain('r26-batch10-loading-status');
    expect(loadingHtml).toContain('Loading R26-F46 records...');
    expect(loadingHtml).not.toContain('r26-batch10-empty-state');

    const errorHtml = renderToStaticMarkup(
      React.createElement(R26Batch10ConsolePage, {
        initialFeature: 'R26-F47',
        initialError: {
          status: 503,
          message: 'FX normalization service unreachable',
        },
      }),
    );
    expect(errorHtml).toContain('r26-batch10-error-banner');
    expect(errorHtml).toContain('HTTP 503:');
    expect(errorHtml).toContain('FX normalization service unreachable');

    const degradedHtml = renderToStaticMarkup(
      React.createElement(R26Batch10ConsolePage, {
        initialFeature: 'R26-F48',
        initialDegradedMode: true,
      }),
    );
    expect(degradedHtml).toContain('r26-batch10-degraded-banner');
    expect(degradedHtml).toContain('Degraded Mode Active for R26-F48');
    expect(degradedHtml).toContain('Disable Degraded Mode');

    const successRecord = {
      id: 'rec-b10-ssr-1',
      featureKey: 'R26-F50' as const,
      status: 'ACTIVE',
      version: 3,
      auditChecksum: 'd'.repeat(64),
      payload: { callId: 'r10-call-9042', opportunityId: 'opp-ent-4402' },
    };
    const successHtml = renderToStaticMarkup(
      React.createElement(R26Batch10ConsolePage, {
        initialFeature: 'R26-F50',
        initialRecords: [successRecord],
        initialSuccess: {
          message: 'Created record rec-b10-ssr-1',
          record: successRecord,
        },
      }),
    );
    expect(successHtml).toContain('r26-batch10-success-banner');
    expect(successHtml).toContain('Created record rec-b10-ssr-1');
    expect(successHtml).toContain('r26-batch10-record-rec-b10-ssr-1');
    expect(successHtml).toContain('r10-call-9042');
  });

  it('maps all 5 Batch 10 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH10_ENDPOINTS['R26-F46']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/dynamic-territory-assignment-quota-attainment-ledger',
      alias: '/api/v2/r26/f46/territory-quota-ledger',
    });
    expect(R26_BATCH10_ENDPOINTS['R26-F47']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/multi-currency-fx-normalization-split-credit-attribution',
      alias: '/api/v2/r26/f47/fx-split-credit',
    });
    expect(R26_BATCH10_ENDPOINTS['R26-F48']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/ai-pipeline-slippage-waterfall-change-analyzer',
      alias: '/api/v2/r26/f48/pipeline-slippage-waterfall',
    });
    expect(R26_BATCH10_ENDPOINTS['R26-F49']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/multi-year-renewal-expansion-contraction-cohort-engine',
      alias: '/api/v2/r26/f49/renewal-cohort-engine',
    });
    expect(R26_BATCH10_ENDPOINTS['R26-F50']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/zero-click-r10-call-to-meddpicc-auto-populator',
      alias: '/api/v2/r26/f50/call-to-meddpicc',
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
        expect(headers['authorization']).toBe('Bearer signed-batch10-token');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 1001\nevent: state\ndata: {"feature":"R26-F46","ok":true}\n\nid: 1002\nevent: audit\ndata: {"assignmentStrategy":"RULE_BALANCED"}\n\n',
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
              tenantId: 'ws-10',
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
              id: 'rec-b10-1',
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
                id: 'rec-b10-1',
                status: 'ACTIVE',
                payload: {
                  attainedAmount: 1050000,
                  assignmentStrategy: 'RULE_BALANCED',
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
          expect(headers['idempotency-key']).toBe('idem-b10-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b10-1',
                status: 'ACTIVE',
                payload: {
                  territoryCode: 'NA-ENT-WEST',
                  quotaAmount: 1250000,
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
    const opts = { authToken: 'signed-batch10-token' };

    const listed = await listR26Batch10Records('R26-F46', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH10_ENDPOINTS['R26-F46'].primary);

    const created = await createR26Batch10Record(
      'R26-F46',
      {
        territoryCode: 'NA-ENT-WEST',
        quotaAmount: 1250000,
      },
      'idem-b10-001',
      opts,
    );
    expect(created.id).toBe('rec-b10-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch10Record(
      'R26-F46',
      'rec-b10-1',
      { attainedAmount: 1050000, assignmentStrategy: 'RULE_BALANCED' },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch10DegradedMode('R26-F46', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch10SseSnapshot(
      'R26-F46',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '1001',
      event: 'state',
      data: '{"feature":"R26-F46","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '1002',
      event: 'audit',
      data: '{"assignmentStrategy":"RULE_BALANCED"}',
    });

    const deleted = await deleteR26Batch10Record('R26-F46', 'rec-b10-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch10Records('R26-F50', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH10_ENDPOINTS['R26-F50'].alias);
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
      await updateR26Batch10Record('R26-F47', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch10-token',
      });
      throw new Error('Expected updateR26Batch10Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch10ApiError);
      const apiErr = err as R26Batch10ApiError;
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
      await createR26Batch10Record(
        'R26-F50',
        { callId: 'r10-call-9042' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch10-token' },
      );
      throw new Error('Expected createR26Batch10Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch10ApiError);
      const apiErr = err as R26Batch10ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
