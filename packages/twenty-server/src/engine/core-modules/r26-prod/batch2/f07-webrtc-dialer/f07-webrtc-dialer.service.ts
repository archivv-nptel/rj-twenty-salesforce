import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  Optional,
  ServiceUnavailableException,
  HttpException,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  canonicalJson,
  computeHmacSha256,
  formatSseStream,
  R26TenantResilienceGuard,
  verifyHmacSha256,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateWebRtcDialerSessionInput,
  type UpdateWebRtcDialerSessionInput,
  type WebhookDispatchTargetInput,
} from 'src/engine/core-modules/r26-prod/batch2/f07-webrtc-dialer/f07-webrtc-dialer.schema';
import { TypeOrmR26Batch2StateRepository } from 'src/engine/core-modules/r26-prod/batch2/repositories/r26-batch2-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export interface F07BackoffAttempt {
  attempt: number;
  exponentialDelayMs: number;
  deterministicJitterMs: number;
  totalDelayMs: number;
}

export type F07TargetCircuitState = 'CLOSED' | 'OPEN';

export interface F07SignedWebhookDispatch {
  targetUrl: string;
  signatureHeader: 'x-r26-signature-sha256';
  signatureHex: string;
  signedPayload: string;
  circuitState: F07TargetCircuitState;
  consecutiveFailures: number;
  dispatchAllowed: boolean;
  backoffSchedule: F07BackoffAttempt[];
}

export interface F07OperationResponse {
  feature: 'R26-F07';
  record: R26StateRow;
  replayed: boolean;
  cloudEvent: R26CloudEvent;
  webhookDispatch: F07SignedWebhookDispatch;
  latencyMs: number;
  fallback?: R26Ses2FallbackEnvelope;
}

const FEATURE_CODE = 'R26-F07' as const;
const EVENT_TYPE = 'com.meridian.r26.r27_embedded_webrtc_sales_dialer.v1';
const EVENT_SOURCE =
  '/api/v2/rj_twenty_salesforce/r27-embedded-webrtc-sales-dialer';
const TARGET_CIRCUIT_FAILURE_THRESHOLD = 5;

@Injectable()
export class R26F07WebRtcDialerService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly store: TypeOrmR26Batch2StateRepository,
    @Optional() private readonly envService?: R26ProdEnvService,
  ) {}

  public setTenantDegraded(
    tenantId: string,
    degraded: boolean,
  ): {
    tenantId: string;
    degraded: boolean;
  } {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { tenantId, degraded };
  }

  public computeBackoffSchedule(
    targetUrl: string,
    maxAttempts: number,
    baseDelayMs: number,
    maxJitterMs: number,
  ): F07BackoffAttempt[] {
    const schedule: F07BackoffAttempt[] = [];
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const exponentialDelayMs = baseDelayMs * 2 ** attempt;
      const digestHex = createHash('sha256')
        .update(`${targetUrl}|attempt:${attempt}`)
        .digest('hex');
      const jitterSeed = Number.parseInt(digestHex.slice(0, 8), 16);
      const deterministicJitterMs =
        maxJitterMs === 0 ? 0 : jitterSeed % (maxJitterMs + 1);
      schedule.push({
        attempt: attempt + 1,
        exponentialDelayMs,
        deterministicJitterMs,
        totalDelayMs: exponentialDelayMs + deterministicJitterMs,
      });
    }
    return schedule;
  }

  public verifyWebhookSignature(
    signedPayload: string,
    signatureHex: string,
  ): boolean {
    const signingSecret = this.resolveSigningSecret();
    return verifyHmacSha256(signingSecret, signedPayload, signatureHex);
  }

  public async createSession(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateWebRtcDialerSessionInput,
  ): Promise<F07OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    this.validateDialerDomainRules(
      input.callerNumber,
      input.calleeNumber,
      input.recordingConsent.dualPartyRequired,
      input.recordingConsent.granted,
    );

    const signingSecret = this.resolveSigningSecret();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const circuitState = this.evaluateTargetCircuitState(
      input.webhookTarget.consecutiveFailures,
    );
    const backoffSchedule = this.computeBackoffSchedule(
      input.webhookTarget.url,
      input.webhookTarget.maxAttempts,
      input.webhookTarget.baseDelayMs,
      input.webhookTarget.maxJitterMs,
    );

    const status: R26StateStatus = isDegraded
      ? 'DEGRADED'
      : circuitState === 'OPEN'
        ? 'PENDING'
        : 'ACTIVE';

    const payloadJson: Record<string, unknown> = {
      sessionLabel: input.sessionLabel,
      direction: input.direction,
      callerNumber: input.callerNumber,
      calleeNumber: input.calleeNumber,
      sipTargetUri: input.sipTargetUri,
      iceServers: input.iceServers,
      recordingConsent: input.recordingConsent,
      crmContactId: input.crmContactId ?? null,
      callState: 'INITIATED',
      durationSeconds: 0,
      webhookTarget: input.webhookTarget,
      webhookCircuitState: circuitState,
      backoffSchedule,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_WEBRTC_QUEUE_QUEUED'
          : 'WEBRTC_SESSION_SIGNALED',
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
    const { record, replayed } = idempotentResult;

    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${record.id}`,
      data: {
        id: record.id,
        status: record.status,
        replayed,
        direction: input.direction,
        callerNumber: input.callerNumber,
        calleeNumber: input.calleeNumber,
        sipTargetUri: input.sipTargetUri,
        recordingConsentGranted: input.recordingConsent.granted,
        circuitState,
        auditChecksum: record.auditChecksum,
      },
    });

    const webhookDispatch = this.buildSignedWebhookDispatch(
      signingSecret,
      cloudEvent,
      input.webhookTarget,
      circuitState,
      backoffSchedule,
      isDegraded,
    );

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    return {
      feature: FEATURE_CODE,
      record,
      replayed,
      cloudEvent,
      webhookDispatch,
      latencyMs,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R27 WebRTC signaling/webhook relay degraded; durable queue fallback persisted',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async listSessions(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getSessionById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.findById(FEATURE_CODE, tenantId, id);
  }

  public async updateSession(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateWebRtcDialerSessionInput,
  ): Promise<F07OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const signingSecret = this.resolveSigningSecret();
    const existing = await this.store.findById(FEATURE_CODE, tenantId, id);
    const existingPayload = (existing?.payloadJson ?? {}) as Record<
      string,
      unknown
    >;

    const existingWebhook = existingPayload.webhookTarget as
      | WebhookDispatchTargetInput
      | undefined;

    const baseWebhook: WebhookDispatchTargetInput = input.webhookTarget ??
      existingWebhook ?? {
        url: 'https://webhooks.invalid.local/r27-dialer',
        maxAttempts: 5,
        baseDelayMs: 1000,
        maxJitterMs: 250,
        consecutiveFailures: 0,
      };

    const nextConsecutiveFailures = input.simulateDeliveryFailure
      ? baseWebhook.consecutiveFailures + 1
      : baseWebhook.consecutiveFailures;

    const mergedWebhook: WebhookDispatchTargetInput = {
      ...baseWebhook,
      consecutiveFailures: nextConsecutiveFailures,
    };

    if (
      input.recordingConsent?.dualPartyRequired &&
      !input.recordingConsent.granted
    ) {
      throw new BadRequestException({
        code: 'RECORDING_CONSENT_REQUIRED',
        message:
          'Dual-party recording consent must be granted before updating call session',
      });
    }

    const circuitState = this.evaluateTargetCircuitState(
      mergedWebhook.consecutiveFailures,
    );
    const backoffSchedule = this.computeBackoffSchedule(
      mergedWebhook.url,
      mergedWebhook.maxAttempts,
      mergedWebhook.baseDelayMs,
      mergedWebhook.maxJitterMs,
    );
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const updated = await this.store.updateOptimistic(FEATURE_CODE, {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? (isDegraded ? 'DEGRADED' : undefined),
      payloadJson: {
        ...existingPayload,
        ...(input.sessionLabel ? { sessionLabel: input.sessionLabel } : {}),
        ...(input.callState ? { callState: input.callState } : {}),
        ...(input.durationSeconds !== undefined
          ? { durationSeconds: input.durationSeconds }
          : {}),
        ...(input.recordingConsent
          ? { recordingConsent: input.recordingConsent }
          : {}),
        webhookTarget: mergedWebhook,
        webhookCircuitState: circuitState,
        backoffSchedule,
      },
      stage:
        circuitState === 'OPEN'
          ? 'WEBHOOK_TARGET_CIRCUIT_OPEN'
          : 'WEBRTC_SESSION_UPDATED',
      unitsConsumed: 1,
    });

    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${updated.id}`,
      data: {
        id: updated.id,
        version: updated.version,
        status: updated.status,
        circuitState,
        consecutiveFailures: mergedWebhook.consecutiveFailures,
        auditChecksum: updated.auditChecksum,
      },
    });

    const webhookDispatch = this.buildSignedWebhookDispatch(
      signingSecret,
      cloudEvent,
      mergedWebhook,
      circuitState,
      backoffSchedule,
      isDegraded,
    );

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    return {
      feature: FEATURE_CODE,
      record: updated,
      replayed: false,
      cloudEvent,
      webhookDispatch,
      latencyMs,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R27 WebRTC signaling/webhook relay degraded during update',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async deleteSession(
    tenantId: string,
    actorId: string,
    id: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamProgressSse(
    tenantId: string,
    id: string,
  ): Promise<string | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    const record = await this.store.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      return null;
    }
    const checkpoints = await this.store.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream([
      ...checkpoints.map((ckpt) => ({
        id: ckpt.id,
        event: 'checkpoint',
        data: {
          sequenceNo: ckpt.sequenceNo,
          stage: ckpt.stage,
          digestSha256: ckpt.digestSha256,
        },
      })),
      {
        id: `${record.id}:v${record.version}`,
        event: 'state',
        data: {
          id: record.id,
          status: record.status,
          version: record.version,
          auditChecksum: record.auditChecksum,
        },
      },
    ]);
  }

  public async getUsageSummary(
    tenantId: string,
  ): Promise<{ totalUnits: number; totalEvents: number }> {
    return this.store.getUsageSummary(FEATURE_CODE, tenantId);
  }

  private resolveSigningSecret(): string {
    const env = this.envService ?? new R26ProdEnvService();
    try {
      return env.getValidatedConfig().signingSecret;
    } catch (error) {
      throw new ServiceUnavailableException({
        code: 'SIGNING_SECRET_UNAVAILABLE',
        message:
          error instanceof Error
            ? error.message
            : 'R26 signing secret is not configured',
      });
    }
  }

  private evaluateTargetCircuitState(
    consecutiveFailures: number,
  ): F07TargetCircuitState {
    return consecutiveFailures >= TARGET_CIRCUIT_FAILURE_THRESHOLD
      ? 'OPEN'
      : 'CLOSED';
  }

  private validateDialerDomainRules(
    callerNumber: string,
    calleeNumber: string,
    dualPartyRequired: boolean,
    consentGranted: boolean,
  ): void {
    if (callerNumber === calleeNumber) {
      throw new BadRequestException({
        code: 'SELF_DIAL_NOT_ALLOWED',
        message: 'callerNumber and calleeNumber must be distinct E.164 numbers',
      });
    }
    if (dualPartyRequired && !consentGranted) {
      throw new BadRequestException({
        code: 'RECORDING_CONSENT_REQUIRED',
        message:
          'Dual-party recording consent must be granted before initiating a call session',
      });
    }
  }

  private buildSignedWebhookDispatch(
    signingSecret: string,
    cloudEvent: R26CloudEvent,
    target: WebhookDispatchTargetInput,
    circuitState: F07TargetCircuitState,
    backoffSchedule: F07BackoffAttempt[],
    isDegraded: boolean,
  ): F07SignedWebhookDispatch {
    const signedPayload = canonicalJson(cloudEvent);
    const signatureHex = computeHmacSha256(signingSecret, signedPayload);
    return {
      targetUrl: target.url,
      signatureHeader: 'x-r26-signature-sha256',
      signatureHex,
      signedPayload,
      circuitState,
      consecutiveFailures: target.consecutiveFailures,
      dispatchAllowed: circuitState === 'CLOSED' && !isDegraded,
      backoffSchedule,
    };
  }
}
