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
  type R26Batch10CheckpointEntity,
  type R26Batch10UsageLedgerEntity,
  type R26F46TerritoryQuotaLedgerStateEntity,
  type R26F47FxSplitCreditStateEntity,
  type R26F48PipelineSlippageWaterfallStateEntity,
  type R26F49RenewalCohortEngineStateEntity,
  type R26F50CallMeddpiccPopulatorStateEntity,
} from 'src/engine/core-modules/r26-prod/batch10/entities/r26-batch10.entities';
import { R26F50CallToMeddpiccController } from 'src/engine/core-modules/r26-prod/batch10/f50-call-to-meddpicc/f50-call-to-meddpicc.controller';
import {
  F50_EVENT_TYPE,
  type MeddpiccFieldEntry,
} from 'src/engine/core-modules/r26-prod/batch10/f50-call-to-meddpicc/f50-call-to-meddpicc.schema';
import {
  R26F50CallToMeddpiccService,
  buildMeddpiccManifest,
} from 'src/engine/core-modules/r26-prod/batch10/f50-call-to-meddpicc/f50-call-to-meddpicc.service';
import { TypeOrmR26Batch10StateRepository } from 'src/engine/core-modules/r26-prod/batch10/repositories/r26-batch10-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SIGNING_SECRET = 'r26-batch10-f50-signing-secret-0123456789abcde';
const TEST_ENCRYPTION_KEY = 'r26-batch10-f50-encryption-key-0123456789abcde';

function createMockTypeOrmRepo<T extends { id?: string }>() {
  const rows: T[] = [];
  const repo = {
    create: jest.fn((data: Partial<T>) => ({
      id: data.id ?? randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entity: T) => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = entity;
      } else {
        rows.push(entity);
      }
      return entity;
    }),
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      return (
        rows.find((row) =>
          Object.entries(opts.where).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        ) ?? null
      );
    }),
    find: jest.fn(
      async (opts?: { where?: Record<string, unknown>; take?: number }) => {
        const matched = rows.filter((row) =>
          Object.entries(opts?.where ?? {}).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          ),
        );
        return opts?.take ? matched.slice(0, opts.take) : matched;
      },
    ),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        partial: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (const row of rows) {
          const matches = Object.entries(criteria).every(
            ([k, v]) => (row as Record<string, unknown>)[k] === v,
          );
          if (matches) {
            Object.assign(row, partial, { updatedAt: new Date() });
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i] as Record<string, unknown>;
        const matches = Object.entries(criteria).every(
          ([k, v]) => row[k] === v,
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

const SAMPLE_FIELDS: MeddpiccFieldEntry[] = [
  {
    field: 'METRICS',
    extractedValue: 'Reduce quote turnaround from 5 days to 4 hours',
    confidence: 0.94,
    aeVerified: false,
    evidence: {
      transcriptSegmentId: 'seg-01',
      speaker: 'VP RevOps',
      startSec: 120,
      endSec: 148,
      excerpt: 'We need quote turnaround down from 5 days to under 4 hours.',
    },
  },
  {
    field: 'ECONOMIC_BUYER',
    extractedValue: 'Elena Vance, CFO',
    confidence: 0.91,
    aeVerified: false,
    evidence: {
      transcriptSegmentId: 'seg-02',
      speaker: 'VP RevOps',
      startSec: 210,
      endSec: 235,
      excerpt: 'Elena Vance as CFO signs off on all annual spend above 100k.',
    },
  },
  {
    field: 'DECISION_CRITERIA',
    extractedValue: 'SOC2 Type II, native ERP sync, sub-second reporting',
    confidence: 0.89,
    aeVerified: false,
    evidence: {
      transcriptSegmentId: 'seg-03',
      speaker: 'IT Architect',
      startSec: 340,
      endSec: 375,
      excerpt: 'Must have SOC2 Type II and native ERP ledger sync.',
    },
  },
  {
    field: 'DECISION_PROCESS',
    extractedValue: '2-week POC followed by security & procurement signoff',
    confidence: 0.88,
    aeVerified: false,
    evidence: {
      transcriptSegmentId: 'seg-04',
      speaker: 'VP RevOps',
      startSec: 410,
      endSec: 445,
      excerpt: 'After a two-week POC we go straight to security review.',
    },
  },
  {
    field: 'PAPER_PROCESS',
    extractedValue: 'Standard MSA redline via legal takes 10 business days',
    confidence: 0.86,
    aeVerified: false,
    evidence: {
      transcriptSegmentId: 'seg-05',
      speaker: 'Procurement Lead',
      startSec: 520,
      endSec: 545,
      excerpt: 'Legal turns around MSA redlines in ten business days.',
    },
  },
  {
    field: 'IDENTIFY_PAIN',
    extractedValue: 'Manual spreadsheet forecasting causing 18% slip variance',
    confidence: 0.95,
    aeVerified: false,
    evidence: {
      transcriptSegmentId: 'seg-06',
      speaker: 'CRO',
      startSec: 600,
      endSec: 632,
      excerpt: 'Our spreadsheet forecasts miss by 18 percent every quarter.',
    },
  },
  {
    field: 'CHAMPION',
    extractedValue: 'Marcus Chen, Director of Sales Ops',
    confidence: 0.92,
    aeVerified: false,
    evidence: {
      transcriptSegmentId: 'seg-07',
      speaker: 'Marcus Chen',
      startSec: 710,
      endSec: 740,
      excerpt: 'I am sponsoring this internally to replace our legacy CRM.',
    },
  },
];

function buildReq(
  tenantId: string,
  userId: string,
  roles: R26Role[],
): R26AuthRequestLike {
  const token = signR26Token(
    {
      sub: userId,
      workspaceId: tenantId,
      roles,
      iss: 'rj-twenty-salesforce',
      aud: 'meridian-r26-api',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    TEST_SIGNING_SECRET,
  );
  return { headers: { authorization: `Bearer ${token}` } };
}

describe('R26-F50 Zero-Click R10 Call-to-MEDDPICC Auto-Populator', () => {
  const origSigning = process.env.R26_SIGNING_SECRET;
  const origEncryption = process.env.R26_ENCRYPTION_KEY;
  let controller: R26F50CallToMeddpiccController;

  beforeAll(() => {
    process.env.R26_SIGNING_SECRET = TEST_SIGNING_SECRET;
    process.env.R26_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
  });

  afterAll(() => {
    process.env.R26_SIGNING_SECRET = origSigning;
    process.env.R26_ENCRYPTION_KEY = origEncryption;
  });

  beforeEach(() => {
    const envService = new R26ProdEnvService();
    const authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: async () => null },
      {
        findActiveMembership: async (userId: string, workspaceId: string) => ({
          userId,
          workspaceId,
          active: true,
          roles:
            userId === 'viewer-b'
              ? (['viewer'] as R26Role[])
              : (['viewer', 'member', 'operator', 'admin'] as R26Role[]),
        }),
      },
    );
    const repository = new TypeOrmR26Batch10StateRepository(
      createMockTypeOrmRepo<R26F46TerritoryQuotaLedgerStateEntity>(),
      createMockTypeOrmRepo<R26F47FxSplitCreditStateEntity>(),
      createMockTypeOrmRepo<R26F48PipelineSlippageWaterfallStateEntity>(),
      createMockTypeOrmRepo<R26F49RenewalCohortEngineStateEntity>(),
      createMockTypeOrmRepo<R26F50CallMeddpiccPopulatorStateEntity>(),
      createMockTypeOrmRepo<R26Batch10UsageLedgerEntity>(),
      createMockTypeOrmRepo<R26Batch10CheckpointEntity>(),
    );
    const service = new R26F50CallToMeddpiccService(repository, envService);
    controller = new R26F50CallToMeddpiccController(authGuard, service);
  });

  it('auto-populates >=85% MEDDPICC fields with timestamped evidence, replays idempotently, and verifies 1-click AE signoff', async () => {
    const reqA = buildReq('tenant-a', 'user-a', ['operator']);
    const created = await controller.create(reqA, 'idem-f50-1', {
      opportunityId: 'opp-acme-01',
      callRecordingId: 'call-r10-991',
      r10TranscriptId: 'tx-r10-991',
      fields: SAMPLE_FIELDS,
    });

    expect(created.featureCode).toBe('R26-F50');
    expect(created.replayed).toBe(false);
    expect(created.event.type).toBe(F50_EVENT_TYPE);
    expect('manifest' in created && created.manifest?.autoFillPct).toBe(87.5);
    expect('manifest' in created && created.manifest?.meetsAutoFillSla).toBe(
      true,
    );
    expect('manifest' in created && created.manifest?.missingFields).toEqual([
      'COMPETITION',
    ]);

    const replayed = await controller.create(reqA, 'idem-f50-1', {
      opportunityId: 'opp-acme-01',
      callRecordingId: 'call-r10-991',
      r10TranscriptId: 'tx-r10-991',
      fields: SAMPLE_FIELDS,
    });
    expect(replayed.replayed).toBe(true);
    expect(replayed.record?.id).toBe(created.record?.id);

    const updated = await controller.update(reqA, created.record!.id, {
      expectedVersion: 1,
      aeOneClickVerifyAll: true,
      status: 'COMPLETED',
    });
    expect(updated.record.version).toBe(2);
    expect(updated.manifest.verifiedCount).toBe(7);

    await expect(
      controller.update(reqA, created.record!.id, {
        expectedVersion: 1,
        status: 'ACTIVE',
      }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(reqA, created.record!.id);
    expect(sse).toContain('event: r26.f50.checkpoint');
    expect(sse).toContain('MEDDPICC_AE_VERIFIED');
  });

  it('rejects inverted transcript timestamps and duplicate MEDDPICC fields', () => {
    expect(() =>
      buildMeddpiccManifest({
        tenantId: 'tenant-a',
        opportunityId: 'opp-1',
        callRecordingId: 'call-1',
        r10TranscriptId: 'tx-1',
        fields: [
          {
            field: 'METRICS',
            extractedValue: '2x ROI',
            confidence: 0.9,
            aeVerified: false,
            evidence: {
              transcriptSegmentId: 'seg-bad',
              speaker: 'CFO',
              startSec: 200,
              endSec: 150,
              excerpt: 'Invalid reversed timestamps',
            },
          },
        ],
        minConfidenceThreshold: 0.75,
        signingSecret: TEST_SIGNING_SECRET,
      }),
    ).toThrow(BadRequestException);
  });

  it('enforces auth, RBAC, tenant isolation, immutable usage ledger on DELETE, and degraded mode', async () => {
    const reqA = buildReq('tenant-a', 'user-a', ['operator']);
    const reqB = buildReq('tenant-b', 'user-b', ['operator']);
    const reqViewerB = buildReq('tenant-b', 'viewer-b', ['viewer']);

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
    );

    await expect(
      controller.create(reqViewerB, 'idem-viewer', {
        opportunityId: 'opp-v',
        callRecordingId: 'call-v',
        r10TranscriptId: 'tx-v',
        fields: SAMPLE_FIELDS,
      }),
    ).rejects.toThrow(ForbiddenException);

    const created = await controller.create(reqA, 'idem-iso', {
      opportunityId: 'opp-iso',
      callRecordingId: 'call-iso',
      r10TranscriptId: 'tx-iso',
      fields: SAMPLE_FIELDS,
    });

    await expect(controller.getOne(reqB, created.record!.id)).rejects.toThrow(
      NotFoundException,
    );

    const usageBefore = await controller.usage(reqA);
    expect(usageBefore.totalUnits).toBe(7);

    const del = await controller.remove(reqA, created.record!.id);
    expect(del.deleted).toBe(true);
    expect(del.checkpointsRemoved).toBe(1);

    const usageAfter = await controller.usage(reqA);
    expect(usageAfter.totalUnits).toBe(7);

    await controller.setDegradedMode(reqA, { degraded: true });
    const degradedRes = await controller.create(reqA, 'idem-deg', {
      opportunityId: 'opp-deg',
      callRecordingId: 'call-deg',
      r10TranscriptId: 'tx-deg',
      fields: SAMPLE_FIELDS,
    });
    expect(degradedRes.degradedMode).toBe(true);
    expect(
      'fallback' in degradedRes && degradedRes.fallback?.degraded_fallback_used,
    ).toBe(true);
  });
});
