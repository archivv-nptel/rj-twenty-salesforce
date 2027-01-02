import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Redis } from 'ioredis';
import { R26CloudEventBusService } from '../../../security/r26-prod-cloudevent-bus.service';
import {
  consentMessage,
  webhookMessage,
  intentStreamKey,
  type IntentDelivery,
} from '../intent-delivery';
import {
  CreateBuyingIntentFeedSchema,
  type CreateBuyingIntentFeedInput,
} from '../f62-buying-intent-feed.schema';
import {
  featureRepository,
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
  ServiceUnavailableException,
} from '@nestjs/common';
import { R26F62BuyingIntentFeedController } from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/f62-buying-intent-feed.controller';
import { F62_EVENT_TYPE } from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/f62-buying-intent-feed.schema';
import { R26F62BuyingIntentFeedService } from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/f62-buying-intent-feed.service';
import { TypeOrmR26Batch13StateRepository } from 'src/engine/core-modules/r26-prod/batch13/repositories/r26-batch13-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
registerFeatureFixture();

describe('R26-F62 Signal-Based Buying-Intent Trigger Feed', () => {
  const signingSecret = 'r26-test-signing-secret-f62-32bytes!!';

  function buildHarness() {
    process.env.R26_SIGNING_SECRET = signingSecret;
    process.env.R26_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const stateRepo = new TypeOrmR26Batch13StateRepository(
      ...featureStoreArgs(),
    );

    const envService = new R26ProdEnvService();
    const resolveRoles = (userId: string): R26Role[] =>
      userId.includes('viewer')
        ? ['viewer']
        : userId.includes('operator')
          ? ['operator']
          : ['member'];

    const authGuard = new R26ProdAuthGuard(
      envService,
      { findActiveByHash: jest.fn(async () => null) },
      {
        findActiveMembership: jest.fn(
          async (userId: string, workspaceId: string) => ({
            userId,
            workspaceId,
            active: true,
            roles: resolveRoles(userId),
          }),
        ),
      },
    );

    const emitter = new EventEmitter2();
    const triggers: unknown[] = [];
    emitter.on(F62_EVENT_TYPE, (event) => {
      triggers.push(event.data);
    });
    const service = new R26F62BuyingIntentFeedService(
      featureGuard(),
      stateRepo,
      envService,
      new R26CloudEventBusService(emitter),
    );
    const controller = new R26F62BuyingIntentFeedController(authGuard, service);

    const cfg = envService.getValidatedConfig();
    const makeReq = (
      userId: string,
      workspaceId: string,
    ): R26AuthRequestLike => ({
      headers: {
        authorization: `Bearer ${signR26Token(
          {
            sub: userId,
            workspaceId,
            roles: resolveRoles(userId),
            iss: cfg.issuer,
            aud: cfg.audience,
            exp: Math.floor(Date.now() / 1000) + 3600,
          },
          signingSecret,
        )}`,
      },
    });

    return {
      controller,
      service,
      stateRepo,
      triggers,
      makeReq,
    };
  }

  const issuer = randomBytes(32).toString('hex');
  const providerKey = randomBytes(32).toString('hex');
  const issued = Math.floor(Date.now() / 1000) - 1;
  const keys = [
    'R26_INTENT_WEBHOOK_G2_SECRET',
    'R26_INTENT_CONSENT_SECRET',
    'R26_INTENT_REDIS_URL',
    'R26_INTENT_REVOKED_RECEIPTS',
  ];
  const saved = keys.map((name) => process.env[name]);
  beforeEach(() => {
    process.env.R26_INTENT_CONSENT_SECRET = issuer;
    process.env.R26_INTENT_WEBHOOK_G2_SECRET = providerKey;
    delete process.env.R26_INTENT_REDIS_URL;
    delete process.env.R26_INTENT_REVOKED_RECEIPTS;
  });
  afterEach(() => {
    keys.forEach((key, i) => {
      const value = saved[i];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    });
  });
  function grant(
    input: CreateBuyingIntentFeedInput,
    start = issued,
    end = issued + 3600,
  ) {
    const signature = createHmac('sha256', issuer)
      .update(consentMessage('ws-alpha', input, start, end))
      .digest('hex');
    return {
      ...input,
      consentReceiptId: ['v1', start, end, signature].join('.'),
    };
  }
  const validFeedPayload = grant({
    consentReceiptId: 'receipt-6200',
    replySample: {
      baseline: { sent: 100, replies: 4 },
      exposed: { sent: 100, replies: 10 },
    },
    accountId: 'ACC-9001',
    companyDomain: 'Acme-Cloud.IO',
    minIcpScore: 65,
    highIntentThreshold: 75,
    feedWindowHours: 168,
    signals: [
      {
        signalId: 'sig-pricing-1',
        signalType: 'pricing_page_visit' as const,
        strength: 92,
        icpScore: 88,
        source: 'first-party-web',
        confidence: 0.95,
        recencyHours: 2,
      },
      {
        signalId: 'sig-funding-1',
        signalType: 'funding_round' as const,
        strength: 85,
        icpScore: 82,
        source: 'crunchbase-feed',
        confidence: 0.9,
        recencyHours: 10,
      },
      {
        signalId: 'sig-noise-1',
        signalType: 'hiring_spike' as const,
        strength: 70,
        icpScore: 40,
        source: 'job-board-scraper',
        confidence: 0.7,
        recencyHours: 24,
      },
    ],
  });

  function delivery(): IntentDelivery {
    return {
      provider: 'g2',
      eventId: randomUUID(),
      sentAt: issued,
      feed: grant(
        CreateBuyingIntentFeedSchema.parse({
          ...validFeedPayload,
          signals: [
            {
              ...validFeedPayload.signals[0],
              source: 'g2',
              occurredAt: new Date((issued - 3600) * 1000).toISOString(),
            },
          ],
        }),
      ),
    };
  }
  function sign(input: IntentDelivery) {
    return createHmac('sha256', providerKey)
      .update(webhookMessage('ws-alpha', input))
      .digest('hex');
  }

  it('rejects invalid, stale, cross-workspace or altered consent, rechecks reads and erases revoked feeds', async () => {
    const { controller, makeReq, triggers } = buildHarness();
    const req = makeReq('operator-1', 'ws-alpha');
    const expired = grant(validFeedPayload, issued - 3600, issued - 1);
    for (const input of [
      expired,
      { ...validFeedPayload, consentReceiptId: 'arbitrary-grant' },
      { ...validFeedPayload, accountId: 'other-account' },
      { ...validFeedPayload, replySample: undefined },
    ]) {
      await expect(
        controller.create(req, input, 'intent-invalid'),
      ).rejects.toThrow(ForbiddenException);
    }
    await expect(
      controller.create(
        makeReq('operator-1', 'ws-beta'),
        validFeedPayload,
        'other-tenant',
      ),
    ).rejects.toThrow(ForbiddenException);
    expect((await controller.list(req)).count).toBe(0);
    const { record } = await controller.create(
      req,
      validFeedPayload,
      'granted',
    );
    await expect(
      controller.update(req, record.id, {
        expectedVersion: 1,
        signals: [{ ...validFeedPayload.signals[0], strength: 100 }],
      }),
    ).rejects.toThrow(ForbiddenException);
    expect((await controller.getOne(req, record.id)).record.version).toBe(1);
    process.env.R26_INTENT_REVOKED_RECEIPTS = createHash('sha256')
      .update(validFeedPayload.consentReceiptId)
      .digest('hex');
    expect((await controller.list(req)).count).toBe(0);
    await expect(controller.getOne(req, record.id)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(controller.stream(req, record.id)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      controller.update(req, record.id, { expectedVersion: 1, minIcpScore: 0 }),
    ).rejects.toThrow(ForbiddenException);
    expect((await controller.remove(req, record.id)).deleted).toBe(true);
    expect(triggers).toHaveLength(1);
    delete process.env.R26_INTENT_CONSENT_SECRET;
    await expect(
      controller.create(req, validFeedPayload, 'unconfigured'),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('authenticates the provider independently of consent and publishes high intent once after commit', async () => {
    const { controller, makeReq, triggers } = buildHarness();
    const req = makeReq('operator-1', 'ws-alpha');
    const packet = delivery();
    const signature = sign(packet);
    await expect(
      controller.webhook(makeReq('member-1', 'ws-alpha'), packet, signature),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.webhook(req, packet, '0'.repeat(64)),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.webhook(
        req,
        { ...packet, eventId: 'another-event' },
        signature,
      ),
    ).rejects.toThrow(ForbiddenException);
    const stale = { ...packet, sentAt: issued - 600 };
    await expect(controller.webhook(req, stale, sign(stale))).rejects.toThrow(
      ForbiddenException,
    );
    const altered = {
      ...packet,
      feed: { ...packet.feed, accountId: 'changed' },
    };
    await expect(
      controller.webhook(req, altered, sign(altered)),
    ).rejects.toThrow(ForbiddenException);
    expect(triggers).toHaveLength(0);
    const first = await controller.webhook(req, packet, signature);
    expect(first.record.payloadJson.delivery).toEqual({
      eventId: packet.eventId,
      provider: 'g2',
    });
    const retry = await controller.webhook(req, packet, signature);
    expect(retry.replayed).toBe(true);
    expect(retry.record.id).toBe(first.record.id);
    const different = { ...packet, feed: { ...packet.feed, minIcpScore: 100 } };
    await expect(
      controller.webhook(req, different, sign(different)),
    ).rejects.toThrow(ConflictException);
    expect(triggers).toHaveLength(1);
    expect((await controller.usage(req)).totalUnits).toBe(1);
  });

  it('denies arbitrary stream keys, unconfigured endpoints and insecure remote connections', async () => {
    const { controller, makeReq } = buildHarness();
    const req = makeReq('operator-1', 'ws-alpha');
    const input = { entryId: Date.now() + '-0' };
    await expect(
      controller.importStream(req, { ...input, key: 'someone-else' }),
    ).rejects.toThrow(BadRequestException);
    await expect(controller.importStream(req, input)).rejects.toThrow(
      ServiceUnavailableException,
    );
    process.env.R26_INTENT_REDIS_URL = 'redis://public.example:6379';
    await expect(controller.importStream(req, input)).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(
      controller.importStream(makeReq('viewer-1', 'ws-alpha'), input),
    ).rejects.toThrow(ForbiddenException);
  });

  const redisUrl = process.env.R26_FIXTURE_REDIS_URL;
  if (redisUrl && /^redis:\/\/127\.0\.0\.1:\d+$/.test(redisUrl)) {
    it('imports a real Redis stream entry, isolates workspaces and deduplicates the corresponding webhook', async () => {
      const { controller, makeReq, triggers } = buildHarness();
      process.env.R26_INTENT_REDIS_URL = redisUrl;
      const redis = new Redis(redisUrl, {
        maxRetriesPerRequest: 0,
        retryStrategy: () => null,
      });
      const req = makeReq('operator-1', 'ws-alpha');
      const packet = delivery();
      const signature = sign(packet);
      const key = intentStreamKey('ws-alpha');
      const ids: string[] = [];
      try {
        const append = async (mac: string) => {
          const id = await redis.xadd(
            key,
            '*',
            'payload',
            JSON.stringify(packet),
            'signature',
            mac,
          );
          if (!id) {
            throw new Error('Redis failed to append the event');
          }
          ids.push(id);
          return { entryId: id };
        };
        const bad = await append('f'.repeat(64));
        await expect(controller.importStream(req, bad)).rejects.toThrow(
          ForbiddenException,
        );
        const input = await append(signature);
        await expect(
          controller.importStream(makeReq('operator-1', 'ws-beta'), input),
        ).rejects.toThrow(NotFoundException);
        const created = await controller.importStream(req, input);
        const replay = await controller.webhook(req, packet, signature);
        expect(replay.record.id).toBe(created.record.id);
        expect(replay.replayed).toBe(true);
        expect(triggers).toHaveLength(1);
      } finally {
        if (ids.length) {
          await redis.xdel(key, ...ids);
        }
        redis.disconnect();
      }
    });
  }

  it('filters noise by minIcpScore, scores high-intent tier with 2.5x reply-rate lift, supports idempotency replay, 409 conflict, optimistic locking, SSE, and immutable ledger on delete', async () => {
    const { controller, makeReq } = buildHarness();
    const memberReq = makeReq('member-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const otherTenantReq = makeReq('member-2', 'ws-beta');

    const created = await controller.create(
      memberReq,
      validFeedPayload,
      'idem-f62-001',
    );
    expect(created.replayed).toBe(false);
    expect(created.evaluation.companyDomain).toBe('acme-cloud.io');
    expect(created.evaluation.totalSignalsReceived).toBe(3);
    expect(created.evaluation.qualifiedSignalCount).toBe(2);
    expect(created.evaluation.filteredNoiseCount).toBe(1);
    expect(created.evaluation.filteredSignalIds).toEqual(['sig-noise-1']);
    expect(created.evaluation.intentTier).toBe('HIGH_INTENT');
    expect(created.evaluation.replyRateLiftMultiplier).toBe(2.5);
    expect(created.evaluation.triggerRecommended).toBe(true);
    expect(created.evaluation.feedDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(created.evaluation.attestationHmac).toMatch(/^[a-f0-9]{64}$/);
    expect(created.cloudEvent.type).toBe(F62_EVENT_TYPE);
    expect(await featureRepository(62, 'state').count()).toBeGreaterThan(0);

    const replay = await controller.create(
      memberReq,
      validFeedPayload,
      'idem-f62-001',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.record.id).toBe(created.record.id);

    await expect(
      controller.create(
        memberReq,
        { ...validFeedPayload, minIcpScore: 85 },
        'idem-f62-001',
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      controller.getOne(otherTenantReq, created.record.id),
    ).rejects.toThrow(NotFoundException);

    const updated = await controller.update(memberReq, created.record.id, {
      expectedVersion: 1,
      minIcpScore: 90,
    });
    expect(updated.evaluation.qualifiedSignalCount).toBe(0);
    expect(updated.evaluation.filteredNoiseCount).toBe(3);
    expect(updated.evaluation.intentTier).toBe('LOW_INTENT');
    expect(updated.evaluation.replyRateLiftMultiplier).toBe(2.5);
    expect(updated.record.payloadJson.signals).toEqual(
      created.record.payloadJson.signals,
    );

    await expect(
      controller.update(memberReq, created.record.id, { expectedVersion: 1 }),
    ).rejects.toThrow(ConflictException);

    const sse = await controller.stream(memberReq, created.record.id);
    expect(sse).toContain('event: EVALUATED_HIGH_INTENT');
    expect(sse).toContain('event: RE_EVALUATED_LOW_INTENT');
    expect(sse).toContain('digestSha256');

    const deleted = await controller.remove(operatorReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);
    expect(await featureRepository(62, 'checkpoints').find()).toHaveLength(0);

    const usage = await controller.usage(memberReq);
    expect(usage.totalUnits).toBe(2);
    expect(await featureRepository(62, 'usage_ledger').find()).toHaveLength(3);
  });

  it('enforces auth, RBAC, duplicate signalId rejection, and degraded mode fallback', async () => {
    const { controller, makeReq } = buildHarness();
    const viewerReq = makeReq('viewer-1', 'ws-alpha');
    const operatorReq = makeReq('operator-1', 'ws-alpha');
    const memberReq = makeReq('member-1', 'ws-alpha');

    await expect(controller.list({ headers: {} })).rejects.toThrow(
      UnauthorizedException,
      ServiceUnavailableException,
    );

    await expect(
      controller.create(viewerReq, validFeedPayload, 'idem-f62-v1'),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.create(
        memberReq,
        {
          ...grant({
            ...validFeedPayload,
            signals: [
              validFeedPayload.signals[0],
              { ...validFeedPayload.signals[0] },
            ],
          }),
        },
        'idem-f62-dup',
      ),
    ).rejects.toThrow(BadRequestException);

    await controller.setDegradedMode(operatorReq, { degraded: true });
    const degraded = await controller.create(
      memberReq,
      validFeedPayload,
      'idem-f62-deg',
    );
    expect(degraded.record.status).toBe('DEGRADED');
    expect(degraded.fallback?.degraded_fallback_used).toBe(true);
    expect(degraded.fallback?.code).toBe('OWN16_PROVIDER_UNAVAILABLE');
  });
});
