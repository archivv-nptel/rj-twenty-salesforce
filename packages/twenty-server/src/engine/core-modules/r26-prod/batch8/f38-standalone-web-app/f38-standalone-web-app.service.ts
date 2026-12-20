import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { HttpException, Injectable, NotFoundException } from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F38_ALIAS_ROUTE,
  F38_CLS_SLA,
  F38_EVENT_TYPE,
  F38_FEATURE_CODE,
  F38_INP_SLA_MS,
  F38_LCP_SLA_MS,
  type CreateWebSessionInput,
  type UpdateWebSessionInput,
} from 'src/engine/core-modules/r26-prod/batch8/f38-standalone-web-app/f38-standalone-web-app.schema';
import { TypeOrmR26Batch8StateRepository } from 'src/engine/core-modules/r26-prod/batch8/repositories/r26-batch8-state.repository';
import {
  R26ProdEnvService,
  deriveAes256Key,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const EVENT_SOURCE = `/${F38_ALIAS_ROUTE}`;

export type CoreWebVitalsEvaluation = {
  measuredLcpMs: number;
  measuredCls: number;
  measuredInpMs: number;
  lcpSlaMs: number;
  clsSla: number;
  inpSlaMs: number;
  lcpMet: boolean;
  clsMet: boolean;
  inpMet: boolean;
  coreWebVitalsMet: boolean;
};

export type SealedPrefsEnvelope = {
  algorithm: 'aes-256-gcm';
  ivB64: string;
  authTagB64: string;
  ciphertextB64: string;
  sealedDigestSha256: string;
};

export function evaluateCoreWebVitals(
  measuredLcpMs: number,
  measuredCls: number,
  measuredInpMs: number,
): CoreWebVitalsEvaluation {
  const lcpMet = measuredLcpMs < F38_LCP_SLA_MS;
  const clsMet = measuredCls < F38_CLS_SLA;
  const inpMet = measuredInpMs < F38_INP_SLA_MS;
  return {
    measuredLcpMs,
    measuredCls,
    measuredInpMs,
    lcpSlaMs: F38_LCP_SLA_MS,
    clsSla: F38_CLS_SLA,
    inpSlaMs: F38_INP_SLA_MS,
    lcpMet,
    clsMet,
    inpMet,
    coreWebVitalsMet: lcpMet && clsMet && inpMet,
  };
}

export function encryptPrefsAes256Gcm(
  prefsJsonb: Record<string, unknown>,
  encryptionSecret: string,
): SealedPrefsEnvelope {
  const key = deriveAes256Key(encryptionSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(prefsJsonb), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const sealedDigestSha256 = createHash('sha256')
    .update(iv)
    .update(authTag)
    .update(ciphertext)
    .digest('hex');

  return {
    algorithm: 'aes-256-gcm',
    ivB64: iv.toString('base64'),
    authTagB64: authTag.toString('base64'),
    ciphertextB64: ciphertext.toString('base64'),
    sealedDigestSha256,
  };
}

export function decryptPrefsAes256Gcm(
  envelope: SealedPrefsEnvelope,
  encryptionSecret: string,
): Record<string, unknown> {
  const key = deriveAes256Key(encryptionSecret);
  const iv = Buffer.from(envelope.ivB64, 'base64');
  const authTag = Buffer.from(envelope.authTagB64, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertextB64, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return JSON.parse(plaintext.toString('utf8')) as Record<string, unknown>;
}

export function computeSessionFingerprintSha256(
  tenantId: string,
  actorId: string,
  activeRoute: string,
  ssoMode: string,
  sealedDigestSha256: string,
): string {
  return createHash('sha256')
    .update(
      `${F38_FEATURE_CODE}:${tenantId}:${actorId}:${activeRoute}:${ssoMode}:${sealedDigestSha256}`,
      'utf8',
    )
    .digest('hex');
}

@Injectable()
export class R26F38StandaloneWebAppService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly repository: TypeOrmR26Batch8StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean) {
    this.resilience.setTenantDegraded(tenantId, degraded);
    return { feature: F38_FEATURE_CODE, tenantId, degraded };
  }

  public async createSession(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateWebSessionInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const env = this.envService.getValidatedConfig();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const vitals = evaluateCoreWebVitals(
      input.measuredLcpMs,
      input.measuredCls,
      input.measuredInpMs,
    );

    const sealedPrefs = encryptPrefsAes256Gcm(
      input.prefsJsonb,
      env.encryptionSecret,
    );

    const sessionFingerprintSha256 = computeSessionFingerprintSha256(
      tenantId,
      actorId,
      input.activeRoute,
      input.ssoMode,
      sealedPrefs.sealedDigestSha256,
    );

    const bootstrapAttestationHmac = computeHmacSha256(
      env.signingSecret,
      `${tenantId}:${actorId}:${input.activeRoute}:${input.ssoMode}:${sessionFingerprintSha256}:${vitals.coreWebVitalsMet}`,
    );

    const payloadJson: Record<string, unknown> = {
      activeRoute: input.activeRoute,
      ssoMode: input.ssoMode,
      prefsSealed: sealedPrefs,
      wcag22AaEnabled: input.wcag22AaEnabled,
      onboardingStep: input.onboardingStep,
      commandPaletteEnabled: input.commandPaletteEnabled,
      measuredLcpMs: vitals.measuredLcpMs,
      measuredCls: vitals.measuredCls,
      measuredInpMs: vitals.measuredInpMs,
      coreWebVitalsMet: vitals.coreWebVitalsMet,
      vitals,
      sessionFingerprintSha256,
      bootstrapAttestationHmac,
      degradedFallback: isDegraded,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(F38_FEATURE_CODE, {
        tenantId,
        actorId,
        idempotencyKey,
        status: isDegraded ? 'DEGRADED' : 'ACTIVE',
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_STATIC_SHELL'
          : 'WEB_SESSION_BOOTSTRAPPED',
        unitsConsumed: 1,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F38_EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: result.record.id,
      data: {
        tenantId,
        activeRoute: input.activeRoute,
        ssoMode: input.ssoMode,
        onboardingStep: input.onboardingStep,
        coreWebVitalsMet: vitals.coreWebVitalsMet,
        sessionFingerprintSha256,
        replayed: result.replayed,
      },
    });

    const baseResponse = {
      feature: F38_FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      vitals,
      prefsSealedDigestSha256: sealedPrefs.sealedDigestSha256,
      sessionFingerprintSha256,
      bootstrapAttestationHmac,
      event,
    };

    if (isDegraded) {
      return {
        ...baseResponse,
        fallback: buildSes2FallbackEnvelope(
          'R26-F38 standalone web app shell degraded; serving cached minimal shell fallback',
          startMs,
        ),
      };
    }

    return baseResponse;
  }

  public async getSession(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F38_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F38 web session ${id} not found`,
      });
    }
    return record;
  }

  public async listSessions(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      F38_FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: F38_FEATURE_CODE, count: items.length, items };
  }

  public async updateSession(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateWebSessionInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const env = this.envService.getValidatedConfig();
    const existing = await this.getSession(tenantId, id);

    const nextActiveRoute =
      input.activeRoute ??
      String(existing.payloadJson.activeRoute ?? '/objects/:name');
    const existingSsoMode = String(existing.payloadJson.ssoMode ?? 'OIDC');
    const nextOnboardingStep =
      input.onboardingStep ??
      String(existing.payloadJson.onboardingStep ?? 'WELCOME');
    const nextLcpMs =
      input.measuredLcpMs ?? Number(existing.payloadJson.measuredLcpMs ?? 820);
    const existingCls = Number(existing.payloadJson.measuredCls ?? 0.02);
    const existingInpMs = Number(existing.payloadJson.measuredInpMs ?? 54);

    const vitals = evaluateCoreWebVitals(nextLcpMs, existingCls, existingInpMs);

    const existingSealed = existing.payloadJson
      .prefsSealed as SealedPrefsEnvelope;
    const nextSealedPrefs = input.prefsJsonb
      ? encryptPrefsAes256Gcm(input.prefsJsonb, env.encryptionSecret)
      : existingSealed;

    const sessionFingerprintSha256 = computeSessionFingerprintSha256(
      tenantId,
      actorId,
      nextActiveRoute,
      existingSsoMode,
      nextSealedPrefs.sealedDigestSha256,
    );

    const bootstrapAttestationHmac = computeHmacSha256(
      env.signingSecret,
      `${tenantId}:${actorId}:${nextActiveRoute}:${existingSsoMode}:${sessionFingerprintSha256}:${vitals.coreWebVitalsMet}`,
    );

    const nextPayload: Record<string, unknown> = {
      ...existing.payloadJson,
      activeRoute: nextActiveRoute,
      onboardingStep: nextOnboardingStep,
      prefsSealed: nextSealedPrefs,
      measuredLcpMs: vitals.measuredLcpMs,
      measuredCls: vitals.measuredCls,
      measuredInpMs: vitals.measuredInpMs,
      coreWebVitalsMet: vitals.coreWebVitalsMet,
      vitals,
      sessionFingerprintSha256,
      bootstrapAttestationHmac,
    };

    const updated = await this.repository.updateOptimistic(F38_FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: input.prefsJsonb
        ? 'WEB_SESSION_PREFS_RESEALED'
        : 'WEB_SESSION_UPDATED',
      payloadJson: nextPayload,
      unitsConsumed: 1,
    });

    return {
      feature: F38_FEATURE_CODE,
      record: updated,
      vitals,
      prefsSealedDigestSha256: nextSealedPrefs.sealedDigestSha256,
      sessionFingerprintSha256,
      bootstrapAttestationHmac,
      event: buildCloudEvent({
        eventType: F38_EVENT_TYPE,
        source: EVENT_SOURCE,
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          activeRoute: nextActiveRoute,
          onboardingStep: nextOnboardingStep,
          coreWebVitalsMet: vitals.coreWebVitalsMet,
        },
      }),
    };
  }

  public async deleteSession(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(
      F38_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getSession(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      F38_FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F38_EVENT_TYPE,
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
    return this.repository.getUsageSummary(F38_FEATURE_CODE, tenantId);
  }
}
