import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { z } from 'zod';
import {
  BuyingIntentSignalSchema,
  CreateBuyingIntentFeedSchema,
  type CreateBuyingIntentFeedInput,
} from './f62-buying-intent-feed.schema';

const deliverySchema = z
  .object({
    provider: z.enum([
      'bombora',
      '6sense',
      'g2',
      'first-party-web',
      'r07',
      'r15',
    ]),
    eventId: z.string().regex(/^[a-zA-Z0-9_-]{4,100}$/),
    sentAt: z.number().int().positive().safe(),
    feed: CreateBuyingIntentFeedSchema.strict(),
  })
  .strict();
export type IntentDelivery = z.infer<typeof deliverySchema>;

const unavailable = () =>
  new ServiceUnavailableException('Intent verification key is unavailable');
function requireKey(key: string | undefined) {
  if (
    !key ||
    Buffer.byteLength(key.trim()) < 32 ||
    [
      process.env.R26_SIGNING_SECRET,
      process.env.R26_ENCRYPTION_KEY,
      process.env.APP_SECRET,
    ].includes(key)
  ) {
    throw unavailable();
  }
  return key;
}
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

function matches(key: string, message: string, hex: string) {
  return (
    /^[0-9a-f]{64}$/.test(hex) &&
    timingSafeEqual(
      createHmac('sha256', key).update(message).digest(),
      Buffer.from(hex, 'hex'),
    )
  );
}

// A relative age is measured at issuance, never at retry or reload.
function anchoredSignals(input: CreateBuyingIntentFeedInput, issued: number) {
  return input.signals.map((raw) => {
    const signal = BuyingIntentSignalSchema.parse(raw);
    const at = signal.occurredAt
      ? Date.parse(signal.occurredAt)
      : issued * 1000 - signal.recencyHours * 3600000;
    if (!Number.isFinite(at) || at > issued * 1000 + 999 || at > Date.now()) {
      throw new BadRequestException('Signal occurred after issuance');
    }
    return { ...signal, occurredAt: new Date(at).toISOString() };
  });
}

// Reconstruct schema order after PostgreSQL JSONB round trips. Scoring thresholds
// may change, but the observations, outcome counts and account cannot.
export function consentMessage(
  tenantId: string,
  input: CreateBuyingIntentFeedInput,
  issued: number,
  expires: number,
) {
  const sample = input.replySample;
  return JSON.stringify([
    'r26.f62.consent.v1',
    tenantId,
    issued,
    expires,
    input.accountId,
    input.companyDomain.toLowerCase(),
    input.feedWindowHours,
    sample
      ? [
          sample.baseline.sent,
          sample.baseline.replies,
          sample.exposed.sent,
          sample.exposed.replies,
        ]
      : null,
    anchoredSignals(input, issued),
  ]);
}

export function verifyIntentConsent(
  tenantId: string,
  input: CreateBuyingIntentFeedInput,
) {
  const key = requireKey(process.env.R26_INTENT_CONSENT_SECRET);
  const receipt = /^v1\.(\d{10})\.(\d{10})\.([0-9a-f]{64})$/.exec(
    input.consentReceiptId,
  );
  const now = Math.floor(Date.now() / 1000);
  const issued = Number(receipt?.[1]);
  const expires = Number(receipt?.[2]);
  if (
    !receipt ||
    issued > now ||
    expires <= now ||
    expires - issued > 30 * 86400 ||
    process.env.R26_INTENT_REVOKED_RECEIPTS?.split(',').some(
      (value) => value.trim() === hash(input.consentReceiptId),
    ) ||
    !matches(key, consentMessage(tenantId, input, issued, expires), receipt[3])
  ) {
    throw new ForbiddenException('Invalid, revoked or expired intent consent');
  }
  return anchoredSignals(input, issued);
}

export function webhookMessage(tenantId: string, delivery: IntentDelivery) {
  const { provider, eventId, sentAt, feed } = deliverySchema.parse(delivery);
  return JSON.stringify([
    'r26.f62.webhook.v1',
    tenantId,
    provider,
    eventId,
    sentAt,
    feed,
  ]);
}

export function verifyDelivery(
  tenantId: string,
  raw: unknown,
  signature: unknown,
  streamId?: string,
) {
  const result = deliverySchema.safeParse(raw);
  if (!result.success) {
    throw new BadRequestException('Malformed intent delivery');
  }
  const delivery = result.data;
  const { provider, eventId, sentAt, feed } = delivery;
  const receivedAt = streamId ? Number(streamId.split('-')[0]) : Date.now();
  if (
    !Number.isSafeInteger(receivedAt) ||
    receivedAt > Date.now() + 30000 ||
    Math.abs(receivedAt - sentAt * 1000) > 300000 ||
    feed.signals.some(
      (signal) => signal.source !== provider || !signal.occurredAt,
    )
  ) {
    throw new ForbiddenException('Unexpected intent source or timestamp');
  }
  const key = requireKey(
    process.env[
      'R26_INTENT_WEBHOOK_' +
        provider.toUpperCase().replace(/-/g, '_') +
        '_SECRET'
    ],
  );
  if (key === process.env.R26_INTENT_CONSENT_SECRET) {
    throw unavailable();
  }
  if (
    typeof signature !== 'string' ||
    !matches(key, webhookMessage(tenantId, delivery), signature)
  ) {
    throw new ForbiddenException('Invalid intent signature');
  }
  return {
    feed,
    provider,
    eventId,
    idempotencyKey: 'intent:' + provider + ':' + eventId,
  };
}

export const intentStreamKey = (tenantId: string) =>
  'r26:f62:' + hash(tenantId);
const importSchema = z
  .object({ entryId: z.string().regex(/^[1-9]\d{12}-(0|[1-9]\d{0,18})$/) })
  .strict();

export async function readIntentStream(tenantId: string, body: unknown) {
  const input = importSchema.safeParse(body);
  if (!input.success) {
    throw new BadRequestException('Expected a Redis stream entry ID');
  }
  const { entryId } = input.data;
  const endpoint = process.env.R26_INTENT_REDIS_URL;
  const url = endpoint && URL.canParse(endpoint) ? new URL(endpoint) : null;
  if (
    !url ||
    url.search ||
    url.hash ||
    !/^\/(?:\d+)?$|^$/.test(url.pathname) ||
    !(
      url.protocol === 'rediss:' ||
      (url.protocol === 'redis:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  ) {
    throw new ServiceUnavailableException('Intent stream is not configured');
  }
  const read = async () => {
    const client = new Redis(url.href, {
      lazyConnect: true,
      enableReadyCheck: false,
      enableOfflineQueue: false,
      connectTimeout: 2000,
      commandTimeout: 2500,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    try {
      await client.connect();
      return await client.xrange(
        intentStreamKey(tenantId),
        entryId,
        entryId,
        'COUNT',
        1,
      );
    } finally {
      client.disconnect();
    }
  };
  const rows = await read().catch(() => {
    throw new ServiceUnavailableException('Intent stream unavailable');
  });
  const entry = rows[0];
  if (!entry || entry[0] !== entryId) {
    throw new NotFoundException('Intent stream entry not found');
  }
  const fields = entry[1];
  if (fields.length !== 4 || new Set([fields[0], fields[2]]).size !== 2) {
    throw new BadRequestException('Invalid intent stream fields');
  }
  const values = new Map([
    [fields[0], fields[1]],
    [fields[2], fields[3]],
  ]);
  const payload = values.get('payload');
  if (!payload || Buffer.byteLength(payload) > 262144) {
    throw new BadRequestException('Missing or oversized stream payload');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new BadRequestException('Malformed stream payload');
  }
  return verifyDelivery(tenantId, parsed, values.get('signature'), entryId);
}
