import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  type R26EncryptedEnvelope,
  type R26Ses2FallbackEnvelope,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  computeSha256AuditChecksum,
  encryptAes256Gcm,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateMobileVoiceLogInput,
  F76_EVENT_TYPE,
  F76_FEATURE_CODE,
  type FieldLwwMutationInput,
  type UpdateMobileVoiceLogInput,
} from 'src/engine/core-modules/r26-prod/batch16/f76-mobile-field-sales-companion/f76-mobile-field-sales-companion.schema';
import { TypeOrmR26Batch16StateRepository } from 'src/engine/core-modules/r26-prod/batch16/repositories/r26-batch16-state.repository';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export interface F76FieldLwwResolution {
  readonly fieldName: string;
  readonly winningSource: 'LOCAL_MOBILE' | 'SERVER_CRM';
  readonly resolvedValue: string;
  readonly winningTimestampMs: number;
  readonly conflictDetected: boolean;
}

export interface F76MobileSyncPlanResult {
  readonly deviceId: string;
  readonly platform: CreateMobileVoiceLogInput['platform'];
  readonly opportunityId: string;
  readonly biometricAttested: boolean;
  readonly localSqliteEncryptionEnabled: boolean;
  readonly voiceCaptureLatencyMs: number;
  readonly meetsThreeSecondVoiceSla: boolean;
  readonly offlineQueueDepth: number;
  readonly resolvedFields: readonly F76FieldLwwResolution[];
  readonly conflictCount: number;
  readonly encryptedVoiceEnvelope: R26EncryptedEnvelope;
  readonly syncDigestSha256: string;
  readonly attestationHmacSha256: string;
}

/**
 * Deterministic field-level Last-Write-Wins (LWW) conflict resolver.
 * Uses millisecond timestamp comparison with deterministic lexical tie-breaker
 * on clientDeviceClockId vs 'server' so offline field edits converge identically
 * across mobile SQLite and Twenty Server PostgreSQL.
 */
export function resolveFieldLevelLww(
  mutations: readonly FieldLwwMutationInput[],
): {
  readonly resolvedFields: readonly F76FieldLwwResolution[];
  readonly conflictCount: number;
} {
  let conflictCount = 0;
  const resolvedFields: F76FieldLwwResolution[] = mutations.map((mutation) => {
    const serverTs = mutation.serverTimestampMs ?? 0;
    const serverVal = mutation.serverValue;
    const hasServerState =
      typeof serverVal === 'string' &&
      serverTs > 0 &&
      serverVal !== mutation.localValue;

    if (hasServerState) {
      conflictCount += 1;
    }

    const localWins =
      !hasServerState ||
      mutation.localTimestampMs > serverTs ||
      (mutation.localTimestampMs === serverTs &&
        mutation.clientDeviceClockId.localeCompare('server') >= 0);

    return {
      fieldName: mutation.fieldName,
      winningSource: localWins ? 'LOCAL_MOBILE' : 'SERVER_CRM',
      resolvedValue: localWins ? mutation.localValue : (serverVal as string),
      winningTimestampMs: localWins ? mutation.localTimestampMs : serverTs,
      conflictDetected: hasServerState,
    };
  });

  return { resolvedFields, conflictCount };
}

export function evaluateMobileVoiceSync(
  tenantId: string,
  input: CreateMobileVoiceLogInput,
  signingSecret: string,
  encryptionSecret: string,
): F76MobileSyncPlanResult {
  if (!input.biometricAttested) {
    throw new BadRequestException({
      code: 'BIOMETRIC_ATTESTATION_REQUIRED',
      message:
        'Offline mobile field-sales sync requires biometric or R08 device attestation.',
    });
  }

  if (!input.localSqliteEncryptionEnabled) {
    throw new BadRequestException({
      code: 'LOCAL_SQLITE_ENCRYPTION_REQUIRED',
      message:
        'Unencrypted mobile SQLite storage is prohibited; enable local AES-256-GCM encryption.',
    });
  }

  const { resolvedFields, conflictCount } = resolveFieldLevelLww(
    input.extractedCrmFields,
  );
  const meetsThreeSecondVoiceSla = input.voiceCaptureLatencyMs <= 3000;

  // Encrypt raw voice transcript at rest with AES-256-GCM
  const encryptedVoiceEnvelope = encryptAes256Gcm(
    JSON.stringify({
      tenantId,
      deviceId: input.deviceId,
      opportunityId: input.opportunityId,
      voiceTranscript: input.voiceTranscript,
    }),
    encryptionSecret,
  );

  const syncDigestSha256 = computeSha256AuditChecksum({
    tenantId,
    deviceId: input.deviceId,
    opportunityId: input.opportunityId,
    resolvedFields,
    voiceCaptureLatencyMs: input.voiceCaptureLatencyMs,
    offlineQueueDepth: input.offlineQueueDepth,
  });

  const attestationHmacSha256 = computeHmacSha256(
    signingSecret,
    `${F76_FEATURE_CODE}:${tenantId}:${syncDigestSha256}`,
  );

  return {
    deviceId: input.deviceId,
    platform: input.platform,
    opportunityId: input.opportunityId,
    biometricAttested: input.biometricAttested,
    localSqliteEncryptionEnabled: input.localSqliteEncryptionEnabled,
    voiceCaptureLatencyMs: input.voiceCaptureLatencyMs,
    meetsThreeSecondVoiceSla,
    offlineQueueDepth: input.offlineQueueDepth,
    resolvedFields,
    conflictCount,
    encryptedVoiceEnvelope,
    syncDigestSha256,
    attestationHmacSha256,
  };
}

@Injectable()
export class R26F76MobileFieldSalesCompanionService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    @Inject(TypeOrmR26Batch16StateRepository)
    private readonly repository: TypeOrmR26Batch16StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
    @Optional()
    @Inject(R26CloudEventBusService)
    private readonly cloudEventBus?: R26CloudEventBusService,
  ) {}

  public setDegradedMode(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F76_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createMobileVoiceSync(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateMobileVoiceLogInput,
  ): Promise<
    | {
        record: R26StateRow;
        replayed: boolean;
        checkpointId: string | null;
        syncPlan: F76MobileSyncPlanResult;
        cloudEvent: ReturnType<typeof buildCloudEvent>;
        latencyMs: number;
      }
    | R26Ses2FallbackEnvelope
  > {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);

    if (this.resilience.isTenantDegraded(tenantId)) {
      return buildSes2FallbackEnvelope(
        F76_FEATURE_CODE,
        30,
        'Mobile field-sales sync is in tenant-scoped degraded mode; encrypted SQLite offline queue remains buffered on device.',
      );
    }

    try {
      const { signingSecret, encryptionSecret } =
        this.envService.getValidatedConfig();
      const syncPlan = evaluateMobileVoiceSync(
        tenantId,
        input,
        signingSecret,
        encryptionSecret,
      );

      // Strip raw voice transcript before persisting JSONB payload (encrypted envelope stored in syncPlan)
      const sanitizedInput = {
        ...input,
        voiceTranscript: '[ENCRYPTED_AES_256_GCM]',
      };

      const upsert = await this.repository.createIdempotent(F76_FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: 'ACTIVE',
        stage:
          syncPlan.conflictCount > 0
            ? 'LWW_CONFLICTS_RESOLVED'
            : 'VOICE_LOG_SYNCED',
        unitsConsumed: Math.max(1, syncPlan.resolvedFields.length),
        payloadJson: {
          input: sanitizedInput,
          syncPlan,
        },
      });

      this.resilience.recordSuccess(tenantId);
      const latencyMs = Number((performance.now() - start).toFixed(3));
      const cloudEvent = buildCloudEvent({
        eventType: F76_EVENT_TYPE,
        source: `urn:meridian:r26:${F76_FEATURE_CODE.toLowerCase()}`,
        subject: upsert.record.id,
        data: {
          tenantId,
          id: upsert.record.id,
          deviceId: syncPlan.deviceId,
          opportunityId: syncPlan.opportunityId,
          conflictCount: syncPlan.conflictCount,
          meetsThreeSecondVoiceSla: syncPlan.meetsThreeSecondVoiceSla,
          syncDigestSha256: syncPlan.syncDigestSha256,
        },
      });
      this.cloudEventBus?.publish(F76_FEATURE_CODE, cloudEvent);

      return {
        ...upsert,
        syncPlan,
        cloudEvent,
        latencyMs,
      };
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() >= 500) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
  }

  public async listMobileVoiceSyncs(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      F76_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F76_FEATURE_CODE,
      tenantId,
      degradedMode: this.resilience.isTenantDegraded(tenantId),
      total: items.length,
      items,
    };
  }

  public async getMobileVoiceSync(tenantId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F76_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F76_FEATURE_CODE} mobile voice sync ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F76_FEATURE_CODE,
      tenantId,
      id,
    );
    return {
      feature: F76_FEATURE_CODE,
      record,
      checkpoints,
    };
  }

  public async updateMobileVoiceSync(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateMobileVoiceLogInput,
  ) {
    const start = performance.now();
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.repository.findById(
      F76_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException(
        `${F76_FEATURE_CODE} mobile voice sync ${id} not found`,
      );
    }

    const existingInput = (existing.payloadJson.input ??
      {}) as CreateMobileVoiceLogInput;
    const mergedInput: CreateMobileVoiceLogInput = {
      ...existingInput,
      voiceTranscript:
        input.voiceTranscript ??
        'Follow-up mobile voice update synchronized from offline SQLite',
      voiceCaptureLatencyMs:
        input.voiceCaptureLatencyMs ?? existingInput.voiceCaptureLatencyMs,
      extractedCrmFields:
        input.extractedCrmFields ?? existingInput.extractedCrmFields,
      offlineQueueDepth:
        input.offlineQueueDepth ?? existingInput.offlineQueueDepth,
    };

    const { signingSecret, encryptionSecret } =
      this.envService.getValidatedConfig();
    const syncPlan = evaluateMobileVoiceSync(
      tenantId,
      mergedInput,
      signingSecret,
      encryptionSecret,
    );

    const updated = await this.repository.updateOptimistic(F76_FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: (input.status ?? existing.status) as R26StateStatus,
      stage: 'VOICE_LOG_LWW_UPDATED',
      unitsConsumed: 1,
      payloadJson: {
        input: {
          ...mergedInput,
          voiceTranscript: '[ENCRYPTED_AES_256_GCM]',
        },
        syncPlan,
      },
    });

    const cloudEvent = buildCloudEvent({
      eventType: F76_EVENT_TYPE,
      source: `urn:meridian:r26:${F76_FEATURE_CODE.toLowerCase()}`,
      subject: updated.id,
      data: {
        tenantId,
        id: updated.id,
        version: updated.version,
        conflictCount: syncPlan.conflictCount,
        syncDigestSha256: syncPlan.syncDigestSha256,
      },
    });
    this.cloudEventBus?.publish(F76_FEATURE_CODE, cloudEvent);

    return {
      record: updated,
      syncPlan,
      cloudEvent,
      latencyMs: Number((performance.now() - start).toFixed(3)),
    };
  }

  public async deleteMobileVoiceSync(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const result = await this.repository.deleteCascading(
      F76_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
    const cloudEvent = buildCloudEvent({
      eventType: F76_EVENT_TYPE,
      source: `urn:meridian:r26:${F76_FEATURE_CODE.toLowerCase()}`,
      subject: id,
      data: {
        tenantId,
        id,
        deleted: true,
      },
    });
    this.cloudEventBus?.publish(F76_FEATURE_CODE, cloudEvent);
    return result;
  }

  public async streamMobileVoiceSync(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F76_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException(
        `${F76_FEATURE_CODE} mobile voice sync ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F76_FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream([
      ...checkpoints.map((cp) => ({
        id: cp.id,
        event: 'checkpoint',
        data: {
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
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

  public async getUsageSummary(tenantId: string) {
    this.resilience.assertRateLimit(tenantId);
    const summary = await this.repository.getUsageSummary(
      F76_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F76_FEATURE_CODE,
      tenantId,
      ...summary,
    };
  }
}
