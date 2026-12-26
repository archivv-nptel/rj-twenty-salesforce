/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch16ApiError,
  R26_BATCH16_ENDPOINTS,
  createR26Batch16Record,
  deleteR26Batch16Record,
  fetchR26Batch16SseSnapshot,
  listR26Batch16Records,
  toggleR26Batch16DegradedMode,
  updateR26Batch16Record,
} from '@/r26-prod/api/r26Batch16Client';
import R26Batch16ConsolePageDefault, {
  R26Batch16ConsolePage,
} from '@/r26-prod/components/R26Batch16ConsolePage';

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

describe('R26Batch16ConsolePage & r26Batch16Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('exports R26Batch16ConsolePage as both named and default export', () => {
    expect(R26Batch16ConsolePageDefault).toBe(R26Batch16ConsolePage);
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 16 feature codes, titles, usage counters, route toggle, and empty state', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch16ConsolePage, { initialUsageCount: 16 }),
    );
    expect(html).toContain('R26 Batch 16 Production CRUD Console');
    expect(html).toContain('R26-F76');
    expect(html).toContain(
      'Mobile Offline-First Field Sales Companion &amp; Voice Log',
    );
    expect(html).toContain('R26-F77');
    expect(html).toContain(
      'High-Scale Partitioned Postgres &amp; 10M-Record Indexing',
    );
    expect(html).toContain('R26-F78');
    expect(html).toContain(
      'Autonomous AI Revenue Ops Copilot &amp; Pipeline Hygiene Bot',
    );
    expect(html).toContain('R26-F79');
    expect(html).toContain(
      'Open-Weight AI Model Research, Deal-Risk Enrichment &amp; Forecasting',
    );
    expect(html).toContain('R26-F80');
    expect(html).toContain('Autonomous Natural-Language AI Execution');
    expect(html).toContain('/api/v2/r26/f76/mobile-field-sales-companion');
    expect(html).toContain('r26-batch16-route-toggle');
    expect(html).toContain('Use Alias Route');
    expect(html).toContain('PRIMARY');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch16-usage-counters');
    expect(html).toContain('16');
    expect(html).toContain('r26-batch16-empty-state');
  });

  it('renders structured typed form controls, search filter, status dropdown, Advanced JSON toggle, SSE log, and 409 Conflict prompt inside Batch 16 Console', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch16ConsolePage, {
        initialFeature: 'R26-F76',
        initialError: {
          status: 409,
          message: 'Expected version 1, actual version 2',
        },
      }),
    );
    expect(html).toContain('r26-toggle-json-mode');
    expect(html).toContain('Advanced JSON');
    expect(html).toContain('Device ID');
    expect(html).toContain('Platform');
    expect(html).toContain('Offline Queue Depth');
    expect(html).not.toContain('Device Profile');
    expect(html).toContain('r26-record-search');
    expect(html).toContain('r26-status-filter');
    expect(html).toContain('COMPLETED');
    expect(html).toContain('DEGRADED');
    expect(html).toContain('r26-sse-stream-btn');
    expect(html).toContain('r26-sse-log');
    expect(html).toContain('r26-conflict-banner');
    expect(html).toContain('409 Conflict:');
    expect(html).toContain('Expected version 1, actual version 2');
  });

  it('SSR renders loading, error, degraded, alias route, and success UI states cleanly', () => {
    const loadingHtml = renderToStaticMarkup(
      React.createElement(R26Batch16ConsolePage, {
        initialFeature: 'R26-F76',
        initialLoading: true,
      }),
    );
    expect(loadingHtml).toContain('r26-batch16-loading-status');
    expect(loadingHtml).toContain('Loading R26-F76 records...');
    expect(loadingHtml).not.toContain('r26-batch16-empty-state');

    const errorHtml = renderToStaticMarkup(
      React.createElement(R26Batch16ConsolePage, {
        initialFeature: 'R26-F77',
        initialError: {
          status: 503,
          message: 'Partition index coordinator unavailable',
        },
      }),
    );
    expect(errorHtml).toContain('r26-batch16-error-banner');
    expect(errorHtml).toContain('HTTP 503:');
    expect(errorHtml).toContain('Partition index coordinator unavailable');
    expect(errorHtml).toContain(
      '/api/v2/r26/f77/high-scale-partitioned-postgres',
    );

    const degradedHtml = renderToStaticMarkup(
      React.createElement(R26Batch16ConsolePage, {
        initialFeature: 'R26-F78',
        initialDegradedMode: true,
      }),
    );
    expect(degradedHtml).toContain('r26-batch16-degraded-banner');
    expect(degradedHtml).toContain('Degraded Mode Active for R26-F78');
    expect(degradedHtml).toContain('Disable Degraded Mode');
    expect(degradedHtml).toContain(
      '/api/v2/r26/f78/ai-revops-pipeline-hygiene-bot',
    );

    const modelAliasHtml = renderToStaticMarkup(
      React.createElement(R26Batch16ConsolePage, {
        initialFeature: 'R26-F79',
        useAlias: true,
      }),
    );
    expect(modelAliasHtml).toContain(
      '/api/v2/r26/f79/open-weight-ai-model-research',
    );
    expect(modelAliasHtml).toContain('Use Primary Route');
    expect(modelAliasHtml).toContain('ALIAS');

    const successRecord = {
      id: 'rec-b16-ssr-1',
      featureKey: 'R26-F80' as const,
      status: 'ACTIVE',
      version: 2,
      auditChecksum: 'f'.repeat(64),
      payload: {
        executionProfile: 'NL_SAFE_EXEC_PROD',
        approvalPolicy: 'HUMAN_GATE_HIGH_IMPACT',
      },
    };
    const successHtml = renderToStaticMarkup(
      React.createElement(R26Batch16ConsolePage, {
        initialFeature: 'R26-F80',
        initialRecords: [successRecord],
        initialSuccess: {
          message: 'Created record rec-b16-ssr-1',
          record: successRecord,
        },
      }),
    );
    expect(successHtml).toContain('r26-batch16-success-banner');
    expect(successHtml).toContain('Created record rec-b16-ssr-1');
    expect(successHtml).toContain('r26-batch16-record-rec-b16-ssr-1');
    expect(successHtml).toContain('NL_SAFE_EXEC_PROD');
    expect(successHtml).toContain('/api/v2/r26/f80/autonomous-nl-ai-execution');
  });

  it('maps all 5 Batch 16 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH16_ENDPOINTS['R26-F76']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/mobile-offline-first-field-sales-companion-voice-log',
      alias: '/api/v2/r26/f76/mobile-field-sales-companion',
    });
    expect(R26_BATCH16_ENDPOINTS['R26-F77']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/high-scale-partitioned-postgres-10m-record-indexing',
      alias: '/api/v2/r26/f77/high-scale-partitioned-postgres',
    });
    expect(R26_BATCH16_ENDPOINTS['R26-F78']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/autonomous-ai-revenue-ops-copilot-pipeline-hygiene-bot',
      alias: '/api/v2/r26/f78/ai-revops-pipeline-hygiene-bot',
    });
    expect(R26_BATCH16_ENDPOINTS['R26-F79']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/open-weight-ai-model-research-deal-risk-enrichment-forecasting',
      alias: '/api/v2/r26/f79/open-weight-ai-model-research',
    });
    expect(R26_BATCH16_ENDPOINTS['R26-F80']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/autonomous-natural-language-ai-execution',
      alias: '/api/v2/r26/f80/autonomous-nl-ai-execution',
    });
  });

  it('executes authenticated list, create (with Idempotency-Key), optimistic PATCH, DELETE, degraded toggle, and SSE fetch with Bearer/API-key auth, Cache-Control: no-store, and zero spoofable headers', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const mockFetch = jest.fn(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        calls.push({ url, init });
        assertNoSpoofableHeaders(init.headers);
        expect(init.credentials).toBe('include');

        const headers = normalizeHeaders(init.headers);
        expect(headers['authorization']).toBe('Bearer signed-batch16-token');
        expect(headers['x-api-key']).toBe('api-key-b16-test');
        expect(headers['cache-control']).toBe('no-store');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 8001\nevent: state\ndata: {"feature":"R26-F76","ok":true}\n\nid: 8002\nevent: audit\ndata: {"syncMode":"OFFLINE_FIRST_DELTA"}\n\n',
            {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' },
            },
          );
        }
        if (url.endsWith('/degraded')) {
          expect(headers['idempotency-key']).toBeTruthy();
          return new Response(
            JSON.stringify({
              tenantId: 'ws-16',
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
              id: 'rec-b16-1',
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
                id: 'rec-b16-1',
                status: 'ACTIVE',
                payload: {
                  deviceProfile: 'IOS_FIELD_PRO',
                  syncMode: 'BACKGROUND_PERIODIC',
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
          expect(headers['idempotency-key']).toBe('idem-b16-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b16-1',
                status: 'ACTIVE',
                payload: {
                  deviceProfile: 'IOS_FIELD_PRO',
                  syncMode: 'OFFLINE_FIRST_DELTA',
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
    const opts = {
      authToken: 'signed-batch16-token',
      apiKey: 'api-key-b16-test',
    };

    const listed = await listR26Batch16Records('R26-F76', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH16_ENDPOINTS['R26-F76'].primary);

    const created = await createR26Batch16Record(
      'R26-F76',
      {
        deviceProfile: 'IOS_FIELD_PRO',
        syncMode: 'OFFLINE_FIRST_DELTA',
      },
      'idem-b16-001',
      opts,
    );
    expect(created.id).toBe('rec-b16-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch16Record(
      'R26-F76',
      'rec-b16-1',
      { deviceProfile: 'IOS_FIELD_PRO', syncMode: 'BACKGROUND_PERIODIC' },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch16DegradedMode('R26-F76', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch16SseSnapshot(
      'R26-F76',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '8001',
      event: 'state',
      data: '{"feature":"R26-F76","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '8002',
      event: 'audit',
      data: '{"syncMode":"OFFLINE_FIRST_DELTA"}',
    });

    const deleted = await deleteR26Batch16Record('R26-F76', 'rec-b16-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch16Records('R26-F80', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH16_ENDPOINTS['R26-F80'].alias);
  });

  it('rejects POST requests missing Idempotency-Key before calling fetch', async () => {
    const spyFetch = jest.fn() as unknown as typeof fetch;
    global.fetch = spyFetch;

    await expect(
      createR26Batch16Record(
        'R26-F76',
        { deviceProfile: 'IOS_FIELD_PRO' },
        '   ',
        {
          authToken: 'signed-batch16-token',
        },
      ),
    ).rejects.toBeInstanceOf(R26Batch16ApiError);
    expect(spyFetch).not.toHaveBeenCalled();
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
      await updateR26Batch16Record('R26-F77', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch16-token',
      });
      throw new Error('Expected updateR26Batch16Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch16ApiError);
      const apiErr = err as R26Batch16ApiError;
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
      await createR26Batch16Record(
        'R26-F79',
        { modelFamily: 'OPEN_WEIGHT_LLAMA_70B_Q4' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch16-token' },
      );
      throw new Error('Expected createR26Batch16Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch16ApiError);
      const apiErr = err as R26Batch16ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
