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
  type R26Batch5CheckpointEntity,
  type R26Batch5UsageLedgerEntity,
  type R26F21PerfBenchmarkRunStateEntity,
  type R26F22CollabCrdtSnapshotStateEntity,
  type R26F23ReportScheduleStateEntity,
  type R26F24DocumentExportJobStateEntity,
  type R26F25ExperimentAssignmentStateEntity,
} from 'src/engine/core-modules/r26-prod/batch5/entities/r26-batch5.entities';
import { R26F24PdfReportExportController } from 'src/engine/core-modules/r26-prod/batch5/f24-pdf-report-export/f24-pdf-report-export.controller';
import { F24_EVENT_TYPE } from 'src/engine/core-modules/r26-prod/batch5/f24-pdf-report-export/f24-pdf-report-export.schema';
import {
  compileBrandedReportDocument,
  R26F24PdfReportExportService,
} from 'src/engine/core-modules/r26-prod/batch5/f24-pdf-report-export/f24-pdf-report-export.service';
import { TypeOrmR26Batch5StateRepository } from 'src/engine/core-modules/r26-prod/batch5/repositories/r26-batch5-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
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
      async (
        criteria: Record<string, unknown>,
        partial: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          const match = Object.entries(criteria).every(
            ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
          );
          if (match) {
            rows[i] = { ...rows[i], ...partial, updatedAt: new Date() } as T;
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const match = Object.entries(criteria).every(
          ([k, v]) => (rows[i] as Record<string, unknown>)[k] === v,
        );
        if (match) {
          rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  };
  return repo as unknown as Repository<T> & {
    save: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
}

describe('R26-F24 R01 Deterministic PDF & Branded Report Export (4-Layer Production)', () => {
  const SECRET = 'f24-pdf-report-export-test-signing-secret-32c!';
  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let f24Repo: ReturnType<
    typeof createMockTypeOrmRepo<R26F24DocumentExportJobStateEntity>
  >;
  let ledgerRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch5UsageLedgerEntity>
  >;
  let ckptRepo: ReturnType<
    typeof createMockTypeOrmRepo<R26Batch5CheckpointEntity>
  >;
  let service: R26F24PdfReportExportService;
  let controller: R26F24PdfReportExportController;

  const makeReq = (
    workspaceId: string,
    sub: string,
    roles: ('viewer' | 'member' | 'operator' | 'admin')[],
  ): R26AuthRequestLike => ({
    headers: {
      authorization: `Bearer ${signR26Token(
        {
          sub,
          workspaceId,
          roles,
          iss: 'rj-twenty-salesforce',
          aud: 'meridian-r26-api',
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        SECRET,
      )}`,
    },
  });

  const baseInput = {
    reportTitle: 'Q4 Revenue Summary',
    templateId: 'executive-summary-v1',
    pageSize: 'A4' as const,
    orientation: 'PORTRAIT' as const,
    maxPages: 10,
    locale: 'en-US',
    slaBudgetMs: 900,
    branding: {
      organizationName: 'Meridian Corp',
      theme: 'MERIDIAN_LIGHT' as const,
      primaryColorHex: '#1E3A8A',
      accentColorHex: '#0F766E',
      fontFamily: 'Inter',
      footerText: 'Confidential',
    },
    sections: [
      {
        id: 'sec-1',
        heading: 'Executive Overview',
        body: 'Strong YoY growth across enterprise accounts.',
        tableRows: [
          { region: 'NA', arr: 1200000 },
          { region: 'EMEA', arr: 850000 },
        ],
      },
    ],
  };

  beforeEach(() => {
    process.env.R26_SIGNING_SECRET = SECRET;
    process.env.R26_ENCRYPTION_KEY = 'f24-encryption-secret-must-be-32-chars!!';
    envService = new R26ProdEnvService();
    authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(async (userId, workspaceId) => ({
          userId,
          workspaceId,
          active: true,
          roles: (userId.startsWith('op-')
            ? ['operator', 'member', 'viewer']
            : userId.startsWith('viewer-')
              ? ['viewer']
              : ['member', 'viewer']) as R26Role[],
        })),
      },
    );

    f24Repo = createMockTypeOrmRepo<R26F24DocumentExportJobStateEntity>();
    ledgerRepo = createMockTypeOrmRepo<R26Batch5UsageLedgerEntity>();
    ckptRepo = createMockTypeOrmRepo<R26Batch5CheckpointEntity>();

    const stateRepo = new TypeOrmR26Batch5StateRepository(
      createMockTypeOrmRepo<R26F21PerfBenchmarkRunStateEntity>(),
      createMockTypeOrmRepo<R26F22CollabCrdtSnapshotStateEntity>(),
      createMockTypeOrmRepo<R26F23ReportScheduleStateEntity>(),
      f24Repo,
      createMockTypeOrmRepo<R26F25ExperimentAssignmentStateEntity>(),
      ledgerRepo,
      ckptRepo,
    );

    service = new R26F24PdfReportExportService(stateRepo, envService);
    controller = new R26F24PdfReportExportController(authGuard, service);
  });

  it('produces byte-identical SHA-256 digests regardless of object key ordering and sets PDF/A-2b manifest', () => {
    const first = compileBrandedReportDocument({
      ...baseInput,
      metadata: { alpha: 1, beta: { x: 'a', y: 'b' } },
      sections: [
        {
          id: 'sec-1',
          heading: 'KPI Table',
          body: 'Summary metrics',
          tableRows: [{ b: 2, a: 1 }],
        },
      ],
    });

    const second = compileBrandedReportDocument({
      ...baseInput,
      metadata: { beta: { y: 'b', x: 'a' }, alpha: 1 },
      sections: [
        {
          id: 'sec-1',
          heading: 'KPI Table',
          body: 'Summary metrics',
          tableRows: [{ a: 1, b: 2 }],
        },
      ],
    });

    expect(first.astDigestSha256).toHaveLength(64);
    expect(first.astDigestSha256).toBe(second.astDigestSha256);
    expect(first.pdfManifestSha256).toBe(second.pdfManifestSha256);
    expect(first.html).toBe(second.html);
    expect(first.pdfADescriptor).toMatchObject({
      conformance: 'PDF/A-2b',
      colorProfile: 'sRGB',
      pdfVersion: '1.7',
      taggedPdf: true,
    });
  });

  it('escapes XSS payloads (<script>, event handlers, entities) and rejects unsafe logo URLs', () => {
    const compiled = compileBrandedReportDocument({
      ...baseInput,
      reportTitle: 'Report <script>alert("xss")</script> & More',
      branding: {
        ...baseInput.branding,
        logoUrl: 'javascript:alert(1)',
        footerText: `<img src=x onerror="alert('bad')" />`,
      },
      sections: [
        {
          id: 'xss-1',
          heading: `Heading 'quoted' & <tag>`,
          body: `<script>evil()</script> <a onclick="steal()">click</a>`,
          tableRows: [{ col: `<svg onload="boom()">` }],
        },
      ],
    });

    expect(compiled.html).not.toContain('<script>');
    expect(compiled.html).not.toContain('javascript:');
    expect(compiled.html).not.toContain('<img src=x');
    expect(compiled.html).not.toContain('<svg onload');
    expect(compiled.html).toContain(
      '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;',
    );
    expect(compiled.html).toContain('&amp;');
    expect(compiled.html).toContain('&#39;quoted&#39;');
  });

  it('rejects page budget overflow with 400 PAGE_BUDGET_EXCEEDED', () => {
    let thrown: unknown;
    try {
      compileBrandedReportDocument({
        ...baseInput,
        maxPages: 1,
        sections: [
          {
            id: 'huge-1',
            heading: 'Oversized Section',
            body: 'Dense data',
            estimatedHeightPx: 4000,
          },
        ],
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(BadRequestException);
    expect((thrown as BadRequestException).getResponse()).toMatchObject({
      code: 'PAGE_BUDGET_EXCEEDED',
    });
  });

  it('supports full CRUD, idempotency replay, optimistic locking 409, SSE stream, and immutable ledger on delete', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const opReq = makeReq('tenant-a', 'op-1', ['operator']);

    const created = await controller.create(
      memberReq,
      baseInput,
      'idem-f24-001',
    );
    expect(created.replayed).toBe(false);
    expect(created.cloudEvent.type).toBe(F24_EVENT_TYPE);
    expect(created.pdfADescriptor.conformance).toBe('PDF/A-2b');
    expect(created.slaMet).toBe(true);
    expect(f24Repo.save).toHaveBeenCalled();

    const replay = await controller.create(
      memberReq,
      baseInput,
      'idem-f24-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      reportTitle: 'Q4 Revenue Summary - Revised',
      exportStage: 'PUBLISHED',
    });
    expect(updated.record.version).toBe(2);
    expect(updated.astDigestSha256).not.toBe(created.astDigestSha256);

    await expect(
      controller.update(memberReq, created.record.id, {
        expectedVersion: 1,
        reportTitle: 'Stale Version Write',
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('REPORT_PUBLISHED');

    const usageBefore = await controller.usage(memberReq);
    const deleted = await controller.remove(opReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    const usageAfter = await controller.usage(memberReq);
    expect(usageAfter.totalUnits).toBe(usageBefore.totalUnits);
  });

  it('enforces 401/403/400, cross-tenant 404, and handles degraded-mode SES-2 fallback', async () => {
    const memberReq = makeReq('tenant-a', 'member-1', ['member']);
    const viewerReq = makeReq('tenant-a', 'viewer-1', ['viewer']);
    const opReq = makeReq('tenant-a', 'op-1', ['operator']);
    const otherTenantReq = makeReq('tenant-b', 'member-2', ['member']);

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(controller.create(viewerReq, baseInput)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      controller.create(memberReq, { reportTitle: 'X' }),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(opReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      baseInput,
      'idem-f24-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.degradedFallback?.degraded_fallback_used).toBe(true);

    await expect(
      controller.getOne(otherTenantReq, degraded.record.id),
    ).rejects.toThrow(NotFoundException);
    await expect(
      controller.stream(otherTenantReq, degraded.record.id),
    ).rejects.toThrow(NotFoundException);
  });
});
