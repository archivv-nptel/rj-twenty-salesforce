/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  R26Batch15ApiError,
  R26_BATCH15_ENDPOINTS,
  createR26Batch15Record,
  deleteR26Batch15Record,
  fetchR26Batch15SseSnapshot,
  listR26Batch15Records,
  toggleR26Batch15DegradedMode,
  updateR26Batch15Record,
} from '@/r26-prod/api/r26Batch15Client';
import R26Batch15ConsolePageDefault, {
  R26Batch15ConsolePage,
} from '@/r26-prod/components/R26Batch15ConsolePage';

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

describe('R26Batch15ConsolePage & r26Batch15Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('exports R26Batch15ConsolePage as both named and default export', () => {
    expect(R26Batch15ConsolePageDefault).toBe(R26Batch15ConsolePage);
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 15 feature codes, titles, usage counters, route toggle, and empty state', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch15ConsolePage, { initialUsageCount: 11 }),
    );
    expect(html).toContain('R26 Batch 15 Production CRUD Console');
    expect(html).toContain('R26-F71');
    expect(html).toContain(
      'Zero-Downtime Salesforce &amp; HubSpot One-Click Migrator',
    );
    expect(html).toContain('R26-F72');
    expect(html).toContain(
      'Granular R22 ReBAC Row, Field &amp; Territory Security',
    );
    expect(html).toContain('R26-F73');
    expect(html).toContain(
      'Production Revenue MCP Server for P3 Kestrel Agents',
    );
    expect(html).toContain('R26-F74');
    expect(html).toContain(
      'GraphQL + SQL-Over-API Read Replica for RevOps &amp; R37',
    );
    expect(html).toContain('R26-F75');
    expect(html).toContain(
      'Sovereign Air-Gapped &amp; Regional Data-Residency Shards',
    );
    expect(html).toContain('/api/v2/r26/f71/sfdc-hubspot-migrator');
    expect(html).toContain('r26-batch15-route-toggle');
    expect(html).toContain('Use Alias Route');
    expect(html).toContain('PRIMARY');
    expect(html).toContain('Idempotency-Key');
    expect(html).toContain('Enable Degraded Mode');
    expect(html).toContain('Inspect SSE Snapshot');
    expect(html).toContain('r26-batch15-usage-counters');
    expect(html).toContain('11');
    expect(html).toContain('r26-batch15-empty-state');
  });

  it('renders structured typed form controls, search filter, status dropdown, Advanced JSON toggle, SSE log, and 409 Conflict prompt inside Batch 15 Console', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch15ConsolePage, {
        initialFeature: 'R26-F71',
        initialError: {
          status: 409,
          message: 'Expected version 1, actual version 2',
        },
      }),
    );
    expect(html).toContain('r26-toggle-json-mode');
    expect(html).toContain('Advanced JSON');
    expect(html).toContain('Source CRM');
    expect(html).toContain('Migration Mode');
    expect(html).toContain('Bulk Batch Size');
    expect(html).not.toContain('Migration Wave');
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
      React.createElement(R26Batch15ConsolePage, {
        initialFeature: 'R26-F71',
        initialLoading: true,
      }),
    );
    expect(loadingHtml).toContain('r26-batch15-loading-status');
    expect(loadingHtml).toContain('Loading R26-F71 records...');
    expect(loadingHtml).not.toContain('r26-batch15-empty-state');

    const errorHtml = renderToStaticMarkup(
      React.createElement(R26Batch15ConsolePage, {
        initialFeature: 'R26-F72',
        initialError: {
          status: 503,
          message: 'ReBAC policy engine unavailable',
        },
      }),
    );
    expect(errorHtml).toContain('r26-batch15-error-banner');
    expect(errorHtml).toContain('HTTP 503:');
    expect(errorHtml).toContain('ReBAC policy engine unavailable');
    expect(errorHtml).toContain('/api/v2/r26/f72/r22-rebac-row-field-security');

    const degradedHtml = renderToStaticMarkup(
      React.createElement(R26Batch15ConsolePage, {
        initialFeature: 'R26-F73',
        initialDegradedMode: true,
      }),
    );
    expect(degradedHtml).toContain('r26-batch15-degraded-banner');
    expect(degradedHtml).toContain('Degraded Mode Active for R26-F73');
    expect(degradedHtml).toContain('Disable Degraded Mode');
    expect(degradedHtml).toContain('/api/v2/r26/f73/revenue-mcp-server');

    const replicaAliasHtml = renderToStaticMarkup(
      React.createElement(R26Batch15ConsolePage, {
        initialFeature: 'R26-F74',
        useAlias: true,
      }),
    );
    expect(replicaAliasHtml).toContain(
      '/api/v2/r26/f74/graphql-sql-read-replica',
    );
    expect(replicaAliasHtml).toContain('Use Primary Route');
    expect(replicaAliasHtml).toContain('ALIAS');

    const successRecord = {
      id: 'rec-b15-ssr-1',
      featureKey: 'R26-F75' as const,
      status: 'ACTIVE',
      version: 2,
      auditChecksum: 'f'.repeat(64),
      payload: {
        shardId: 'shard-eu-central-1a',
        residencyRegion: 'EU_CENTRAL_1',
      },
    };
    const successHtml = renderToStaticMarkup(
      React.createElement(R26Batch15ConsolePage, {
        initialFeature: 'R26-F75',
        initialRecords: [successRecord],
        initialSuccess: {
          message: 'Created record rec-b15-ssr-1',
          record: successRecord,
        },
      }),
    );
    expect(successHtml).toContain('r26-batch15-success-banner');
    expect(successHtml).toContain('Created record rec-b15-ssr-1');
    expect(successHtml).toContain('r26-batch15-record-rec-b15-ssr-1');
    expect(successHtml).toContain('shard-eu-central-1a');
    expect(successHtml).toContain('/api/v2/r26/f75/sovereign-residency-shards');
  });

  it('maps all 5 Batch 15 features to exact primary and alias REST endpoints', () => {
    expect(R26_BATCH15_ENDPOINTS['R26-F71']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/zero-downtime-salesforce-hubspot-one-click-migrator',
      alias: '/api/v2/r26/f71/sfdc-hubspot-migrator',
    });
    expect(R26_BATCH15_ENDPOINTS['R26-F72']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/granular-r22-rebac-row-field-territory-security',
      alias: '/api/v2/r26/f72/r22-rebac-row-field-security',
    });
    expect(R26_BATCH15_ENDPOINTS['R26-F73']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/production-revenue-mcp-server-p3-kestrel-agents',
      alias: '/api/v2/r26/f73/revenue-mcp-server',
    });
    expect(R26_BATCH15_ENDPOINTS['R26-F74']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/graphql-sql-over-api-read-replica-revops-r37',
      alias: '/api/v2/r26/f74/graphql-sql-read-replica',
    });
    expect(R26_BATCH15_ENDPOINTS['R26-F75']).toEqual({
      primary:
        '/api/v2/rj_twenty_salesforce/sovereign-air-gapped-regional-data-residency-shards',
      alias: '/api/v2/r26/f75/sovereign-residency-shards',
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
        expect(headers['authorization']).toBe('Bearer signed-batch15-token');
        expect(headers['x-api-key']).toBe('api-key-b15-test');
        expect(headers['cache-control']).toBe('no-store');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          expect(headers['accept']).toBe('text/event-stream');
          return new Response(
            ': heartbeat\n\nid: 7001\nevent: state\ndata: {"feature":"R26-F71","ok":true}\n\nid: 7002\nevent: audit\ndata: {"cutoverMode":"ZERO_DOWNTIME_DUAL_WRITE"}\n\n',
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
              tenantId: 'ws-15',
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
              id: 'rec-b15-1',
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
                id: 'rec-b15-1',
                status: 'ACTIVE',
                payload: {
                  sourceCrm: 'SALESFORCE',
                  migrationWave: 'WAVE_2_COMPLETE',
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
          expect(headers['idempotency-key']).toBe('idem-b15-001');
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-b15-1',
                status: 'ACTIVE',
                payload: {
                  sourceCrm: 'SALESFORCE',
                  migrationWave: 'WAVE_1_CORE_OBJECTS',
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
      authToken: 'signed-batch15-token',
      apiKey: 'api-key-b15-test',
    };

    const listed = await listR26Batch15Records('R26-F71', opts);
    expect(Array.isArray(listed.items)).toBe(true);
    expect(calls[0]?.url).toBe(R26_BATCH15_ENDPOINTS['R26-F71'].primary);

    const created = await createR26Batch15Record(
      'R26-F71',
      {
        sourceCrm: 'SALESFORCE',
        migrationWave: 'WAVE_1_CORE_OBJECTS',
      },
      'idem-b15-001',
      opts,
    );
    expect(created.id).toBe('rec-b15-1');
    expect(created.version).toBe(1);

    const patched = await updateR26Batch15Record(
      'R26-F71',
      'rec-b15-1',
      { sourceCrm: 'SALESFORCE', migrationWave: 'WAVE_2_COMPLETE' },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26Batch15DegradedMode('R26-F71', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26Batch15SseSnapshot(
      'R26-F71',
      'selected/record',
      opts,
    );
    expect(sse.status).toBe(200);
    expect(sse.events.length).toBe(2);
    expect(sse.events[0]).toEqual({
      id: '7001',
      event: 'state',
      data: '{"feature":"R26-F71","ok":true}',
    });
    expect(sse.events[1]).toEqual({
      id: '7002',
      event: 'audit',
      data: '{"cutoverMode":"ZERO_DOWNTIME_DUAL_WRITE"}',
    });

    const deleted = await deleteR26Batch15Record('R26-F71', 'rec-b15-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);

    await listR26Batch15Records('R26-F75', { ...opts, useAlias: true });
    expect(calls[6]?.url).toBe(R26_BATCH15_ENDPOINTS['R26-F75'].alias);
  });

  it('rejects POST requests missing Idempotency-Key before calling fetch', async () => {
    const spyFetch = jest.fn() as unknown as typeof fetch;
    global.fetch = spyFetch;

    await expect(
      createR26Batch15Record('R26-F71', { sourceCrm: 'HUBSPOT' }, '   ', {
        authToken: 'signed-batch15-token',
      }),
    ).rejects.toBeInstanceOf(R26Batch15ApiError);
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
      await updateR26Batch15Record('R26-F72', 'rec-conflict', {}, 1, {
        authToken: 'signed-batch15-token',
      });
      throw new Error('Expected updateR26Batch15Record to reject with 409');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch15ApiError);
      const apiErr = err as R26Batch15ApiError;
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
      await createR26Batch15Record(
        'R26-F74',
        { queryEngine: 'SQL_OVER_API' },
        'idem-rate-limit-001',
        { authToken: 'signed-batch15-token' },
      );
      throw new Error('Expected createR26Batch15Record to reject with 429');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(R26Batch15ApiError);
      const apiErr = err as R26Batch15ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('RATE_LIMITED');
      expect(apiErr.message).toContain('Too many requests');
    }
  });
});
