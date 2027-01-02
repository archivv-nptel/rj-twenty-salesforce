import {
  featureStoreArgs,
  featureGuard,
  registerFeatureFixture,
} from 'src/engine/core-modules/r26-prod/testing/r26-feature-fixture';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
registerFeatureFixture();

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import { R26F01TerritoryRebacController } from 'src/engine/core-modules/r26-prod/batch1/f01-territory-rebac/f01-territory-rebac.controller';
import { R26F01TerritoryRebacService } from 'src/engine/core-modules/r26-prod/batch1/f01-territory-rebac/f01-territory-rebac.service';
import { TypeOrmR26Batch1StateRepository } from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

describe('R26-F01 Territory & Field-Level ReBAC (Production 4-Layer Suite)', () => {
  const secret = 'r26-test-signing-secret-at-least-32-chars-long-001';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let store: TypeOrmR26Batch1StateRepository;
  let service: R26F01TerritoryRebacService;
  let controller: R26F01TerritoryRebacController;

  const makeAuthReq = (
    workspaceId: string,
    userId: string,
    roles: ('viewer' | 'member' | 'operator' | 'admin')[] = ['operator'],
  ) => {
    const token = signR26Token(
      {
        sub: userId,
        workspaceId,
        roles,
        iss: 'twenty-r26-prod',
        aud: 'twenty-r26-api',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      secret,
    );
    return {
      headers: {
        authorization: `Bearer ${token}`,
      },
    };
  };

  beforeEach(() => {
    envService = new R26ProdEnvService({
      get: (k: string) =>
        (
          ({
            APP_SECRET: secret,
            R26_AUTH_ISSUER: 'twenty-r26-prod',
            R26_AUTH_AUDIENCE: 'twenty-r26-api',
          }) as Record<string, string>
        )[k],
    });
    authGuard = new R26ProdAuthGuard(envService, undefined, {
      findActiveMembership: async (userId, workspaceId) => ({
        userId,
        workspaceId,
        roles: userId.includes('viewer') ? ['viewer'] : ['operator'],
        active: true,
      }),
    });

    store = new TypeOrmR26Batch1StateRepository(...featureStoreArgs());
    service = new R26F01TerritoryRebacService(featureGuard(), store);
    controller = new R26F01TerritoryRebacController(authGuard, service);
  });

  it('creates an acyclic ReBAC territory policy with idempotency replay, field evaluation, SHA-256 checksum, and CloudEvent 1.0', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const payload = {
      policyName: 'EMEA Enterprise Field Guard',
      objectName: 'Opportunity',
      nodes: [
        {
          id: 'global',
          region: 'GLOBAL',
          allowedFields: ['amount', 'stage', 'margin'],
          deniedFields: [],
        },
        {
          id: 'emea',
          region: 'EMEA',
          parentId: 'global',
          allowedFields: ['amount', 'stage', 'margin'],
          deniedFields: ['margin'],
        },
      ],
      edges: [{ from: 'global', to: 'emea' }],
      evaluateSubject: {
        subjectId: 'rep-1',
        territoryId: 'emea',
        requestedFields: ['amount', 'margin', 'secretNotes'],
      },
    };

    const created = await controller.create(req, payload, 'idem-f01-001');
    expect(created.replayed).toBe(false);
    expect(created.topologicalOrder).toEqual(['global', 'emea']);
    expect(created.evaluation).toEqual({
      subjectId: 'rep-1',
      territoryId: 'emea',
      grantedFields: ['amount'],
      deniedFields: ['margin', 'secretNotes'],
      decision: 'PARTIAL',
    });
    expect(created.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.r22_territory_field_level_rebac.v1',
    );
    expect(created.latencyMs).toBeGreaterThan(0);

    // Idempotent replay returns exact same record without creating duplicate
    const replayed = await controller.create(req, payload, 'idem-f01-001');
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);
  });

  it('supports optimistic locking PATCH, SSE progress stream, and cascading DELETE with non-refunded usage ledger', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    const created = await controller.create(
      req,
      {
        policyName: 'NA Core',
        objectName: 'Company',
        nodes: [
          {
            id: 'na',
            region: 'NA',
            allowedFields: ['name', 'arr'],
            deniedFields: [],
          },
        ],
        edges: [],
      },
      'idem-f01-002',
    );

    const updated = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      policyName: 'NA Core v2',
    });
    expect(updated.record.version).toBe(2);

    // Stale expectedVersion -> 409 ConflictException
    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        policyName: 'Stale Write',
      }),
    ).rejects.toThrow(ConflictException);

    // SSE stream returns valid text/event-stream frames
    const sse = await controller.stream(req, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('event: state');

    // Cascading delete removes checkpoints, but usage ledger keeps all consumed units
    const deleted = await controller.remove(req, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usage = await controller.usage(req);
    expect(usage.totalUnits).toBe(2);
    expect(usage.totalEvents).toBe(3); // CREATE + UPDATE + DELETE(0)
  });

  it('rejects cyclic territory DAGs with 400 BadRequestException', async () => {
    const req = makeAuthReq('ws-alpha', 'user-op-1');
    await expect(
      controller.create(
        req,
        {
          policyName: 'Cyclic Bad Policy',
          objectName: 'Opportunity',
          nodes: [
            {
              id: 'a',
              region: 'NA',
              allowedFields: ['amount'],
              deniedFields: [],
            },
            {
              id: 'b',
              region: 'EU',
              allowedFields: ['amount'],
              deniedFields: [],
            },
          ],
          edges: [
            { from: 'a', to: 'b' },
            { from: 'b', to: 'a' },
          ],
        },
        'idem-f01-cycle',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('enforces fail-closed auth (401), RBAC (403), cross-tenant isolation (404), and per-tenant [SES-2] degraded fallback', async () => {
    // Unauthenticated spoofed headers -> 401
    await expect(
      controller.list({
        headers: { 'x-tenant-id': 'ws-alpha', 'x-actor-id': 'attacker' },
      }),
    ).rejects.toThrow(UnauthorizedException);

    // Viewer cannot create (403)
    const viewerReq = makeAuthReq('ws-alpha', 'user-viewer-1', ['viewer']);
    await expect(
      controller.create(
        viewerReq,
        {
          policyName: 'Blocked',
          objectName: 'Company',
          nodes: [
            { id: 'n1', region: 'US', allowedFields: ['id'], deniedFields: [] },
          ],
          edges: [],
        },
        'idem-viewer',
      ),
    ).rejects.toThrow(ForbiddenException);

    // Per-tenant degraded mode affects ONLY ws-alpha, not ws-beta
    const alphaReq = makeAuthReq('ws-alpha', 'user-op-1');
    const betaReq = makeAuthReq('ws-beta', 'user-op-2');
    await controller.setDegradedMode(alphaReq, { degraded: true });

    const degradedRes = await controller.create(
      alphaReq,
      {
        policyName: 'Degraded Local RBAC',
        objectName: 'Opportunity',
        nodes: [
          {
            id: 'us',
            region: 'US',
            allowedFields: ['amount'],
            deniedFields: [],
          },
        ],
        edges: [],
      },
      'idem-degraded',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');
    expect(degradedRes.fallback?.degraded_fallback_used).toBe(true);
    expect(degradedRes.fallback?.code).toBe('OWN16_PROVIDER_UNAVAILABLE');

    // Cross-tenant read from ws-beta -> 404 NotFoundException
    await expect(
      controller.getOne(betaReq, degradedRes.record.id),
    ).rejects.toThrow(NotFoundException);

    // ws-beta is NOT degraded
    const betaRes = await controller.create(
      betaReq,
      {
        policyName: 'Beta Normal',
        objectName: 'Opportunity',
        nodes: [
          {
            id: 'apac',
            region: 'APAC',
            allowedFields: ['amount'],
            deniedFields: [],
          },
        ],
        edges: [],
      },
      'idem-beta',
    );
    expect((betaRes.record as R26StateRow).status).toBe('ACTIVE');
    expect(betaRes.fallback).toBeUndefined();
  });

  it('inherits parent denies and rejects parent-only cycles and forged check subjects', async () => {
    const req = makeAuthReq('tenant-inherit', 'user-op-1');
    const nodes = [
      {
        id: 'a',
        region: 'US',
        allowedFields: ['name'],
        deniedFields: ['salary'],
      },
      { id: 'b', parentId: 'a', region: 'TX', allowedFields: ['salary'] },
    ];
    const input = {
      policyName: 'Regional',
      objectName: 'Company',
      nodes,
      evaluateSubject: {
        subjectId: 'rep',
        territoryId: 'b',
        requestedFields: ['name', 'salary'],
      },
    };
    const saved = await controller.create(req, input, 'inherited');
    expect(saved.evaluation).toMatchObject({
      grantedFields: ['name'],
      deniedFields: ['salary'],
    });
    await expect(
      controller.check(req, saved.record.id, input.evaluateSubject),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.update(req, saved.record.id, {
        expectedVersion: 1,
        nodes: [{ ...nodes[0], parentId: 'b' }, nodes[1]],
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
