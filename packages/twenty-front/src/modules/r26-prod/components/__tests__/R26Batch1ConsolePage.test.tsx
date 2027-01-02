/** @jest-environment node */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  createR26Record,
  deleteR26Record,
  fetchR26SseSnapshot,
  listR26Records,
  R26_BATCH1_ENDPOINTS,
  toggleR26DegradedMode,
  updateR26Record,
} from '@/r26-prod/api/r26Batch1Client';
import { R26Batch1ConsolePage } from '@/r26-prod/components/R26Batch1ConsolePage';

const FORBIDDEN_SPOOFABLE_HEADERS = [
  'x-tenant-id',
  'x-actor-id',
  'x-actor-roles',
  'x-actor-permissions',
];

function assertNoSpoofableHeaders(headersInit: RequestInit['headers']): void {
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

  for (const forbidden of FORBIDDEN_SPOOFABLE_HEADERS) {
    expect(normalized[forbidden]).toBeUndefined();
  }
}

describe('R26Batch1ConsolePage & r26Batch1Client (Layer 4 UI & Authenticated Fetch)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('renders the interactive React 19 CRUD console with all 5 Batch 1 feature tabs and controls', () => {
    const html = renderToStaticMarkup(
      React.createElement(R26Batch1ConsolePage),
    );
    expect(html).toContain('R26-F01');
    expect(html).toContain('R26-F02');
    expect(html).toContain('R26-F03');
    expect(html).toContain('R26-F04');
    expect(html).toContain('R26-F05');
    expect(html).toContain('Idempotency-Key');
  });

  it('maps all 5 Batch 1 features to exact roadmap REST endpoints', () => {
    expect(R26_BATCH1_ENDPOINTS['R26-F01']).toBe(
      '/api/v2/rj_twenty_salesforce/r22-territory-field-level-rebac',
    );
    expect(R26_BATCH1_ENDPOINTS['R26-F02']).toBe(
      '/api/v2/rj_twenty_salesforce/deal-to-cash-r20-r33-billing-sign-sync',
    );
    expect(R26_BATCH1_ENDPOINTS['R26-F03']).toBe(
      '/api/v2/rj_twenty_salesforce/autonomous-ai-account-research-agent',
    );
    expect(R26_BATCH1_ENDPOINTS['R26-F04']).toBe(
      '/api/v2/rj_twenty_salesforce/r25-omnichannel-email-edge-sync',
    );
    expect(R26_BATCH1_ENDPOINTS['R26-F05']).toBe(
      '/api/v2/rj_twenty_salesforce/ai-revenue-forecasting-pipeline-bi',
    );
  });

  it('executes authenticated list, create (with Idempotency-Key), optimistic PATCH, DELETE, degraded toggle, and SSE fetch with zero spoofable headers', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const mockFetch = jest.fn(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        calls.push({ url, init });
        assertNoSpoofableHeaders(init.headers);
        expect(init.credentials).toBe('include');

        if (url.endsWith('/stream')) {
          expect(url).toMatch(/\/selected%2Frecord\/stream$/);
          return new Response('id: 1\nevent: state\ndata: {"ok":true}\n\n', {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        if (url.endsWith('/degraded-mode')) {
          return new Response(
            JSON.stringify({
              tenantId: 'ws-1',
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
              id: 'rec-1',
              checkpointsRemoved: 2,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (init.method === 'PATCH') {
          return new Response(
            JSON.stringify({
              record: {
                id: 'rec-1',
                tenantId: 'ws-1',
                idempotencyKey: 'idem-1',
                status: 'ACTIVE',
                payloadJson: {},
                auditChecksum: 'a'.repeat(64),
                version: 2,
                createdBy: 'user-1',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (init.method === 'POST') {
          return new Response(
            JSON.stringify({
              replayed: false,
              record: {
                id: 'rec-1',
                tenantId: 'ws-1',
                idempotencyKey: 'idem-1',
                status: 'ACTIVE',
                payloadJson: {},
                auditChecksum: 'b'.repeat(64),
                version: 1,
                createdBy: 'user-1',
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

    const opts = { authToken: 'signed-bearer-token', fetchImpl: mockFetch };

    const listed = await listR26Records('R26-F01', opts);
    expect(Array.isArray(listed.items)).toBe(true);

    const created = await createR26Record(
      'R26-F01',
      { policyName: 'Test', objectName: 'Company', nodes: [], edges: [] },
      'idem-ui-001',
      opts,
    );
    expect(created.id).toBe('rec-1');

    const patched = await updateR26Record(
      'R26-F01',
      'rec-1',
      { status: 'ACTIVE' },
      1,
      opts,
    );
    expect(patched.version).toBe(2);

    const degraded = await toggleR26DegradedMode('R26-F01', true, opts);
    expect(degraded.degradedMode).toBe(true);

    const sse = await fetchR26SseSnapshot('R26-F01', 'selected/record', opts);
    expect(sse.events.length).toBe(1);
    expect(sse.events[0]?.event).toBe('state');

    const deleted = await deleteR26Record('R26-F01', 'rec-1', opts);
    expect(deleted.deleted).toBe(true);
    expect(calls.length).toBe(6);
  });

  it('surfaces HTTP 409 optimistic locking conflicts cleanly to the UI caller', async () => {
    const conflictFetch = jest.fn(async () => {
      return new Response(
        JSON.stringify({
          code: 'VERSION_CONFLICT',
          message: 'Expected version 1, actual version 2',
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    await expect(
      updateR26Record('R26-F02', 'rec-conflict', {}, 1, {
        authToken: 'signed-bearer-token',
        fetchImpl: conflictFetch,
      }),
    ).rejects.toThrow(/409|VERSION_CONFLICT|Expected version 1/i);
  });
});

it('decodes F05 wrapper records on reload and rejects malformed inner rows', async () => {
  const record = {
    id: 'abc',
    tenantId: 'ws',
    idempotencyKey: 'idem',
    version: 2,
    createdBy: 'member',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    payloadJson: { fiscalQuarter: 'Q4-2026' },
    auditChecksum: 'a'.repeat(64),
    status: 'ACTIVE',
  };
  const read = (value: unknown) =>
    listR26Records('R26-F05', {
      fetchImpl: async () =>
        Response.json({ items: [{ record: value, forecast: {} }] }),
    });
  expect((await read(record)).items[0].version).toBe(2);
  await expect(read({ ...record, version: -1 })).rejects.toThrow();
});
