import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import {
  type R26Batch6CheckpointEntity,
  type R26Batch6UsageLedgerEntity,
  type R26F26CommsDeliveryLogStateEntity,
  type R26F27EnterpriseScimSyncStateEntity,
  type R26F28GraphSyncEntitiesStateEntity,
  type R26F29AudioMediaSessionStateEntity,
  type R26F30OcrExtractionJobStateEntity,
} from 'src/engine/core-modules/r26-prod/batch6/entities/r26-batch6.entities';
import { R26F28LightRagContextController } from 'src/engine/core-modules/r26-prod/batch6/f28-lightrag-context/f28-lightrag-context.controller';
import {
  R26F28LightRagContextService,
  executeTwoHopHybridQuery,
  validateProvenanceDag,
} from 'src/engine/core-modules/r26-prod/batch6/f28-lightrag-context/f28-lightrag-context.service';
import { TypeOrmR26Batch6StateRepository } from 'src/engine/core-modules/r26-prod/batch6/repositories/r26-batch6-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockTypeOrmRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  const repo = {
    create: jest.fn((partial: Partial<T>) => ({ ...partial }) as T),
    save: jest.fn(async (entity: T) => {
      const now = new Date();
      const saved = {
        ...entity,
        id: entity.id ?? randomUUID(),
        createdAt: now,
        updatedAt: now,
      } as T;
      const idx = rows.findIndex((r) => r.id === saved.id);
      if (idx >= 0) {
        rows[idx] = saved;
      } else {
        rows.push(saved);
      }
      return saved;
    }),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return (
        rows.find((r) =>
          Object.entries(where).every(
            ([k, v]) => (r as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(
      async ({
        where,
        take,
      }: {
        where?: Record<string, unknown>;
        take?: number;
      }) => {
        const filtered = where
          ? rows.filter((r) =>
              Object.entries(where).every(
                ([k, v]) => (r as Record<string, unknown>)[k] === v,
              ),
            )
          : [...rows];
        return typeof take === 'number' ? filtered.slice(0, take) : filtered;
      },
    ),
    update: jest.fn(
      async (where: Record<string, unknown>, patch: Partial<T>) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i];
          const matches = Object.entries(where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          );
          if (matches) {
            rows[i] = { ...row, ...patch, updatedAt: new Date() };
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (where: Record<string, unknown>) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i];
        const matches = Object.entries(where).every(
          ([k, v]) => (row as Record<string, unknown>)[k] === v,
        );
        if (matches) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };
  return repo as unknown as Repository<T>;
}

const SIGNING_SECRET = 'r26-f28-test-signing-secret-min-32-chars!!';

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = 'r26-f28-test-encryption-key-min-32-chars!!';

  const envService = new R26ProdEnvService();
  const stateRepo = new TypeOrmR26Batch6StateRepository(
    createMockTypeOrmRepo<R26F26CommsDeliveryLogStateEntity>(),
    createMockTypeOrmRepo<R26F27EnterpriseScimSyncStateEntity>(),
    createMockTypeOrmRepo<R26F28GraphSyncEntitiesStateEntity>(),
    createMockTypeOrmRepo<R26F29AudioMediaSessionStateEntity>(),
    createMockTypeOrmRepo<R26F30OcrExtractionJobStateEntity>(),
    createMockTypeOrmRepo<R26Batch6UsageLedgerEntity>(),
    createMockTypeOrmRepo<R26Batch6CheckpointEntity>(),
  );

  const authGuard = new R26ProdAuthGuard(
    envService,
    { findActiveByHash: async () => null },
    {
      findActiveMembership: async (userId: string, workspaceId: string) => ({
        userId,
        workspaceId,
        roles: (userId === 'viewer-1'
          ? ['viewer']
          : userId === 'operator-1'
            ? ['operator']
            : ['member']) as R26Role[],
        active: true,
      }),
    },
  );

  const service = new R26F28LightRagContextService(stateRepo, envService);
  const controller = new R26F28LightRagContextController(authGuard, service);

  const issueBearer = (tenantId: string, actorId: string, roles: R26Role[]) =>
    signR26Token(
      {
        sub: actorId,
        workspaceId: tenantId,
        roles,
        iss: 'rj-twenty-salesforce',
        aud: 'meridian-r26-api',
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      SIGNING_SECRET,
    );

  const cleanup = () => {
    process.env.R26_SIGNING_SECRET = prevSecret;
    process.env.R26_ENCRYPTION_KEY = prevEnc;
  };

  return { controller, service, issueBearer, cleanup };
}

describe('R26-F28 R42 LightRAG Multi-Hop Context Enrichment', () => {
  it('validates acyclic provenance DAG with Kahn sort and rejects cycles with 400 GRAPH_CYCLE_DETECTED', () => {
    const dag = validateProvenanceDag(
      [{ id: 'root' }, { id: 'mid' }, { id: 'leaf' }],
      [
        { from: 'root', to: 'mid', relation: 'derives', weight: 1 },
        { from: 'mid', to: 'leaf', relation: 'derives', weight: 1 },
      ],
    );
    expect(dag.valid).toBe(true);
    expect(dag.topologicalOrder).toEqual(['root', 'mid', 'leaf']);

    try {
      validateProvenanceDag(
        [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
        [
          { from: 'a', to: 'b', relation: 'parent_of', weight: 1 },
          { from: 'b', to: 'c', relation: 'parent_of', weight: 1 },
          { from: 'c', to: 'a', relation: 'parent_of', weight: 1 },
        ],
      );
      fail('Expected BadRequestException for cyclic graph');
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      const response = (err as BadRequestException).getResponse() as {
        code?: string;
      };
      expect(response.code).toBe('GRAPH_CYCLE_DETECTED');
    }
  });

  it('executes 2-hop hybrid graph traversal with hop decay, lexical overlap ranking, SHA-256 digest, and <200ms SLA', () => {
    const entities = [
      {
        id: 'acct-acme',
        label: 'Acme Corp Account',
        entityType: 'account',
        description: 'Enterprise SaaS customer in renewal negotiation',
        metadata: {},
      },
      {
        id: 'opp-q4',
        label: 'Q4 Expansion Opportunity',
        entityType: 'opportunity',
        description: 'Annual contract expansion for security compliance module',
        metadata: {},
      },
      {
        id: 'pol-soc2',
        label: 'SOC2 Compliance Policy',
        entityType: 'policy',
        description: 'Security audit evidence and encryption controls',
        metadata: {},
      },
      {
        id: 'ticket-old',
        label: 'Legacy UI Ticket',
        entityType: 'ticket',
        description: 'Unrelated button color change from 2024',
        metadata: {},
      },
    ];
    const edges = [
      {
        from: 'acct-acme',
        to: 'opp-q4',
        relation: 'has_opportunity',
        weight: 1,
      },
      {
        from: 'opp-q4',
        to: 'pol-soc2',
        relation: 'requires_policy',
        weight: 1,
      },
      {
        from: 'pol-soc2',
        to: 'ticket-old',
        relation: 'references',
        weight: 0.4,
      },
    ];

    const res = executeTwoHopHybridQuery(
      entities,
      edges,
      'security compliance expansion',
      ['acct-acme'],
      10,
      200,
    );

    expect(res.slaMet).toBe(true);
    expect(res.queryLatencyMs).toBeLessThan(200);
    expect(res.subgraphDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    // ticket-old is 3 hops away from acct-acme and must be excluded
    const ids = res.results.map((r) => r.entityId);
    expect(ids).toEqual(
      expect.arrayContaining(['acct-acme', 'opp-q4', 'pol-soc2']),
    );
    expect(ids).not.toContain('ticket-old');

    const oppNode = res.results.find((r) => r.entityId === 'opp-q4');
    const polNode = res.results.find((r) => r.entityId === 'pol-soc2');
    const seedNode = res.results.find((r) => r.entityId === 'acct-acme');
    expect(seedNode?.hopDecay).toBe(1.0);
    expect(oppNode?.hopDecay).toBe(0.65);
    expect(polNode?.hopDecay).toBe(0.35);
    expect(oppNode?.lexicalScore).toBeGreaterThan(0.5);
  });

  it('supports idempotent CRUD, POST /query, incremental merge, optimistic locking 409, SSE stream, cross-tenant 404, and immutable ledger on delete', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const viewerTokenA = issueBearer('tenant-a', 'viewer-1', ['viewer']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const body = {
        graphKey: 'crm-provenance-graph-v1',
        description: 'Account to opportunity to compliance graph',
        entities: [
          {
            id: 'n1',
            label: 'Meridian Account',
            entityType: 'account',
            description: 'Global enterprise account',
            metadata: {},
          },
          {
            id: 'n2',
            label: 'Renewal Deal',
            entityType: 'opportunity',
            description: 'Enterprise renewal with AI copilot',
            metadata: {},
          },
        ],
        edges: [{ from: 'n1', to: 'n2', relation: 'owns', weight: 1 }],
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f28-001',
        body,
      );
      expect(created.replayed).toBe(false);
      const createdRecord = created.record as { id: string; version: number };

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f28-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect((replayed.record as { id: string }).id).toBe(createdRecord.id);

      const updated = await controller.update(
        { headers: { authorization: `Bearer ${tokenA}` } },
        createdRecord.id,
        {
          expectedVersion: 1,
          mergeMode: 'merge',
          entities: [
            {
              id: 'n3',
              label: 'Compliance Artifact',
              entityType: 'document',
              description: 'AI copilot security certification',
              metadata: {},
            },
          ],
          edges: [
            { from: 'n2', to: 'n3', relation: 'evidenced_by', weight: 1 },
          ],
        },
      );
      expect(updated.record.version).toBe(2);
      expect(updated.dagValidation.nodeCount).toBe(3);

      const queried = await controller.query(
        { headers: { authorization: `Bearer ${viewerTokenA}` } },
        {
          graphId: createdRecord.id,
          queryText: 'AI copilot security',
          seedEntityIds: ['n1'],
          maxResults: 5,
        },
      );
      const qResult = queried.queryResult as {
        results: Array<{ entityId: string; hop: number }>;
        slaMet: boolean;
      };
      expect(qResult.slaMet).toBe(true);
      expect(qResult.results.map((r) => r.entityId)).toEqual(
        expect.arrayContaining(['n1', 'n2', 'n3']),
      );

      await expect(
        controller.update(
          { headers: { authorization: `Bearer ${tokenA}` } },
          createdRecord.id,
          { expectedVersion: 1, description: 'stale update' },
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      const sse = await controller.stream(
        { headers: { authorization: `Bearer ${viewerTokenA}` } },
        createdRecord.id,
      );
      expect(sse).toContain(
        'com.meridian.r26.r42_lightrag_multi_hop_context_enrichment.v1',
      );
      expect(sse).toContain('GRAPH_MERGED_DAG_VALIDATED');

      await expect(
        controller.getOne(
          { headers: { authorization: `Bearer ${tokenB}` } },
          createdRecord.id,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);

      const deleted = await controller.remove(
        { headers: { authorization: `Bearer ${opTokenA}` } },
        createdRecord.id,
      );
      expect(deleted.deleted).toBe(true);
      expect(deleted.checkpointsRemoved).toBe(2);

      const usage = await controller.usage({
        headers: { authorization: `Bearer ${viewerTokenA}` },
      });
      expect(usage.totalUnits).toBe(2);
      expect(usage.totalEvents).toBe(3);
    } finally {
      cleanup();
    }
  });

  it('rejects cyclic graph payloads (400), missing auth (401), viewer mutation (403), and serves SES-2 degraded fallback', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const memberToken = issueBearer('tenant-deg', 'member-1', ['member']);
      const viewerToken = issueBearer('tenant-deg', 'viewer-1', ['viewer']);
      const opToken = issueBearer('tenant-deg', 'operator-1', ['operator']);

      await expect(controller.list({ headers: {} })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${viewerToken}` } },
          'idem-f28-403',
          {},
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          'idem-f28-cycle',
          {
            graphKey: 'cyclic-graph',
            entities: [
              {
                id: 'x',
                label: 'X',
                entityType: 'node',
                description: '',
                metadata: {},
              },
              {
                id: 'y',
                label: 'Y',
                entityType: 'node',
                description: '',
                metadata: {},
              },
            ],
            edges: [
              { from: 'x', to: 'y', relation: 'next', weight: 1 },
              { from: 'y', to: 'x', relation: 'next', weight: 1 },
            ],
          },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f28-deg',
        {
          graphKey: 'degraded-safe-graph',
          entities: [
            {
              id: 's1',
              label: 'Seed Node',
              entityType: 'concept',
              description: 'fallback text',
              metadata: {},
            },
            {
              id: 's2',
              label: 'Neighbor Node',
              entityType: 'concept',
              description: 'skipped when degraded',
              metadata: {},
            },
          ],
          edges: [{ from: 's1', to: 's2', relation: 'links', weight: 1 }],
        },
      );
      expect((degradedRes.record as { status: string }).status).toBe(
        'DEGRADED',
      );
      expect(
        (degradedRes.fallback as { degraded_fallback_used?: boolean })
          ?.degraded_fallback_used,
      ).toBe(true);

      const degradedQuery = await controller.query(
        { headers: { authorization: `Bearer ${viewerToken}` } },
        {
          graphId: (degradedRes.record as { id: string }).id,
          queryText: 'fallback',
          seedEntityIds: ['s1'],
          maxResults: 5,
        },
      );
      expect(
        (degradedQuery.fallback as { degraded_fallback_used?: boolean })
          ?.degraded_fallback_used,
      ).toBe(true);
      expect(
        (
          degradedQuery.queryResult as {
            results: Array<{ entityId: string }>;
          }
        ).results.map((r) => r.entityId),
      ).toEqual(['s1']);
    } finally {
      cleanup();
    }
  });
});
