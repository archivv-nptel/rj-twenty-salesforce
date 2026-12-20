import { createHash } from 'node:crypto';
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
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
  decryptAes256Gcm,
  encryptAes256Gcm,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26CloudEvent,
  type R26EncryptedEnvelope,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateVaultSecretInput,
  type UpdateVaultSecretInput,
  type VaultSensitivityTier,
} from 'src/engine/core-modules/r26-prod/batch4/f18-e2ee-vault/f18-e2ee-vault.schema';
import { TypeOrmR26Batch4StateRepository } from 'src/engine/core-modules/r26-prod/batch4/repositories/r26-batch4-state.repository';
import {
  type R26AuthenticatedPrincipal,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export interface F18KeyRotationMetadata {
  keyVersion: number;
  rotatedFromKeyVersion: number | null;
  dekFingerprintSha256: string;
}

export interface F18RebacDecision {
  allowed: true;
  sensitivityTier: VaultSensitivityTier;
  requiredRole: R26Role;
  matchedTuples: string[];
  evaluatedActorId: string;
}

export interface F18VaultOperationResponse {
  feature: 'R26-F18';
  record: R26StateRow;
  replayed: boolean;
  cloudEvent: R26CloudEvent;
  keyRotation: F18KeyRotationMetadata;
  rebac: F18RebacDecision;
  latencyMs: number;
  vaultSloMs: number;
  vaultLatencyWithinSlo: boolean;
  fallback?: R26Ses2FallbackEnvelope;
}

export interface F18VaultDecryptResponse {
  feature: 'R26-F18';
  id: string;
  vaultKeyName: string;
  sensitivityTier: VaultSensitivityTier;
  keyRotation: F18KeyRotationMetadata;
  rebac: F18RebacDecision;
  plaintextSecret: string;
  latencyMs: number;
  vaultSloMs: number;
  vaultLatencyWithinSlo: boolean;
}

interface PersistedVaultPayload {
  vaultKeyName: string;
  sensitivityTier: VaultSensitivityTier;
  requiredTuples: string[];
  encryptedEnvelope: R26EncryptedEnvelope;
  keyVersion: number;
  rotatedFromKeyVersion: number | null;
  dekFingerprintSha256: string;
  metadata: Record<string, string>;
  degradedFallbackUsed: boolean;
}

const FEATURE_CODE = 'R26-F18' as const;
const EVENT_TYPE =
  'com.meridian.r26.r08_zero_knowledge_e2ee_sensitive_vault_mode.v1';
const EVENT_SOURCE =
  '/api/v2/rj_twenty_salesforce/r08-zero-knowledge-e2ee-sensitive-vault-mode';
const VAULT_P99_SLO_MS = 6;

const ROLE_WEIGHT: Record<R26Role, number> = {
  viewer: 1,
  member: 2,
  operator: 3,
  admin: 4,
};

const TIER_MIN_ROLE: Record<VaultSensitivityTier, R26Role> = {
  CONFIDENTIAL: 'member',
  RESTRICTED: 'operator',
  ZERO_KNOWLEDGE: 'admin',
};

const TIER_REQUIRED_TUPLES: Record<VaultSensitivityTier, readonly string[]> = {
  CONFIDENTIAL: ['vault:confidential'],
  RESTRICTED: ['vault:confidential', 'vault:restricted'],
  ZERO_KNOWLEDGE: [
    'vault:confidential',
    'vault:restricted',
    'vault:zero_knowledge',
  ],
};

const ROLE_DEFAULT_TUPLES: Record<R26Role, readonly string[]> = {
  viewer: ['vault:metadata'],
  member: ['vault:metadata', 'vault:read', 'vault:write', 'vault:confidential'],
  operator: [
    'vault:metadata',
    'vault:read',
    'vault:write',
    'vault:confidential',
    'vault:restricted',
    'vault:rotate',
  ],
  admin: [
    'vault:metadata',
    'vault:read',
    'vault:write',
    'vault:confidential',
    'vault:restricted',
    'vault:rotate',
    'vault:zero_knowledge',
    'vault:custodian',
  ],
};

@Injectable()
export class R26F18E2eeVaultService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(
    private readonly store: TypeOrmR26Batch4StateRepository,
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

  public evaluateVaultRebac(
    principal: R26AuthenticatedPrincipal,
    sensitivityTier: VaultSensitivityTier,
    requiredCustomTuples: readonly string[] = [],
    declaredScopes?: readonly string[],
  ): F18RebacDecision {
    const requiredRole = TIER_MIN_ROLE[sensitivityTier];
    const minRoleWeight = ROLE_WEIGHT[requiredRole];
    const principalMaxRoleWeight =
      principal.roles.length > 0
        ? Math.max(...principal.roles.map((role) => ROLE_WEIGHT[role]))
        : 0;

    if (principalMaxRoleWeight < minRoleWeight) {
      throw new ForbiddenException({
        code: 'VAULT_REBAC_DENIED',
        message: `Principal '${principal.actorId}' lacks required role '${requiredRole}' for sensitivity tier '${sensitivityTier}'`,
        sensitivityTier,
        requiredRole,
      });
    }

    const roleGrantedTuples = new Set<string>();
    for (const role of principal.roles) {
      for (const tuple of ROLE_DEFAULT_TUPLES[role]) {
        roleGrantedTuples.add(tuple);
      }
    }

    const effectiveTuples =
      declaredScopes !== undefined
        ? new Set(
            declaredScopes.filter(
              (scope) =>
                roleGrantedTuples.has(scope) || !scope.startsWith('vault:'),
            ),
          )
        : roleGrantedTuples;

    const requiredTuples = Array.from(
      new Set([
        ...TIER_REQUIRED_TUPLES[sensitivityTier],
        ...requiredCustomTuples,
      ]),
    );

    const missingTuples = requiredTuples.filter(
      (tuple) => !effectiveTuples.has(tuple),
    );
    if (missingTuples.length > 0) {
      throw new ForbiddenException({
        code: 'VAULT_REBAC_DENIED',
        message: `Principal '${principal.actorId}' denied ReBAC access to '${sensitivityTier}' vault; missing tuples: ${missingTuples.join(', ')}`,
        sensitivityTier,
        requiredRole,
        missingTuples,
      });
    }

    return {
      allowed: true,
      sensitivityTier,
      requiredRole,
      matchedTuples: requiredTuples.sort(),
      evaluatedActorId: principal.actorId,
    };
  }

  public async createVaultEntry(
    principal: R26AuthenticatedPrincipal,
    idempotencyKey: string,
    input: CreateVaultSecretInput,
    declaredScopes?: readonly string[],
  ): Promise<F18VaultOperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(principal.tenantId, 1);

    const effectiveScopes = declaredScopes ?? input.principalScopes;
    const rebac = this.evaluateVaultRebac(
      principal,
      input.sensitivityTier,
      input.requiredTuples,
      effectiveScopes,
    );

    const encryptionSecret = this.resolveEncryptionSecret();
    const keyMaterial = this.deriveVersionedKeyMaterial(
      encryptionSecret,
      principal.tenantId,
      input.vaultKeyName,
      input.keyVersion,
    );
    const dekFingerprintSha256 = this.computeDekFingerprint(keyMaterial);
    const encryptedEnvelope = encryptAes256Gcm(
      keyMaterial,
      input.plaintextSecret,
    );

    const isDegraded = this.resilience.isTenantDegraded(principal.tenantId);
    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'ACTIVE';
    const stage = isDegraded
      ? 'DEGRADED_VAULT_SEAL_QUEUED'
      : 'VAULT_SECRET_SEALED';

    const persistedPayload: PersistedVaultPayload = {
      vaultKeyName: input.vaultKeyName,
      sensitivityTier: input.sensitivityTier,
      requiredTuples: [...input.requiredTuples].sort(),
      encryptedEnvelope,
      keyVersion: input.keyVersion,
      rotatedFromKeyVersion: null,
      dekFingerprintSha256,
      metadata: input.metadata ?? {},
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(FEATURE_CODE, {
        tenantId: principal.tenantId,
        idempotencyKey,
        actorId: principal.actorId,
        status,
        payloadJson: persistedPayload as unknown as Record<string, unknown>,
        stage,
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(principal.tenantId);
      }
      throw error;
    }
    const { record, replayed } = idempotentResult;

    const latencyMs = this.measureLatencyMs(startedAt);
    const vaultLatencyWithinSlo = latencyMs < VAULT_P99_SLO_MS;
    const storedPayload = this.parsePersistedPayload(record.payloadJson);
    const keyRotation: F18KeyRotationMetadata = {
      keyVersion: storedPayload.keyVersion,
      rotatedFromKeyVersion: storedPayload.rotatedFromKeyVersion,
      dekFingerprintSha256: storedPayload.dekFingerprintSha256,
    };

    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${principal.tenantId}/${record.id}`,
      data: {
        id: record.id,
        status: record.status,
        replayed,
        vaultKeyName: storedPayload.vaultKeyName,
        sensitivityTier: storedPayload.sensitivityTier,
        keyVersion: keyRotation.keyVersion,
        rotatedFromKeyVersion: keyRotation.rotatedFromKeyVersion,
        dekFingerprintSha256: keyRotation.dekFingerprintSha256,
        vaultLatencyWithinSlo,
        auditChecksum: record.auditChecksum,
      },
    });

    return {
      feature: FEATURE_CODE,
      record,
      replayed,
      cloudEvent,
      keyRotation,
      rebac,
      latencyMs,
      vaultSloMs: VAULT_P99_SLO_MS,
      vaultLatencyWithinSlo,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F18 KMS upstream degraded; local AES-256-GCM envelope persisted in durable fallback mode',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async listVaultEntries(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getVaultEntryById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.findById(FEATURE_CODE, tenantId, id);
  }

  public async decryptVaultEntry(
    principal: R26AuthenticatedPrincipal,
    id: string,
    declaredScopes?: readonly string[],
  ): Promise<F18VaultDecryptResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(principal.tenantId, 1);

    const record = await this.store.findById(
      FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} vault entry ${id} not found for tenant`,
      });
    }

    const storedPayload = this.parsePersistedPayload(record.payloadJson);
    const rebac = this.evaluateVaultRebac(
      principal,
      storedPayload.sensitivityTier,
      storedPayload.requiredTuples,
      declaredScopes,
    );

    const encryptionSecret = this.resolveEncryptionSecret();
    const keyMaterial = this.deriveVersionedKeyMaterial(
      encryptionSecret,
      principal.tenantId,
      storedPayload.vaultKeyName,
      storedPayload.keyVersion,
    );
    const plaintextSecret = this.decryptEnvelopeOrFailClosed(
      keyMaterial,
      storedPayload.encryptedEnvelope,
    );

    const latencyMs = this.measureLatencyMs(startedAt);
    return {
      feature: FEATURE_CODE,
      id: record.id,
      vaultKeyName: storedPayload.vaultKeyName,
      sensitivityTier: storedPayload.sensitivityTier,
      keyRotation: {
        keyVersion: storedPayload.keyVersion,
        rotatedFromKeyVersion: storedPayload.rotatedFromKeyVersion,
        dekFingerprintSha256: storedPayload.dekFingerprintSha256,
      },
      rebac,
      plaintextSecret,
      latencyMs,
      vaultSloMs: VAULT_P99_SLO_MS,
      vaultLatencyWithinSlo: latencyMs < VAULT_P99_SLO_MS,
    };
  }

  public async updateVaultEntry(
    principal: R26AuthenticatedPrincipal,
    id: string,
    input: UpdateVaultSecretInput,
    declaredScopes?: readonly string[],
  ): Promise<F18VaultOperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(principal.tenantId, 1);

    const existing = await this.store.findById(
      FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} vault entry ${id} not found for tenant`,
      });
    }

    const existingPayload = this.parsePersistedPayload(existing.payloadJson);
    const nextTier = input.sensitivityTier ?? existingPayload.sensitivityTier;
    const nextRequiredTuples =
      input.requiredTuples !== undefined
        ? [...input.requiredTuples].sort()
        : existingPayload.requiredTuples;

    const effectiveScopes = declaredScopes ?? input.principalScopes;
    const rebac = this.evaluateVaultRebac(
      principal,
      nextTier,
      nextRequiredTuples,
      effectiveScopes,
    );

    const encryptionSecret = this.resolveEncryptionSecret();
    let nextKeyVersion = existingPayload.keyVersion;
    let rotatedFromKeyVersion = existingPayload.rotatedFromKeyVersion;
    let nextDekFingerprint = existingPayload.dekFingerprintSha256;
    let nextEnvelope = existingPayload.encryptedEnvelope;

    if (input.rotateKey || input.plaintextSecret !== undefined) {
      const currentKeyMaterial = this.deriveVersionedKeyMaterial(
        encryptionSecret,
        principal.tenantId,
        existingPayload.vaultKeyName,
        existingPayload.keyVersion,
      );
      const plaintextToEncrypt =
        input.plaintextSecret !== undefined
          ? input.plaintextSecret
          : this.decryptEnvelopeOrFailClosed(
              currentKeyMaterial,
              existingPayload.encryptedEnvelope,
            );

      if (input.rotateKey) {
        rotatedFromKeyVersion = existingPayload.keyVersion;
        nextKeyVersion = existingPayload.keyVersion + 1;
      }

      const targetKeyMaterial = this.deriveVersionedKeyMaterial(
        encryptionSecret,
        principal.tenantId,
        existingPayload.vaultKeyName,
        nextKeyVersion,
      );
      nextDekFingerprint = this.computeDekFingerprint(targetKeyMaterial);
      nextEnvelope = encryptAes256Gcm(targetKeyMaterial, plaintextToEncrypt);
    }

    const isDegraded = this.resilience.isTenantDegraded(principal.tenantId);
    const nextStatus: R26StateStatus =
      input.status ?? (isDegraded ? 'DEGRADED' : 'ACTIVE');
    const stage = isDegraded
      ? 'DEGRADED_VAULT_UPDATE_QUEUED'
      : input.rotateKey
        ? 'VAULT_KEY_ROTATED'
        : 'VAULT_ENTRY_UPDATED';

    const nextPayload: PersistedVaultPayload = {
      vaultKeyName: existingPayload.vaultKeyName,
      sensitivityTier: nextTier,
      requiredTuples: nextRequiredTuples,
      encryptedEnvelope: nextEnvelope,
      keyVersion: nextKeyVersion,
      rotatedFromKeyVersion,
      dekFingerprintSha256: nextDekFingerprint,
      metadata:
        input.metadata !== undefined
          ? input.metadata
          : existingPayload.metadata,
      degradedFallbackUsed: isDegraded,
    };

    const updated = await this.store.updateOptimistic(FEATURE_CODE, {
      tenantId: principal.tenantId,
      id,
      actorId: principal.actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payloadJson: nextPayload as unknown as Record<string, unknown>,
      stage,
      unitsConsumed: 1,
    });

    const latencyMs = this.measureLatencyMs(startedAt);
    const vaultLatencyWithinSlo = latencyMs < VAULT_P99_SLO_MS;
    const keyRotation: F18KeyRotationMetadata = {
      keyVersion: nextKeyVersion,
      rotatedFromKeyVersion,
      dekFingerprintSha256: nextDekFingerprint,
    };

    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${principal.tenantId}/${updated.id}`,
      data: {
        id: updated.id,
        version: updated.version,
        status: updated.status,
        vaultKeyName: existingPayload.vaultKeyName,
        sensitivityTier: nextTier,
        keyVersion: nextKeyVersion,
        rotatedFromKeyVersion,
        dekFingerprintSha256: nextDekFingerprint,
        vaultLatencyWithinSlo,
        auditChecksum: updated.auditChecksum,
      },
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      replayed: false,
      cloudEvent,
      keyRotation,
      rebac,
      latencyMs,
      vaultSloMs: VAULT_P99_SLO_MS,
      vaultLatencyWithinSlo,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F18 KMS upstream degraded during vault key rotation/update',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async deleteVaultEntry(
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
    const payload = this.parsePersistedPayload(record.payloadJson);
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
          vaultKeyName: payload.vaultKeyName,
          sensitivityTier: payload.sensitivityTier,
          keyVersion: payload.keyVersion,
          rotatedFromKeyVersion: payload.rotatedFromKeyVersion,
          dekFingerprintSha256: payload.dekFingerprintSha256,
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

  private resolveEncryptionSecret(): string {
    const env = this.envService ?? new R26ProdEnvService();
    try {
      return env.getValidatedConfig().encryptionSecret;
    } catch (error) {
      throw new ServiceUnavailableException({
        code: 'ENCRYPTION_SECRET_UNAVAILABLE',
        message:
          error instanceof Error
            ? error.message
            : 'R26 encryption secret is not configured',
      });
    }
  }

  private deriveVersionedKeyMaterial(
    masterSecret: string,
    tenantId: string,
    vaultKeyName: string,
    keyVersion: number,
  ): string {
    return `${masterSecret}|r26-f18|tenant:${tenantId}|key:${vaultKeyName}|kv:${keyVersion}`;
  }

  private computeDekFingerprint(keyMaterial: string): string {
    return createHash('sha256')
      .update(`dek-fp|${keyMaterial}`, 'utf8')
      .digest('hex');
  }

  private decryptEnvelopeOrFailClosed(
    keyMaterial: string,
    envelope: R26EncryptedEnvelope,
  ): string {
    try {
      return decryptAes256Gcm(keyMaterial, envelope);
    } catch {
      throw new ForbiddenException({
        code: 'VAULT_CIPHERTEXT_INTEGRITY_FAILED',
        message:
          'AES-256-GCM authentication tag or ciphertext verification failed; refusing to release vault data',
      });
    }
  }

  private parsePersistedPayload(
    raw: Record<string, unknown>,
  ): PersistedVaultPayload {
    const envelope = raw.encryptedEnvelope as R26EncryptedEnvelope;
    return {
      vaultKeyName: String(raw.vaultKeyName ?? 'unknown'),
      sensitivityTier: (raw.sensitivityTier ??
        'CONFIDENTIAL') as VaultSensitivityTier,
      requiredTuples: Array.isArray(raw.requiredTuples)
        ? (raw.requiredTuples as string[])
        : [],
      encryptedEnvelope: envelope,
      keyVersion: Number(raw.keyVersion ?? 1),
      rotatedFromKeyVersion:
        typeof raw.rotatedFromKeyVersion === 'number'
          ? raw.rotatedFromKeyVersion
          : null,
      dekFingerprintSha256: String(raw.dekFingerprintSha256 ?? ''),
      metadata:
        typeof raw.metadata === 'object' && raw.metadata !== null
          ? (raw.metadata as Record<string, string>)
          : {},
      degradedFallbackUsed: Boolean(raw.degradedFallbackUsed),
    };
  }

  private measureLatencyMs(startedAt: number): number {
    return Math.max(0.01, Number((performance.now() - startedAt).toFixed(3)));
  }
}
