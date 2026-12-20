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
import { R26F29VoiceTtsCommandController } from 'src/engine/core-modules/r26-prod/batch6/f29-voice-tts-command/f29-voice-tts-command.controller';
import {
  F29_EVENT_TYPE,
  F29_TTFA_SLA_MS,
} from 'src/engine/core-modules/r26-prod/batch6/f29-voice-tts-command/f29-voice-tts-command.schema';
import {
  R26F29VoiceTtsCommandService,
  parseVoiceCommandIntent,
  planStreamingAudioChunks,
  segmentVadFrames,
} from 'src/engine/core-modules/r26-prod/batch6/f29-voice-tts-command/f29-voice-tts-command.service';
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

const SIGNING_SECRET = 'r26-f29-test-signing-secret-min-32-chars!!';

function createTestHarness() {
  const prevSecret = process.env.R26_SIGNING_SECRET;
  const prevEnc = process.env.R26_ENCRYPTION_KEY;
  process.env.R26_SIGNING_SECRET = SIGNING_SECRET;
  process.env.R26_ENCRYPTION_KEY = 'r26-f29-test-encryption-key-min-32-chars!!';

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

  const service = new R26F29VoiceTtsCommandService(stateRepo, envService);
  const controller = new R26F29VoiceTtsCommandController(authGuard, service);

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

describe('R26-F29 Multilingual TTS & Voice Command Mode', () => {
  it('segments Silero-style VAD frames with hangover bridging and minSpeechMs filtering', () => {
    const probs = [
      0.05, 0.1, 0.62, 0.88, 0.74, 0.2, 0.15, 0.69, 0.91, 0.1, 0.08, 0.04, 0.02,
      0.03, 0.8, 0.1, 0.05, 0.02, 0.6, 0.85, 0.92, 0.78, 0.7, 0.65,
    ];
    const segments = segmentVadFrames(probs, 30, 0.5, 60, 120);
    expect(segments).toEqual([
      { startMs: 60, endMs: 270, peakProb: 0.91 },
      { startMs: 540, endMs: 720, peakProb: 0.92 },
    ]);
    expect(segmentVadFrames([], 30, 0.5, 60, 120)).toEqual([]);
  });

  it('plans deterministic streaming PCM/Opus chunks with SHA-256 hashes within <220ms TTFA SLA', () => {
    const sampleText =
      'Hello from Meridian CRM. Your quarterly renewal for Acme Corporation is scheduled for Friday morning. Please review the updated proposal before the executive call.';
    const opusPlan1 = planStreamingAudioChunks(
      sampleText,
      'en-US',
      'opus_24k',
      70,
      F29_TTFA_SLA_MS,
    );
    const opusPlan2 = planStreamingAudioChunks(
      sampleText,
      'en-US',
      'opus_24k',
      70,
      F29_TTFA_SLA_MS,
    );
    const pcmPlan = planStreamingAudioChunks(
      sampleText,
      'en-US',
      'pcm_24k',
      70,
      F29_TTFA_SLA_MS,
    );

    expect(opusPlan1.totalChunks).toBeGreaterThanOrEqual(2);
    expect(opusPlan1.slaMet).toBe(true);
    expect(opusPlan1.ttfaMs).toBeLessThan(F29_TTFA_SLA_MS);
    expect(opusPlan1.chunks.map((c) => c.sha256)).toEqual(
      opusPlan2.chunks.map((c) => c.sha256),
    );
    expect(pcmPlan.totalEstimatedBytes).toBeGreaterThan(
      opusPlan1.totalEstimatedBytes,
    );
    expect(() =>
      planStreamingAudioChunks('   ', 'en-US', 'opus_24k', 70),
    ).toThrow(BadRequestException);
  });

  it('parses multilingual voice command intents and extracts CRM entities', () => {
    const task = parseVoiceCommandIntent(
      'Create a task to follow up with Acme Corp tomorrow',
      'en-US',
    );
    expect(task.intent).toBe('create_task');
    expect(task.confidence).toBeGreaterThan(0.9);
    expect(task.entities.duePhrase).toBe('tomorrow');

    const call = parseVoiceCommandIntent(
      'Log a call with Priya Sharma about annual pricing',
      'en-IN',
    );
    expect(call.intent).toBe('log_call');
    expect(call.entities.contact).toBe('Priya Sharma');
    expect(call.entities.notes).toBe('annual pricing');

    const stage = parseVoiceCommandIntent(
      'Update stage to Negotiation for GlobalTech Expansion',
      'en-US',
    );
    expect(stage.intent).toBe('update_stage');
    expect(stage.entities.stage).toBe('Negotiation');
    expect(stage.entities.deal).toBe('GlobalTech Expansion');

    const summary = parseVoiceCommandIntent(
      'Summarize account Northwind Traders',
      'en-US',
    );
    expect(summary.intent).toBe('summarize_account');
    expect(summary.entities.account).toBe('Northwind Traders');

    const unknown = parseVoiceCommandIntent('Play some jazz music', 'en-US');
    expect(unknown.intent).toBe('unknown');
    expect(unknown.confidence).toBeLessThan(0.5);
  });

  it('supports idempotent CRUD, optimistic locking 409, SSE stream, cross-tenant 404, and immutable ledger on delete', async () => {
    const { controller, issueBearer, cleanup } = createTestHarness();
    try {
      const tokenA = issueBearer('tenant-a', 'member-1', ['member']);
      const opTokenA = issueBearer('tenant-a', 'operator-1', ['operator']);
      const tokenB = issueBearer('tenant-b', 'member-2', ['member']);

      const body = {
        sessionKey: 'voice-session-001',
        text: 'Welcome back. You have three priority renewals due this week. Would you like a summary of Acme Corporation?',
        locale: 'en-US',
        codec: 'opus_24k',
        maxCharsPerChunk: 64,
        transcript: 'Summarize account Acme Corporation',
        vad: {
          frameProbabilities: [0.1, 0.7, 0.85, 0.9, 0.75, 0.8, 0.1],
          frameDurationMs: 30,
          speechThreshold: 0.5,
          silenceHangMs: 60,
          minSpeechMs: 120,
        },
      };

      const created = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f29-001',
        body,
      );
      expect(created.replayed).toBe(false);
      expect(created.ttsPlan.slaMet).toBe(true);
      expect(created.vadSegments.length).toBe(1);
      expect(created.commandIntent?.intent).toBe('summarize_account');

      const replayed = await controller.create(
        { headers: { authorization: `Bearer ${tokenA}` } },
        'idem-f29-001',
        body,
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.record.id).toBe(created.record.id);

      const vadRes = await controller.segmentVad(
        { headers: { authorization: `Bearer ${tokenA}` } },
        body.vad,
      );
      expect(vadRes.segmentCount).toBe(1);

      const planRes = await controller.planTts(
        { headers: { authorization: `Bearer ${tokenA}` } },
        {
          text: body.text,
          locale: 'es-ES',
          codec: 'pcm_16k',
          maxCharsPerChunk: 64,
        },
      );
      expect(planRes.plan.codec).toBe('pcm_16k');

      const cmdRes = await controller.parseCommand(
        { headers: { authorization: `Bearer ${tokenA}` } },
        { transcript: 'Create task send quote today', locale: 'en-US' },
      );
      expect(cmdRes.parsed.intent).toBe('create_task');

      const updated = await controller.update(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
        { expectedVersion: 1, locale: 'fr-FR', codec: 'opus_16k' },
      );
      expect(updated.record.version).toBe(2);
      expect(updated.ttsPlan.locale).toBe('fr-FR');

      await expect(
        controller.update(
          { headers: { authorization: `Bearer ${tokenA}` } },
          created.record.id,
          { expectedVersion: 1, locale: 'de-DE' },
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      const sse = await controller.stream(
        { headers: { authorization: `Bearer ${tokenA}` } },
        created.record.id,
      );
      expect(sse).toContain(F29_EVENT_TYPE);
      expect(sse).toContain('TTS_SESSION_UPDATED');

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
      expect(usage.totalUnits).toBe(created.ttsPlan.totalChunks + 1);
      expect(usage.totalEvents).toBe(3);
    } finally {
      cleanup();
    }
  });

  it('rejects invalid input (400), missing auth (401), viewer mutation (403), and serves SES-2 degraded fallback', async () => {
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
          'idem-f29-403',
          {},
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          'x',
          { sessionKey: 'bad', text: 'Hello' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        controller.create(
          { headers: { authorization: `Bearer ${memberToken}` } },
          'idem-f29-bad-body',
          {
            sessionKey: 'bad-locale',
            text: 'Hello',
            locale: 'invalid-locale!',
          },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await controller.setDegradedMode(
        { headers: { authorization: `Bearer ${opToken}` } },
        { degraded: true },
      );

      const degradedRes = await controller.create(
        { headers: { authorization: `Bearer ${memberToken}` } },
        'idem-f29-deg',
        {
          sessionKey: 'degraded-voice-001',
          text: 'Serving fallback audio chunk plan.',
          locale: 'en-US',
          codec: 'pcm_16k',
        },
      );
      expect(degradedRes.record.status).toBe('DEGRADED');
      expect(
        'fallback' in degradedRes &&
          degradedRes.fallback?.degraded_fallback_used,
      ).toBe(true);
    } finally {
      cleanup();
    }
  });
});
