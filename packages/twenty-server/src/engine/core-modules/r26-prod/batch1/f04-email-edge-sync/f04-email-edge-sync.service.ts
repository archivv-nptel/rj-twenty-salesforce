import { Inject as InjectGuard } from '@nestjs/common';
import {
  BadRequestException,
  ServiceUnavailableException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  HttpException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { z } from 'zod';

import {
  type R26Batch1CheckpointEntity,
  type R26FeatureCode,
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  CreateEmailEdgeSyncSchema,
  DegradedModeToggleSchema,
  ListEmailEdgeSyncQuerySchema,
  UpdateEmailEdgeSyncSchema,
  type CreateEmailEdgeSyncInput,
  type EmailEdgeSyncChannel,
  type EmailReviewDisposition,
  type ExtractedEmailEntities,
  type ExtractedSourceSpan,
  type UpdateEmailEdgeSyncInput,
} from 'src/engine/core-modules/r26-prod/batch1/f04-email-edge-sync/f04-email-edge-sync.schema';
import { TypeOrmR26Batch1StateRepository } from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  canonicalJson,
  decryptAes256Gcm,
  encryptAes256Gcm,
  formatSseStream,
  verifyHmacSha256,
  type R26CloudEvent,
  type R26EncryptedEnvelope,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import { type R26AuthenticatedPrincipal } from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE: R26FeatureCode = 'R26-F04';
const CLOUD_EVENT_TYPE = 'com.meridian.r26.r25_omnichannel_email_edge_sync.v1';
const CLOUD_EVENT_SOURCE = '/api/v2/r26/f04/email-edge-sync';

export interface EmailEdgeSyncPersistedPayload {
  channel: EmailEdgeSyncChannel;
  messageId: string;
  senderEmail: string;
  recipients: string[];
  subject: string;
  encryptedBody: R26EncryptedEnvelope;
  bodySha256: string;
  bodyLengthBytes: number;
  webhookVerified: boolean;
  extractionMode: 'STANDARD_DETERMINISTIC' | 'DEGRADED_HEURISTIC';
  extractedEntities: ExtractedEmailEntities;
  reviewDisposition: EmailReviewDisposition | null;
  fallbackEnvelope: R26Ses2FallbackEnvelope | null;
}

export interface IngestEmailSyncResult {
  record: R26StateRow;
  replayed: boolean;
  checkpointId: string | null;
  degradedFallbackUsed: boolean;
  fallbackEnvelope: R26Ses2FallbackEnvelope | null;
  latencyMs: number;
  event: R26CloudEvent<Record<string, unknown>>;
}

export interface ListEmailSyncsResult {
  items: R26StateRow[];
  count: number;
  latencyMs: number;
}

export interface GetEmailSyncResult {
  record: R26StateRow;
  checkpoints: R26Batch1CheckpointEntity[];
  latencyMs: number;
}

export interface UpdateEmailSyncResult {
  record: R26StateRow;
  latencyMs: number;
  event: R26CloudEvent<Record<string, unknown>>;
}

export interface DeleteEmailSyncResult {
  deleted: true;
  id: string;
  checkpointsRemoved: number;
  latencyMs: number;
  event: R26CloudEvent<Record<string, unknown>>;
}

export interface DegradedModeResult {
  tenantId: string;
  degraded: boolean;
  updatedBy: string;
  latencyMs: number;
}

export interface EmailSyncUsageSummaryResult {
  featureCode: R26FeatureCode;
  tenantId: string;
  totalUnits: number;
  totalEvents: number;
  latencyMs: number;
}

export function buildEmailWebhookSigningPayload(input: {
  channel: string;
  messageId: string;
  senderEmail: string;
  recipients: readonly string[];
  subject: string;
  bodyText: string;
}): string {
  return canonicalJson({
    channel: input.channel,
    messageId: input.messageId,
    senderEmail: input.senderEmail,
    recipients: input.recipients,
    subject: input.subject,
    bodyText: input.bodyText,
  });
}

function measureLatencyMs(startedAtMs: number): number {
  return Math.max(0.01, Number((performance.now() - startedAtMs).toFixed(3)));
}

function parseOrThrowBadRequest<TSchema extends z.ZodType>(
  schema: TSchema,
  rawInput: unknown,
  label: string,
): z.infer<TSchema> {
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      message: `Invalid ${label} payload`,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

function collectPatternSpans(
  field: 'subject' | 'bodyText',
  text: string,
  pattern: RegExp,
  maxMatches: number,
): ExtractedSourceSpan[] {
  const spans: ExtractedSourceSpan[] = [];
  const flags = pattern.flags.includes('g')
    ? pattern.flags
    : `${pattern.flags}g`;
  const matcher = new RegExp(pattern.source, flags);

  let match = matcher.exec(text);
  while (match !== null && spans.length < maxMatches) {
    const matchedText = match[0];
    if (matchedText.length > 0) {
      spans.push({
        field,
        start: match.index,
        end: match.index + matchedText.length,
        text: matchedText,
      });
    }
    if (matcher.lastIndex === match.index) {
      matcher.lastIndex += 1;
    }
    match = matcher.exec(text);
  }
  return spans;
}

function deduplicateStrings(
  values: readonly string[],
  limit: number,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const normalized = raw.trim();
    const key = normalized.toLowerCase();
    if (normalized.length > 0 && !seen.has(key)) {
      seen.add(key);
      result.push(normalized);
      if (result.length >= limit) {
        break;
      }
    }
  }
  return result;
}

function extractEmailEntitiesDeterministic(
  subject: string,
  bodyText: string,
  degradedMode: boolean,
): ExtractedEmailEntities {
  const currencyPattern = /\$\s?\d[\d,]*(?:\.\d{1,2})?(?:[kKmMbB])?/g;
  const commercialPattern =
    /\b(?:proposal|quote|pricing|contract|renewal|budget|procurement|enterprise license|annual plan|signature|MSA|SOW|purchase order)\b/gi;
  const urgencyPattern =
    /\b(?:Q[1-4]|end of quarter|this week|by Friday|deadline|go-live|urgent)\b/gi;
  const escalationPattern =
    /\b(?:outage|incident|escalation|blocked|critical issue|downtime)\b/gi;
  const meetingPattern =
    /\b(?:schedule|calendar|demo|discovery call|kickoff|sync call)\b/gi;
  const actionPattern =
    /\b(?:send|share|schedule|review|approve|sign|prepare|finalize)\s+(?:the\s+)?(?:proposal|quote|contract|MSA|SOW|demo|pricing|renewal|budget|deck)\b/gi;

  const subjectCurrency = collectPatternSpans(
    'subject',
    subject,
    currencyPattern,
    5,
  );
  const subjectCommercial = collectPatternSpans(
    'subject',
    subject,
    commercialPattern,
    6,
  );
  const subjectEscalation = collectPatternSpans(
    'subject',
    subject,
    escalationPattern,
    4,
  );
  const subjectMeeting = collectPatternSpans(
    'subject',
    subject,
    meetingPattern,
    4,
  );

  if (degradedMode) {
    const degradedSpans = [
      ...subjectCurrency,
      ...subjectCommercial,
      ...subjectEscalation,
      ...subjectMeeting,
    ].slice(0, 12);

    const dealSignals = deduplicateStrings(
      [...subjectCurrency, ...subjectCommercial].map((s) => s.text),
      8,
    );
    const actionItems = deduplicateStrings(
      subjectMeeting.map((s) => `Follow up on ${s.text}`),
      5,
    );

    let intent = 'GENERAL_INBOUND';
    if (subjectEscalation.length > 0) {
      intent = 'SUPPORT_ESCALATION';
    } else if (subjectCommercial.length > 0 || subjectCurrency.length > 0) {
      intent = 'DEAL_PROGRESSION';
    } else if (subjectMeeting.length > 0) {
      intent = 'MEETING_REQUEST';
    }

    const confidence = Number(
      Math.min(0.62, 0.45 + degradedSpans.length * 0.04).toFixed(2),
    );

    return {
      intent,
      confidence,
      dealSignals,
      actionItems,
      sourceSpans: degradedSpans,
    };
  }

  const bodyCurrency = collectPatternSpans(
    'bodyText',
    bodyText,
    currencyPattern,
    8,
  );
  const bodyCommercial = collectPatternSpans(
    'bodyText',
    bodyText,
    commercialPattern,
    10,
  );
  const bodyUrgency = collectPatternSpans(
    'bodyText',
    bodyText,
    urgencyPattern,
    6,
  );
  const bodyEscalation = collectPatternSpans(
    'bodyText',
    bodyText,
    escalationPattern,
    5,
  );
  const bodyMeeting = collectPatternSpans(
    'bodyText',
    bodyText,
    meetingPattern,
    5,
  );
  const bodyActions = collectPatternSpans(
    'bodyText',
    bodyText,
    actionPattern,
    10,
  );

  const allDealSpans = [
    ...subjectCurrency,
    ...bodyCurrency,
    ...subjectCommercial,
    ...bodyCommercial,
    ...bodyUrgency,
  ];
  const allEscalationSpans = [...subjectEscalation, ...bodyEscalation];
  const allMeetingSpans = [...subjectMeeting, ...bodyMeeting];

  const sourceSpans = [
    ...allDealSpans,
    ...allEscalationSpans,
    ...allMeetingSpans,
    ...bodyActions,
  ].slice(0, 40);

  const dealSignals = deduplicateStrings(
    allDealSpans.map((span) => span.text),
    20,
  );
  const actionItems = deduplicateStrings(
    bodyActions.map((span) => span.text),
    15,
  );

  const combinedText = `${subject} ${bodyText}`.toLowerCase();
  let intent = 'GENERAL_INBOUND';
  if (allEscalationSpans.length > 0) {
    intent = 'SUPPORT_ESCALATION';
  } else if (/\brenewal\b/.test(combinedText)) {
    intent = 'RENEWAL_SIGNAL';
  } else if (
    /\b(?:contract|msa|sow|signature|procurement)\b/.test(combinedText)
  ) {
    intent = 'CONTRACT_NEGOTIATION';
  } else if (dealSignals.length > 0) {
    intent = 'DEAL_PROGRESSION';
  } else if (allMeetingSpans.length > 0) {
    intent = 'MEETING_REQUEST';
  }

  const rawConfidence =
    0.55 +
    Math.min(0.24, dealSignals.length * 0.05) +
    Math.min(0.12, actionItems.length * 0.04) +
    (intent !== 'GENERAL_INBOUND' ? 0.06 : 0);

  return {
    intent,
    confidence: Number(Math.min(0.97, rawConfidence).toFixed(2)),
    dealSignals,
    actionItems,
    sourceSpans,
  };
}

@Injectable()
export class R26F04EmailEdgeSyncService {
  private readonly resilienceGuard: R26TenantResilienceGuard;

  constructor(
    @InjectGuard(TypeOrmR26Batch1StateRepository)
    private readonly stateRepo: TypeOrmR26Batch1StateRepository,
    @InjectGuard(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
    @InjectGuard(R26TenantResilienceGuard)
    resilienceGuard: R26TenantResilienceGuard,
  ) {
    this.resilienceGuard = resilienceGuard;
  }

  public async pullDelta(principal: R26AuthenticatedPrincipal, raw: unknown) {
    const query = z
      .object({
        channel: z.enum(['GMAIL_SYNC', 'OUTLOOK_GRAPH']),
        mailbox: z.string().email(),
        cursor: z.string().min(1).max(4096).nullable(),
      })
      .strict()
      .safeParse(raw);
    if (!query.success) {
      throw new BadRequestException('Invalid mailbox cursor');
    }
    const { channel, mailbox, cursor } = query.data;
    const { tenantId, actorId } = principal;
    const origin = process.env.R26_R25_URL,
      token = process.env.R26_R25_TOKEN;
    if (
      !origin ||
      !token ||
      !URL.canParse(origin) ||
      new URL(origin).protocol !== 'https:'
    ) {
      throw new ServiceUnavailableException('R25 unavailable');
    }
    const binding = { tenantId, actorId, channel, mailbox, cursor };
    const call = async (route: string, extra: Record<string, unknown> = {}) =>
      fetch(new URL('/v1/mail/' + route, origin), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ...binding, ...extra }),
      }).catch(() => {
        throw new ServiceUnavailableException('Mail transport unavailable');
      });
    let res = await call('delta');
    if (res.status === 401) {
      const refresh = await call('refresh');
      if (!refresh.ok) {
        throw new ServiceUnavailableException('Mail refresh failed');
      }
      res = await call('delta');
    }
    const page = z
      .object({
        tenantId: z.literal(tenantId),
        mailbox: z.literal(mailbox),
        channel: z.literal(channel),
        cursor: z.literal(cursor),
        nextCursor: z.string().min(1).max(4096),
        consent: z.literal(true),
        messages: z
          .array(
            CreateEmailEdgeSyncSchema.omit({
              webhookSignatureHex: true,
              idempotencyKey: true,
            }).extend({ channel: z.literal(channel) }),
          )
          .max(50),
        deleted: z
          .array(z.object({ id: z.uuid(), messageId: z.string().min(1) }))
          .max(50),
      })
      .safeParse(res.ok ? await res.json().catch(() => null) : null);
    if (!page.success) {
      throw new ServiceUnavailableException(
        'Invalid or unauthorized mailbox delta',
      );
    }
    const key = (messageId: string) =>
      'r25:' +
      createHash('sha256')
        .update(JSON.stringify([tenantId, mailbox, channel, messageId]))
        .digest('hex');
    const redact = (value: string) =>
      value.replace(
        /(?:bearer\s+|(?:password|token|secret)\s*[:=]\s*)[^\s,;]+/gi,
        '[redacted]',
      );
    const records = [];
    for (const message of page.data.messages) {
      const saved = await this.ingestEmailSync(principal, {
        ...message,
        idempotencyKey: key(message.messageId),
        subject: redact(message.subject),
        bodyText: redact(message.bodyText),
      });
      records.push({ id: saved.record.id, messageId: message.messageId });
    }
    for (const deleted of page.data.deleted) {
      const record = await this.stateRepo.findById(
        FEATURE_CODE,
        tenantId,
        deleted.id,
      );
      if (!record) {
        continue;
      }
      if (record.idempotencyKey !== key(deleted.messageId)) {
        throw new BadRequestException('Mailbox record mismatch');
      }
      await this.deleteSync(principal, deleted.id);
    }
    const checkpoint = await call('checkpoint', {
      nextCursor: page.data.nextCursor,
      records,
    });
    if (!checkpoint.ok) {
      throw new ServiceUnavailableException('Cursor not committed');
    }
    return { records, nextCursor: page.data.nextCursor };
  }

  public async ingestEmailSync(
    principal: R26AuthenticatedPrincipal,
    rawInput: unknown,
  ): Promise<IngestEmailSyncResult> {
    const startedAtMs = performance.now();
    const input: CreateEmailEdgeSyncInput = parseOrThrowBadRequest(
      CreateEmailEdgeSyncSchema,
      rawInput,
      'email edge sync creation',
    );

    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const config = this.envService.getValidatedConfig();
    let webhookVerified = false;
    if (input.channel === 'WEBHOOK_INBOUND') {
      const signingPayload = buildEmailWebhookSigningPayload({
        channel: input.channel,
        messageId: input.messageId,
        senderEmail: input.senderEmail,
        recipients: input.recipients,
        subject: input.subject,
        bodyText: input.bodyText,
      });
      const providedSignature = input.webhookSignatureHex ?? '';
      if (
        !verifyHmacSha256(
          config.signingSecret,
          signingPayload,
          providedSignature,
        )
      ) {
        throw new UnauthorizedException({
          code: 'INVALID_WEBHOOK_SIGNATURE',
          message:
            'Missing or invalid HMAC-SHA256 webhook signature for WEBHOOK_INBOUND channel',
          retryable: false,
        });
      }
      webhookVerified = true;
    }

    const degradedMode = await this.resilienceGuard.isTenantDegraded(
      principal.tenantId,
    );
    const encryptedBody = encryptAes256Gcm(
      config.encryptionSecret,
      input.bodyText,
    );
    const bodySha256 = createHash('sha256')
      .update(input.bodyText, 'utf8')
      .digest('hex');
    const extractedEntities = extractEmailEntitiesDeterministic(
      input.subject,
      input.bodyText,
      degradedMode,
    );

    const fallbackEnvelope = degradedMode
      ? buildSes2FallbackEnvelope(
          'Tenant email edge sync executed via [SES-2] deterministic heuristic fallback',
          startedAtMs,
        )
      : null;

    const payload: EmailEdgeSyncPersistedPayload = {
      channel: input.channel,
      messageId: input.messageId,
      senderEmail: input.senderEmail,
      recipients: input.recipients,
      subject: input.subject,
      encryptedBody,
      bodySha256,
      bodyLengthBytes: Buffer.byteLength(input.bodyText, 'utf8'),
      webhookVerified,
      extractionMode: degradedMode
        ? 'DEGRADED_HEURISTIC'
        : 'STANDARD_DETERMINISTIC',
      extractedEntities,
      reviewDisposition: null,
      fallbackEnvelope,
    };

    const status: R26StateStatus = degradedMode ? 'DEGRADED' : 'ACTIVE';
    const stage = degradedMode
      ? 'DEGRADED_HEURISTIC_FALLBACK'
      : 'ENCRYPTED_AND_EXTRACTED';
    const idempotencyKey =
      input.idempotencyKey ?? `f04:${input.channel}:${input.messageId}`;

    let upsert: Awaited<ReturnType<typeof this.stateRepo.createIdempotent>>;
    try {
      upsert = await this.stateRepo.createIdempotent(FEATURE_CODE, {
        requestPayload: { ...input },
        tenantId: principal.tenantId,
        idempotencyKey,
        actorId: principal.actorId,
        status,
        payloadJson: payload as unknown as Record<string, unknown>,
        stage,
        unitsConsumed: degradedMode ? 1 : 2,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        await this.resilienceGuard.recordFailure(principal.tenantId);
      }
      throw error;
    }

    if (!degradedMode) {
      await this.resilienceGuard.recordSuccess(principal.tenantId);
    }

    const latencyMs = measureLatencyMs(startedAtMs);
    const event = buildCloudEvent({
      eventType: CLOUD_EVENT_TYPE,
      source: CLOUD_EVENT_SOURCE,
      subject: upsert.record.id,
      data: {
        action: upsert.replayed ? 'EMAIL_SYNC_REPLAYED' : 'EMAIL_SYNC_INGESTED',
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        channel: input.channel,
        messageId: input.messageId,
        status: upsert.record.status,
        version: upsert.record.version,
        webhookVerified,
        degradedFallbackUsed: degradedMode,
        latencyMs,
      },
    });

    return {
      record: upsert.record,
      replayed: upsert.replayed,
      checkpointId: upsert.checkpointId,
      degradedFallbackUsed: degradedMode,
      fallbackEnvelope,
      latencyMs,
      event,
    };
  }

  public async listSyncs(
    principal: R26AuthenticatedPrincipal,
    rawQuery?: unknown,
  ): Promise<ListEmailSyncsResult> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const parsedQuery = parseOrThrowBadRequest(
      ListEmailEdgeSyncQuerySchema,
      rawQuery ?? {},
      'email edge sync list query',
    );
    const items = await this.stateRepo.listByTenant(
      FEATURE_CODE,
      principal.tenantId,
      parsedQuery.limit,
    );

    return {
      items,
      count: items.length,
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }

  public async getSyncById(
    principal: R26AuthenticatedPrincipal,
    id: string,
  ): Promise<GetEmailSyncResult> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const record = await this.stateRepo.findById(
      FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} resource ${id} not found for tenant`,
      });
    }

    const checkpoints = await this.stateRepo.listCheckpoints(
      FEATURE_CODE,
      principal.tenantId,
      id,
    );

    return {
      record,
      checkpoints,
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }

  public async updateSync(
    principal: R26AuthenticatedPrincipal,
    id: string,
    rawInput: unknown,
  ): Promise<UpdateEmailSyncResult> {
    const startedAtMs = performance.now();
    const input: UpdateEmailEdgeSyncInput = parseOrThrowBadRequest(
      UpdateEmailEdgeSyncSchema,
      rawInput,
      'email edge sync update',
    );

    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const existing = await this.stateRepo.findById(
      FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} resource ${id} not found for tenant`,
      });
    }

    const existingPayload =
      existing.payloadJson as unknown as EmailEdgeSyncPersistedPayload;
    const mergedEntities: ExtractedEmailEntities = input.extractedEntities
      ? {
          intent:
            input.extractedEntities.intent ??
            existingPayload.extractedEntities.intent,
          confidence:
            input.extractedEntities.confidence ??
            existingPayload.extractedEntities.confidence,
          dealSignals:
            input.extractedEntities.dealSignals ??
            existingPayload.extractedEntities.dealSignals,
          actionItems:
            input.extractedEntities.actionItems ??
            existingPayload.extractedEntities.actionItems,
          sourceSpans:
            input.extractedEntities.sourceSpans ??
            existingPayload.extractedEntities.sourceSpans,
        }
      : existingPayload.extractedEntities;

    const nextPayload: EmailEdgeSyncPersistedPayload = {
      ...existingPayload,
      extractedEntities: mergedEntities,
      reviewDisposition:
        input.reviewDisposition ?? existingPayload.reviewDisposition ?? null,
    };

    const updated = await this.stateRepo.updateOptimistic(FEATURE_CODE, {
      tenantId: principal.tenantId,
      id,
      actorId: principal.actorId,
      expectedVersion: input.expectedVersion,
      status: input.status,
      payloadJson: nextPayload as unknown as Record<string, unknown>,
      stage: input.reviewDisposition
        ? `REVIEW_${input.reviewDisposition}`
        : 'SYNC_UPDATED',
      unitsConsumed: 1,
    });

    const latencyMs = measureLatencyMs(startedAtMs);
    const event = buildCloudEvent({
      eventType: CLOUD_EVENT_TYPE,
      source: CLOUD_EVENT_SOURCE,
      subject: updated.id,
      data: {
        action: 'EMAIL_SYNC_UPDATED',
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        status: updated.status,
        version: updated.version,
        reviewDisposition: nextPayload.reviewDisposition,
        latencyMs,
      },
    });

    return {
      record: updated,
      latencyMs,
      event,
    };
  }

  public async deleteSync(
    principal: R26AuthenticatedPrincipal,
    id: string,
  ): Promise<DeleteEmailSyncResult> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const deletion = await this.stateRepo.deleteCascading(
      FEATURE_CODE,
      principal.tenantId,
      id,
      principal.actorId,
    );

    const latencyMs = measureLatencyMs(startedAtMs);
    const event = buildCloudEvent({
      eventType: CLOUD_EVENT_TYPE,
      source: CLOUD_EVENT_SOURCE,
      subject: id,
      data: {
        action: 'EMAIL_SYNC_DELETED',
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        checkpointsRemoved: deletion.checkpointsRemoved,
        latencyMs,
      },
    });

    return {
      ...deletion,
      latencyMs,
      event,
    };
  }

  public async streamProgressSse(
    principal: R26AuthenticatedPrincipal,
    id: string,
  ): Promise<string> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const record = await this.stateRepo.findById(
      FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} resource ${id} not found for tenant`,
      });
    }

    const checkpoints = await this.stateRepo.listCheckpoints(
      FEATURE_CODE,
      principal.tenantId,
      id,
    );

    const frames: { id: string; event: string; data: unknown }[] =
      checkpoints.map((ckpt) => ({
        id: ckpt.id,
        event: 'checkpoint',
        data: {
          sequenceNo: ckpt.sequenceNo,
          stage: ckpt.stage,
          digestSha256: ckpt.digestSha256,
          createdAt: ckpt.createdAt,
        },
      }));

    frames.push({
      id: `${record.id}:v${record.version}`,
      event: 'sync.status',
      data: {
        id: record.id,
        tenantId: record.tenantId,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
        latencyMs: measureLatencyMs(startedAtMs),
      },
    });

    return formatSseStream(frames);
  }

  public async setTenantDegraded(
    principal: R26AuthenticatedPrincipal,
    rawInput: unknown,
  ): Promise<DegradedModeResult> {
    const startedAtMs = performance.now();
    const input = parseOrThrowBadRequest(
      DegradedModeToggleSchema,
      rawInput,
      'degraded mode toggle',
    );

    await this.resilienceGuard.setTenantDegraded(
      principal.tenantId,
      input.degraded,
    );

    return {
      tenantId: principal.tenantId,
      degraded: input.degraded,
      updatedBy: principal.actorId,
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }

  public async getUsageSummary(
    principal: R26AuthenticatedPrincipal,
  ): Promise<EmailSyncUsageSummaryResult> {
    const startedAtMs = performance.now();
    await this.resilienceGuard.assertRateLimit(principal.tenantId);

    const summary = await this.stateRepo.getUsageSummary(
      FEATURE_CODE,
      principal.tenantId,
    );

    return {
      featureCode: FEATURE_CODE,
      tenantId: principal.tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
      latencyMs: measureLatencyMs(startedAtMs),
    };
  }

  public decryptBodyEnvelope(envelope: R26EncryptedEnvelope): string {
    const config = this.envService.getValidatedConfig();
    return decryptAes256Gcm(config.encryptionSecret, envelope);
  }
}
