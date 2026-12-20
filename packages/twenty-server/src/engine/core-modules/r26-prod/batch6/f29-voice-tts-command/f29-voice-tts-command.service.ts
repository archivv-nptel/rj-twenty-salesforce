import { createHash } from 'node:crypto';
import {
  HttpException,
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F29_EVENT_TYPE,
  F29_TTFA_SLA_MS,
  type AudioCodec,
  type CreateVoiceTtsSessionInput,
  type TtsPlanInput,
  type UpdateVoiceTtsSessionInput,
  type VadConfig,
  type VoiceCommandInput,
} from 'src/engine/core-modules/r26-prod/batch6/f29-voice-tts-command/f29-voice-tts-command.schema';
import { TypeOrmR26Batch6StateRepository } from 'src/engine/core-modules/r26-prod/batch6/repositories/r26-batch6-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F29' as const;

const CODEC_BYTES_PER_SECOND: Readonly<Record<AudioCodec, number>> = {
  pcm_16k: 32_000,
  pcm_24k: 48_000,
  opus_16k: 3_000,
  opus_24k: 4_000,
};

const CHARS_PER_SECOND_BY_LANG: Readonly<Record<string, number>> = {
  en: 14.5,
  es: 15.0,
  fr: 14.0,
  de: 13.5,
  hi: 12.0,
  ja: 7.5,
  zh: 6.5,
};

export type VadSpeechSegment = {
  startMs: number;
  endMs: number;
  peakProb: number;
};

export type TtsAudioChunkPlan = {
  index: number;
  text: string;
  charCount: number;
  estimatedDurationMs: number;
  estimatedBytes: number;
  sha256: string;
};

export type StreamingTtsPlanResult = {
  locale: string;
  codec: AudioCodec;
  totalChunks: number;
  totalEstimatedDurationMs: number;
  totalEstimatedBytes: number;
  ttfaMs: number;
  ttfaSlaMs: number;
  slaMet: boolean;
  chunks: TtsAudioChunkPlan[];
};

export type VoiceCommandIntentType =
  | 'create_task'
  | 'log_call'
  | 'update_stage'
  | 'summarize_account'
  | 'unknown';

export type VoiceCommandIntentResult = {
  intent: VoiceCommandIntentType;
  locale: string;
  confidence: number;
  normalizedTranscript: string;
  entities: Record<string, string>;
};

export function segmentVadFrames(
  frameProbabilities: readonly number[],
  frameDurationMs: number,
  speechThreshold: number,
  silenceHangMs: number,
  minSpeechMs: number,
): VadSpeechSegment[] {
  if (!Array.isArray(frameProbabilities) || frameProbabilities.length === 0) {
    return [];
  }
  if (frameDurationMs <= 0) {
    throw new BadRequestException({
      code: 'INVALID_VAD_FRAME_DURATION',
      message: 'frameDurationMs must be a positive number',
    });
  }

  const hangFrames = Math.max(0, Math.floor(silenceHangMs / frameDurationMs));
  const segments: VadSpeechSegment[] = [];

  let inSpeech = false;
  let startFrame = 0;
  let lastSpeechFrame = 0;
  let silenceRun = 0;
  let peakProb = 0;

  for (let i = 0; i < frameProbabilities.length; i += 1) {
    const rawProb = frameProbabilities[i];
    const prob = Number.isFinite(rawProb)
      ? Math.min(1, Math.max(0, rawProb))
      : 0;

    if (prob >= speechThreshold) {
      if (!inSpeech) {
        inSpeech = true;
        startFrame = i;
        peakProb = prob;
      } else if (prob > peakProb) {
        peakProb = prob;
      }
      lastSpeechFrame = i;
      silenceRun = 0;
    } else if (inSpeech) {
      silenceRun += 1;
      if (silenceRun > hangFrames) {
        const startMs = startFrame * frameDurationMs;
        const endMs = (lastSpeechFrame + 1) * frameDurationMs;
        if (endMs - startMs >= minSpeechMs) {
          segments.push({
            startMs,
            endMs,
            peakProb: Number(peakProb.toFixed(4)),
          });
        }
        inSpeech = false;
        silenceRun = 0;
        peakProb = 0;
      }
    }
  }

  if (inSpeech) {
    const startMs = startFrame * frameDurationMs;
    const endMs = (lastSpeechFrame + 1) * frameDurationMs;
    if (endMs - startMs >= minSpeechMs) {
      segments.push({
        startMs,
        endMs,
        peakProb: Number(peakProb.toFixed(4)),
      });
    }
  }

  return segments;
}

function splitTextIntoChunks(text: string, maxCharsPerChunk: number): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length === 0) {
    return [];
  }
  const sentences = normalized.split(/(?<=[.!?।])\s+/);
  const chunks: string[] = [];
  let current = '';

  const flushCurrent = () => {
    if (current.length > 0) {
      chunks.push(current);
      current = '';
    }
  };

  for (const sentence of sentences) {
    if (sentence.length <= maxCharsPerChunk) {
      const candidate =
        current.length === 0 ? sentence : `${current} ${sentence}`;
      if (candidate.length <= maxCharsPerChunk) {
        current = candidate;
      } else {
        flushCurrent();
        current = sentence;
      }
      continue;
    }

    flushCurrent();
    const words = sentence.split(' ');
    for (const word of words) {
      if (word.length > maxCharsPerChunk) {
        flushCurrent();
        for (let offset = 0; offset < word.length; offset += maxCharsPerChunk) {
          chunks.push(word.slice(offset, offset + maxCharsPerChunk));
        }
        continue;
      }
      const candidate = current.length === 0 ? word : `${current} ${word}`;
      if (candidate.length <= maxCharsPerChunk) {
        current = candidate;
      } else {
        flushCurrent();
        current = word;
      }
    }
  }

  flushCurrent();
  return chunks;
}

export function planStreamingAudioChunks(
  text: string,
  locale: string,
  codec: AudioCodec,
  maxCharsPerChunk: number,
  ttfaSlaMs: number = F29_TTFA_SLA_MS,
): StreamingTtsPlanResult {
  const startMs = performance.now();
  const normalizedText = text.replace(/\s+/g, ' ').trim();
  if (normalizedText.length === 0) {
    throw new BadRequestException({
      code: 'EMPTY_TTS_TEXT',
      message: 'Synthesis text must not be empty',
    });
  }
  if (maxCharsPerChunk < 1) {
    throw new BadRequestException({
      code: 'INVALID_CHUNK_SIZE',
      message: 'maxCharsPerChunk must be >= 1',
    });
  }

  const langPrefix = locale.split('-')[0].toLowerCase();
  const charsPerSecond = CHARS_PER_SECOND_BY_LANG[langPrefix] ?? 14.0;
  const bytesPerSecond = CODEC_BYTES_PER_SECOND[codec];

  const textChunks = splitTextIntoChunks(normalizedText, maxCharsPerChunk);
  let ttfaMs = 0;

  const chunks: TtsAudioChunkPlan[] = textChunks.map((chunkText, index) => {
    const estimatedDurationMs = Math.max(
      120,
      Math.round((chunkText.length / charsPerSecond) * 1000),
    );
    const estimatedBytes = Math.max(
      1,
      Math.round((estimatedDurationMs / 1000) * bytesPerSecond),
    );
    const sha256 = createHash('sha256')
      .update(`${locale}::${codec}::${index}::${chunkText}`, 'utf8')
      .digest('hex');

    if (index === 0) {
      ttfaMs = Number((performance.now() - startMs).toFixed(4));
    }

    return {
      index,
      text: chunkText,
      charCount: chunkText.length,
      estimatedDurationMs,
      estimatedBytes,
      sha256,
    };
  });

  if (chunks.length === 0) {
    ttfaMs = Number((performance.now() - startMs).toFixed(4));
  }

  const totalEstimatedDurationMs = chunks.reduce(
    (sum, chunk) => sum + chunk.estimatedDurationMs,
    0,
  );
  const totalEstimatedBytes = chunks.reduce(
    (sum, chunk) => sum + chunk.estimatedBytes,
    0,
  );

  return {
    locale,
    codec,
    totalChunks: chunks.length,
    totalEstimatedDurationMs,
    totalEstimatedBytes,
    ttfaMs,
    ttfaSlaMs,
    slaMet: ttfaMs < ttfaSlaMs,
    chunks,
  };
}

export function parseVoiceCommandIntent(
  transcript: string,
  locale: string,
): VoiceCommandIntentResult {
  const normalized = transcript.replace(/\s+/g, ' ').trim();
  const lower = normalized.toLowerCase();
  const entities: Record<string, string> = {};

  const createTaskMatch =
    /\b(?:create\s+(?:a\s+)?task|add\s+(?:a\s+)?task|remind\s+me\s+to|crear\s+tarea|cr[eé]er\s+(?:une\s+)?t[aâ]che|aufgabe\s+erstellen)\b\s*(?:to\s+|for\s+|para\s+|pour\s+)?(.+)?/i.exec(
      normalized,
    );
  if (createTaskMatch) {
    const title = (createTaskMatch[1] ?? '').trim();
    if (title.length > 0) {
      entities.title = title;
    }
    const dueMatch =
      /\b(today|tomorrow|next\s+week|monday|tuesday|wednesday|thursday|friday|hoy|ma[ñn]ana)\b/i.exec(
        lower,
      );
    if (dueMatch) {
      entities.duePhrase = dueMatch[1];
    }
    return {
      intent: 'create_task',
      locale,
      confidence: title.length > 0 ? 0.94 : 0.78,
      normalizedTranscript: normalized,
      entities,
    };
  }

  const logCallMatch =
    /\b(?:log\s+(?:a\s+)?call|record\s+(?:a\s+)?call|registrar\s+llamada|journaliser\s+(?:un\s+)?appel|anruf\s+protokollieren)\b\s*(?:with\s+|to\s+|con\s+|avec\s+)?(.+)?/i.exec(
      normalized,
    );
  if (logCallMatch) {
    const contact = (logCallMatch[1] ?? '').trim();
    if (contact.length > 0) {
      const splitNotes = contact.split(/\b(?:about|regarding|notes?:)\b/i);
      const primaryContact = (splitNotes[0] ?? '').trim();
      if (primaryContact.length > 0) {
        entities.contact = primaryContact;
      }
      if (splitNotes.length > 1) {
        const notes = splitNotes.slice(1).join(' ').trim();
        if (notes.length > 0) {
          entities.notes = notes;
        }
      }
    }
    return {
      intent: 'log_call',
      locale,
      confidence: contact.length > 0 ? 0.92 : 0.76,
      normalizedTranscript: normalized,
      entities,
    };
  }

  const updateStageMatch =
    /\b(?:update\s+stage|move\s+(?:deal|opportunity)\s+to|set\s+stage\s+to|cambiar\s+etapa|stage\s+to)\b\s*(.+)?/i.exec(
      normalized,
    );
  if (updateStageMatch) {
    const remainder = (updateStageMatch[1] ?? '').trim();
    const forSplit = remainder.split(/\b(?:for|on|en)\b/i);
    const stageCandidate = (forSplit[0] ?? '')
      .replace(/^(?:to|a)\s+/i, '')
      .trim();
    if (stageCandidate.length > 0) {
      entities.stage = stageCandidate;
    }
    if (forSplit.length > 1) {
      const dealName = forSplit.slice(1).join(' ').trim();
      if (dealName.length > 0) {
        entities.deal = dealName;
      }
    }
    return {
      intent: 'update_stage',
      locale,
      confidence: stageCandidate.length > 0 ? 0.9 : 0.72,
      normalizedTranscript: normalized,
      entities,
    };
  }

  const summarizeAccountMatch =
    /\b(?:summarize\s+(?:the\s+)?account|account\s+summary|brief\s+me\s+on|resumir\s+cuenta|r[eé]sumer\s+(?:le\s+)?compte|konto\s+zusammenfassen)\b\s*(?:for\s+|of\s+|de\s+|pour\s+)?(.+)?/i.exec(
      normalized,
    );
  if (summarizeAccountMatch) {
    const accountName = (summarizeAccountMatch[1] ?? '').trim();
    if (accountName.length > 0) {
      entities.account = accountName;
    }
    return {
      intent: 'summarize_account',
      locale,
      confidence: accountName.length > 0 ? 0.93 : 0.77,
      normalizedTranscript: normalized,
      entities,
    };
  }

  return {
    intent: 'unknown',
    locale,
    confidence: 0.2,
    normalizedTranscript: normalized,
    entities,
  };
}

@Injectable()
export class R26F29VoiceTtsCommandService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch6StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: FEATURE_CODE, tenantId, degraded };
  }

  public analyzeVad(tenantId: string, input: VadConfig) {
    this.resilience.assertRateLimit(tenantId);
    const segments = segmentVadFrames(
      input.frameProbabilities,
      input.frameDurationMs,
      input.speechThreshold,
      input.silenceHangMs,
      input.minSpeechMs,
    );
    return {
      feature: FEATURE_CODE,
      segmentCount: segments.length,
      segments,
    };
  }

  public planTts(tenantId: string, input: TtsPlanInput) {
    this.resilience.assertRateLimit(tenantId);
    const plan = planStreamingAudioChunks(
      input.text,
      input.locale,
      input.codec,
      input.maxCharsPerChunk,
      F29_TTFA_SLA_MS,
    );
    return {
      feature: FEATURE_CODE,
      plan,
    };
  }

  public parseIntent(tenantId: string, input: VoiceCommandInput) {
    this.resilience.assertRateLimit(tenantId);
    const parsed = parseVoiceCommandIntent(input.transcript, input.locale);
    return {
      feature: FEATURE_CODE,
      parsed,
    };
  }

  public async createSession(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateVoiceTtsSessionInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const ttsPlan = planStreamingAudioChunks(
      input.text,
      input.locale,
      input.codec,
      input.maxCharsPerChunk,
      input.ttfaSlaMs,
    );

    const vadSegments = input.vad
      ? segmentVadFrames(
          input.vad.frameProbabilities,
          input.vad.frameDurationMs,
          input.vad.speechThreshold,
          input.vad.silenceHangMs,
          input.vad.minSpeechMs,
        )
      : [];

    const commandIntent = input.transcript
      ? parseVoiceCommandIntent(input.transcript, input.locale)
      : null;

    const sessionSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${input.sessionKey}:${input.locale}:${input.codec}:${ttsPlan.totalChunks}`,
    );

    const payloadJson: Record<string, unknown> = {
      sessionKey: input.sessionKey,
      text: input.text,
      locale: input.locale,
      codec: input.codec,
      maxCharsPerChunk: input.maxCharsPerChunk,
      ttfaSlaMs: input.ttfaSlaMs,
      ttsPlan,
      vadSegments,
      commandIntent,
      sessionSignatureHmac,
      degradedFallback: isDegraded,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        stage: isDegraded ? 'DEGRADED_FALLBACK' : 'TTS_SESSION_PLANNED',
        unitsConsumed: Math.max(1, ttsPlan.totalChunks),
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F29_EVENT_TYPE,
      source: '/api/v2/r26/f29/voice-tts-command',
      subject: result.record.id,
      data: {
        tenantId,
        sessionKey: input.sessionKey,
        locale: input.locale,
        codec: input.codec,
        totalChunks: ttsPlan.totalChunks,
        intent: commandIntent ? commandIntent.intent : null,
        replayed: result.replayed,
      },
    });

    const serverLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const baseResponse = {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      ttsPlan,
      vadSegments,
      commandIntent,
      sessionSignatureHmac,
      event,
      serverLatencyMs,
    };

    if (isDegraded) {
      return {
        ...baseResponse,
        fallback: buildSes2FallbackEnvelope(
          'R26-F29 serving deterministic local PCM chunk plan in degraded mode',
          startMs,
        ),
      };
    }

    return baseResponse;
  }

  public async getSession(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F29 voice/TTS session ${id} not found`,
      });
    }
    return record;
  }

  public async listSessions(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async updateSession(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateVoiceTtsSessionInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getSession(tenantId, id);
    const prev = existing.payloadJson;

    const nextText = input.text ?? String(prev.text ?? '');
    const nextLocale = input.locale ?? String(prev.locale ?? 'en-US');
    const nextCodec = (input.codec ?? prev.codec ?? 'opus_24k') as AudioCodec;
    const nextMaxChars =
      input.maxCharsPerChunk ?? Number(prev.maxCharsPerChunk ?? 180);
    const ttfaSlaMs = Number(prev.ttfaSlaMs ?? F29_TTFA_SLA_MS);

    const nextTtsPlan = planStreamingAudioChunks(
      nextText,
      nextLocale,
      nextCodec,
      nextMaxChars,
      ttfaSlaMs,
    );

    const nextVadSegments = input.vad
      ? segmentVadFrames(
          input.vad.frameProbabilities,
          input.vad.frameDurationMs,
          input.vad.speechThreshold,
          input.vad.silenceHangMs,
          input.vad.minSpeechMs,
        )
      : ((prev.vadSegments as VadSpeechSegment[]) ?? []);

    const nextCommandIntent = input.transcript
      ? parseVoiceCommandIntent(input.transcript, nextLocale)
      : ((prev.commandIntent as VoiceCommandIntentResult | null) ?? null);

    const sessionSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${String(prev.sessionKey ?? '')}:${nextLocale}:${nextCodec}:${nextTtsPlan.totalChunks}`,
    );

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: 'TTS_SESSION_UPDATED',
      payloadJson: {
        ...prev,
        text: nextText,
        locale: nextLocale,
        codec: nextCodec,
        maxCharsPerChunk: nextMaxChars,
        ttsPlan: nextTtsPlan,
        vadSegments: nextVadSegments,
        commandIntent: nextCommandIntent,
        sessionSignatureHmac,
      },
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      ttsPlan: nextTtsPlan,
      vadSegments: nextVadSegments,
      commandIntent: nextCommandIntent,
      event: buildCloudEvent({
        eventType: F29_EVENT_TYPE,
        source: '/api/v2/r26/f29/voice-tts-command',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          locale: nextLocale,
          codec: nextCodec,
          totalChunks: nextTtsPlan.totalChunks,
        },
      }),
    };
  }

  public async deleteSession(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getSession(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F29_EVENT_TYPE,
        data: {
          checkpointId: cp.id,
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
        },
      })),
    );
  }

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.getUsageSummary(FEATURE_CODE, tenantId);
  }
}
