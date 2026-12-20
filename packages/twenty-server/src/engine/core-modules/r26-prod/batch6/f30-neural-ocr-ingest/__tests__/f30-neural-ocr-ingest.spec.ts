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
import { R26F30NeuralOcrIngestController } from 'src/engine/core-modules/r26-prod/batch6/f30-neural-ocr-ingest/f30-neural-ocr-ingest.controller';
import {
  R26F30NeuralOcrIngestService,
  routeOcrEngineByConfidence,
  serializeMarkdownTables,
  validateNormalizedBoundingBoxes,
} from 'src/engine/core-modules/r26-prod/batch6/f30-neural-ocr-ingest/f30-neural-ocr-ingest.service';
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

const SIGNING_SECRET = 'r26-f30-test-signing-secret-min-32-chars!!';

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = 'r26-f30-test-encryption-key-min-32-chars!!';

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

  const service = new R26F30NeuralOcrIngestService(stateRepo, envService);
  const controller = new R26F30NeuralOcrIngestController(authGuard, service);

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

  return { controller, issueBearer, cleanup };
}

describe('R26-F30 Neural OCR & Attachment Ingestion', () => {
  it('routes OCR tiers by confidence, validates normalized bounding boxes, and escapes Markdown tables', () => {
    expect(routeOcrEngineByConfidence(0.95, false)).toBe('tesseract-cpu-fast');
    expect(routeOcrEngineByConfidence(0.95, true)).toBe('surya-paddle-layout');
    expect(routeOcrEngineByConfidence(0.82, false)).toBe('surya-paddle-layout');
    expect(routeOcrEngineByConfidence(0.61, false)).toBe('minicpm-v-vision');

    expect(() =>
      validateNormalizedBoundingBoxes([
        {
          page: 1,
          text: 'Overflow',
          confidence: 0.9,
          x: 0.8,
          y: 0.2,
          width: 0.35,
          height: 0.1,
        },
      ]),
    ).toThrow(BadRequestException);

    const md = serializeMarkdownTables([
      {
        page: 1,
        title: 'Invoice | Q4',
        headers: ['Item', 'Amount'],
        rows: [['Enterprise | Seat', '$48,000']],
      },
    ]);
    expect(md[0]).toContain('### Invoice \\| Q4');
    expect(md[0]).toContain('Enterprise \\| Seat');
  });

  it('supports idempotent OCR ingestion, optimistic locking 409, SSE stream, cross-tenant 404, and immutable ledger on delete', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const body = {
        attachmentName: 'signed-order-form.pdf',
        mimeType: 'application/pdf',
        pageCount: 2,
        attachmentContentBase64: 'JVBERi0xLjQKJSB0ZXN0IHBkZg==',
        words: [
          {
            page: 1,
            text: 'ACME',
            confidence: 0.96,
            x: 0.1,
            y: 0.1,
            width: 0.15,
            height: 0.04,
          },
          {
            page: 2,
            text: 'TOTAL',
            confidence: 0.94,
            x: 0.1,
            y: 0.5,
            width: 0.12,
            height: 0.04,
          },
        ],
        tables: [
          {
            page: 1,
            headers: ['SKU', 'ARR'],
            rows: [['PRO-100', '120000']],
          },
        ],
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f30-001',
        body,
      );
      expect(created.replayed).toBe(false);
      expect(created.pipeline.selectedEngine).toBe('surya-paddle-layout');
      expect(created.pipeline.cpuFastPathSlaMet).toBe(true);

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f30-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);

      const updated = await controller.update(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
        { expectedVersion: 1, reviewStatus: 'VERIFIED' },
      );
      expect(updated.record.version).toBe(2);

      await expect(
        controller.update(
          { headers: { authorization: `Bearer ${tokenA}` } },
          created.record.id,
          { expectedVersion: 1, reviewStatus: 'REJECTED' },
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      const sse = await controller.stream(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
      );
      expect(sse).toContain(
        'com.meridian.r26.r34_neural_ocr_r43_attachment_ingestion.v1',
      );
      expect(sse).toContain('VERIFIED');

      await expect(
        controller.getOne(
          { headers: { authorization: `Bearer ${tokenB}` } },
          created.record.id,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);

      const deleted = await controller.remove(
        { headers: { authorization: `Bearer ${opTokenA}` } },
        created.record.id,
      );
      expect(deleted.deleted).toBe(true);
      expect(deleted.checkpointsRemoved).toBe(2);

      const usage = await controller.usage({
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(usage.totalUnits).toBe(3); // 2 pages on create + 1 on update; delete never refunds
      expect(usage.totalEvents).toBe(3);
    } finally {
      cleanup();
    }
  });

  it('enforces 401/403 and forces Tesseract CPU fast-path under SES-2 degraded mode', async () => {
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
          'idem-f30-403',
          {},
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f30-deg',
        {
          attachmentName: 'blurry-scan.png',
          mimeType: 'image/png',
          pageCount: 1,
          attachmentContentBase64: 'iVBORw0KGgoAAAANSUhEUg==',
          words: [
            {
              page: 1,
              text: 'Blurry',
              confidence: 0.55,
              x: 0.1,
              y: 0.1,
              width: 0.2,
              height: 0.05,
            },
          ],
        },
      );
      expect(degradedRes.record.status).toBe('DEGRADED');
      expect(degradedRes.pipeline.selectedEngine).toBe('tesseract-cpu-fast');
      expect(degradedRes.fallback?.degraded_fallback_used).toBe(true);
    } finally {
      cleanup();
    }
  });
});
