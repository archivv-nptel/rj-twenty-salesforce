import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import {
  R26Batch9CheckpointEntity,
  R26Batch9UsageLedgerEntity,
  R26F41PolymorphicObjectRollupStateEntity,
  R26F42FormulaDagFieldStateEntity,
  R26F43BitemporalRecordHistoryStateEntity,
  R26F44SandboxSchemaPromotionStateEntity,
  R26F45HierarchicalForecastStateEntity,
} from 'src/engine/core-modules/r26-prod/batch9/entities/r26-batch9.entities';
import { TypeOrmR26Batch9StateRepository } from 'src/engine/core-modules/r26-prod/batch9/repositories/r26-batch9-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26MembershipLookupPort,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

import { R26F42VisualFormulaDagController } from '../f42-visual-formula-dag.controller';
import {
  F42_EVAL_SLA_MS,
  F42_EVENT_TYPE,
  F42_FEATURE_CODE,
} from '../f42-visual-formula-dag.schema';
import {
  R26F42VisualFormulaDagService,
  validateFormulaDependencyDag,
  type F42CompiledFormulaDagPayload,
} from '../f42-visual-formula-dag.service';

const TEST_SECRET = '0123456789abcdef0123456789abcdef-f42-secret';

function createInMemoryRepo<T extends { id?: string }>(
  prefix: string,
): Repository<T> {
  const rows: T[] = [];
  let seq = 1;

  const matchesWhere = (row: T, where: Record<string, unknown>): boolean => {
    for (const [k, v] of Object.entries(where)) {
      if ((row as Record<string, unknown>)[k] !== v) {
        return false;
      }
    }
    return true;
  };

  return {
    create: (data: Partial<T>): T =>
      Object.assign({}, data, {
        createdAt: new Date(),
        updatedAt: new Date(),
      }) as unknown as T,
    save: async (entity: T): Promise<T> => {
      if (!entity.id) {
        entity.id = `${prefix}-${seq++}`;
      }
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = Object.assign({}, entity);
        return rows[idx];
      }
      rows.push(Object.assign({}, entity));
      return rows[rows.length - 1];
    },
    findOne: async (options: {
      where: Record<string, unknown>;
    }): Promise<T | null> => {
      const found = rows.find((r) => matchesWhere(r, options.where));
      return found ? Object.assign({}, found) : null;
    },
    find: async (options?: {
      where?: Record<string, unknown>;
      take?: number;
    }): Promise<T[]> => {
      const filtered = options?.where
        ? rows.filter((r) => matchesWhere(r, options.where!))
        : rows.slice();
      return options?.take ? filtered.slice(0, options.take) : filtered;
    },
    update: async (
      where: Record<string, unknown>,
      patch: Partial<T>,
    ): Promise<{ affected: number }> => {
      let affected = 0;
      for (let i = 0; i < rows.length; i++) {
        if (matchesWhere(rows[i], where)) {
          rows[i] = Object.assign({}, rows[i], patch, {
            updatedAt: new Date(),
          });
          affected += 1;
        }
      }
      return { affected };
    },
    delete: async (
      where: Record<string, unknown>,
    ): Promise<{ affected: number }> => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matchesWhere(rows[i], where)) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    },
  } as unknown as Repository<T>;
}

function buildTestHarness(roles: readonly R26Role[] = ['operator']) {
  const f41Repo =
    createInMemoryRepo<R26F41PolymorphicObjectRollupStateEntity>('f41');
  const f42Repo = createInMemoryRepo<R26F42FormulaDagFieldStateEntity>('f42');
  const f43Repo =
    createInMemoryRepo<R26F43BitemporalRecordHistoryStateEntity>('f43');
  const f44Repo =
    createInMemoryRepo<R26F44SandboxSchemaPromotionStateEntity>('f44');
  const f45Repo =
    createInMemoryRepo<R26F45HierarchicalForecastStateEntity>('f45');
  const ledgerRepo = createInMemoryRepo<R26Batch9UsageLedgerEntity>('ledger');
  const checkpointRepo = createInMemoryRepo<R26Batch9CheckpointEntity>('ckpt');

  const repo = new TypeOrmR26Batch9StateRepository(
    f41Repo,
    f42Repo,
    f43Repo,
    f44Repo,
    f45Repo,
    ledgerRepo,
    checkpointRepo,
  );

  const envService = new R26ProdEnvService({
    get: (key: string) => {
      if (key === 'R26_SIGNING_SECRET' || key === 'APP_SECRET') {
        return TEST_SECRET;
      }
      return undefined;
    },
  });

  const membershipLookup: R26MembershipLookupPort = {
    findActiveMembership: async (userId: string, workspaceId: string) => ({
      userId,
      workspaceId,
      roles,
      active: true,
    }),
  };

  const authGuard = new R26ProdAuthGuard(
    envService,
    undefined,
    membershipLookup,
  );
  const service = new R26F42VisualFormulaDagService(repo, envService);
  const controller = new R26F42VisualFormulaDagController(service, authGuard);

  const makeAuthReq = (tenantId: string, userId = 'user-1') => {
    const token = signR26Token(
      {
        sub: userId,
        workspaceId: tenantId,
        roles: [...roles],
        iss: 'rj-twenty-salesforce',
        aud: 'meridian-r26-api',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      TEST_SECRET,
    );
    return {
      headers: {
        authorization: `Bearer ${token}`,
      },
    };
  };

  return { controller, service, repo, makeAuthReq };
}

describe('R26-F42 Visual Formula Fields & Dependency DAG Engine', () => {
  it('computes deterministic topological order via Kahn algorithm', () => {
    const result = validateFormulaDependencyDag([
      {
        fieldName: 'grandTotal',
        expression: 'subtotal + tax',
        dependencies: ['subtotal', 'tax'],
        returnType: 'CURRENCY',
      },
      {
        fieldName: 'tax',
        expression: 'subtotal * 0.18',
        dependencies: ['subtotal'],
        returnType: 'CURRENCY',
      },
      {
        fieldName: 'subtotal',
        expression: 'qty * unitPrice',
        dependencies: [],
        returnType: 'NUMBER',
      },
    ]);

    expect(result.cycleCount).toBe(0);
    expect(result.edgeCount).toBe(3);
    expect(result.topologicalOrder).toEqual(['subtotal', 'tax', 'grandTotal']);
  });

  it('rejects self-cycles and circular dependencies with BadRequestException', () => {
    expect(() =>
      validateFormulaDependencyDag([
        {
          fieldName: 'selfLoop',
          expression: 'selfLoop + 1',
          dependencies: ['selfLoop'],
          returnType: 'NUMBER',
        },
      ]),
    ).toThrow(BadRequestException);

    expect(() =>
      validateFormulaDependencyDag([
        {
          fieldName: 'fieldA',
          expression: 'fieldB + 1',
          dependencies: ['fieldB'],
          returnType: 'NUMBER',
        },
        {
          fieldName: 'fieldB',
          expression: 'fieldA + 1',
          dependencies: ['fieldA'],
          returnType: 'NUMBER',
        },
      ]),
    ).toThrow(BadRequestException);
  });

  it('rejects dangerous expression tokens with BadRequestException', () => {
    expect(() =>
      validateFormulaDependencyDag([
        {
          fieldName: 'unsafeField',
          expression: 'eval("process.exit(1)")',
          dependencies: [],
          returnType: 'TEXT',
        },
      ]),
    ).toThrow(BadRequestException);
  });

  it('handles idempotent create, optimistic update, SSE stream, usage ledger, and cascading delete', async () => {
    const { controller, makeAuthReq } = buildTestHarness(['operator']);
    const req = makeAuthReq('tenant-alpha');

    const payload = {
      objectApiName: 'Invoice',
      fields: [
        {
          fieldName: 'subtotal',
          expression: 'amount * quantity',
          dependencies: [],
          returnType: 'CURRENCY',
        },
        {
          fieldName: 'totalWithTax',
          expression: 'subtotal * 1.1',
          dependencies: ['subtotal'],
          returnType: 'CURRENCY',
        },
      ],
      sampleBindings: { amount: 100, quantity: 2 },
      measuredEvalMs: 3.2,
      slaEvalMs: F42_EVAL_SLA_MS,
    };

    const created = await controller.create(req, 'idem-f42-0001', payload);
    expect('record' in created).toBe(true);
    if (!('record' in created)) {
      throw new Error('Expected standard response');
    }
    expect(created.featureCode).toBe(F42_FEATURE_CODE);
    expect(created.replayed).toBe(false);
    expect(created.cloudEvent.type).toBe(F42_EVENT_TYPE);
    const compiled = created.record
      .payloadJson as unknown as F42CompiledFormulaDagPayload;
    expect(compiled.topologicalOrder).toEqual(['subtotal', 'totalWithTax']);
    expect(compiled.compiledGraphDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(compiled.attestationSignature).toMatch(/^[a-f0-9]{64}$/);
    expect(compiled.slaBreached).toBe(false);

    const replayed = await controller.create(req, 'idem-f42-0001', payload);
    expect('record' in replayed).toBe(true);
    if ('record' in replayed) {
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);
    }

    const sse = await controller.streamById(req, created.record.id);
    expect(sse).toContain('event: DAG_COMPILED');
    expect(sse).toContain('event: state');

    const updated = await controller.update(req, created.record.id, {
      expectedVersion: 1,
      measuredEvalMs: 4.1,
    });
    expect(updated.record.version).toBe(2);

    await expect(
      controller.update(req, created.record.id, {
        expectedVersion: 1,
        measuredEvalMs: 5.0,
      }),
    ).rejects.toThrow(ConflictException);

    const usageBeforeDelete = await controller.getUsage(req);
    expect(usageBeforeDelete.totalUnits).toBe(3);

    const deleted = await controller.remove(req, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usageAfterDelete = await controller.getUsage(req);
    expect(usageAfterDelete.totalUnits).toBe(3);
  });

  it('returns SES-2 degraded fallback envelope when tenant degraded mode is enabled', async () => {
    const { controller, makeAuthReq } = buildTestHarness(['operator']);
    const req = makeAuthReq('tenant-degraded');

    const toggled = await controller.setDegradedMode(req, { degraded: true });
    expect(toggled.degraded).toBe(true);

    const res = await controller.create(req, 'idem-f42-deg1', {
      objectApiName: 'Quote',
      fields: [
        {
          fieldName: 'netPrice',
          expression: 'listPrice - discount',
          dependencies: [],
          returnType: 'CURRENCY',
        },
      ],
    });

    expect('fallback' in res && res.fallback?.degraded_fallback_used).toBe(
      true,
    );
  });

  it('enforces RBAC by rejecting viewer role on mutating create route', async () => {
    const { controller, makeAuthReq } = buildTestHarness(['viewer']);
    const req = makeAuthReq('tenant-viewer');

    await expect(
      controller.create(req, 'idem-f42-view', {
        objectApiName: 'Lead',
        fields: [
          {
            fieldName: 'score',
            expression: 'signals * 2',
            dependencies: [],
            returnType: 'NUMBER',
          },
        ],
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});
