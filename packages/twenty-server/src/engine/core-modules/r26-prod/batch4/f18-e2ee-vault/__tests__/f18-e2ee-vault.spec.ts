import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { type Repository } from 'typeorm';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import { type R26EncryptedEnvelope } from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type R26Batch4CheckpointEntity,
  type R26Batch4UsageLedgerEntity,
  type R26F16ApiKeyGrantStateEntity,
  type R26F17StoragePartitionCatalogStateEntity,
  type R26F18SecurityAuditLedgerStateEntity,
  type R26F19OnboardingProgressStateEntity,
  type R26F20BillingEntitlementStateEntity,
} from 'src/engine/core-modules/r26-prod/batch4/entities/r26-batch4.entities';
import { R26F18E2eeVaultController } from 'src/engine/core-modules/r26-prod/batch4/f18-e2ee-vault/f18-e2ee-vault.controller';
import { R26F18E2eeVaultService } from 'src/engine/core-modules/r26-prod/batch4/f18-e2ee-vault/f18-e2ee-vault.service';
import { TypeOrmR26Batch4StateRepository } from 'src/engine/core-modules/r26-prod/batch4/repositories/r26-batch4-state.repository';
import {
  R26ProdAuthGuard,
  signR26Token,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

function createMockTypeOrmRepo<T extends { id: string }>() {
  const rows: T[] = [];
  const matchesWhere = (row: T, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(
      ([k, v]) => (row as Record<string, unknown>)[k] === v,
    );

  return {
    rows,
    create: jest.fn((data: Partial<T>) => ({
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      recordedAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entity: T) => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = { ...entity };
      } else {
        rows.push({ ...entity });
      }
      return entity;
    }),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return rows.find((r) => matchesWhere(r, where)) ?? null;
    }),
    find: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return rows.filter((r) => matchesWhere(r, where));
    }),
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        patch: Partial<T>,
      ): Promise<{ affected: number }> => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          if (matchesWhere(rows[i], where)) {
            rows[i] = { ...rows[i], ...patch, updatedAt: new Date() };
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    delete: jest.fn(
      async (where: Record<string, unknown>): Promise<{ affected: number }> => {
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (matchesWhere(rows[i], where)) {
            rows.splice(i, 1);
          }
        }
        return { affected: before - rows.length };
      },
    ),
  };
}

describe('R26-F18 R08 Zero-Knowledge E2EE Sensitive Vault Mode (Production 4-Layer Suite)', () => {
  const signingSecret = 'r26-f18-test-signing-secret-at-least-32-chars-018';
  const encryptionSecret = 'r26-f18-test-aes256-vault-master-key-32-chars-99';

  let envService: R26ProdEnvService;
  let authGuard: R26ProdAuthGuard;
  let f18Repo: ReturnType<
    typeof createMockTypeOrmRepo<R26F18SecurityAuditLedgerStateEntity>
  >;
  let store: TypeOrmR26Batch4StateRepository;
  let service: R26F18E2eeVaultService;
  let controller: R26F18E2eeVaultController;

  const resolveRolesForUser = (userId: string): R26Role[] => {
    if (userId.includes('admin')) {
      return ['admin'];
    }
    if (userId.includes('operator')) {
      return ['operator'];
    }
    if (userId.includes('member')) {
      return ['member'];
    }
    return ['viewer'];
  };

  const makeAuthReq = (
    workspaceId: string,
    userId: string,
    roles: R26Role[] = resolveRolesForUser(userId),
  ) => {
    const token = signR26Token(
      {
        sub: userId,
        workspaceId,
        roles,
        iss: 'twenty-r26-prod',
        aud: 'twenty-r26-api',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      signingSecret,
    );
    return {
      headers: {
        authorization: `Bearer ${token}`,
      },
    };
  };

  beforeEach(() => {
    envService = new R26ProdEnvService({
      get: (k: string) =>
        (
          ({
            APP_SECRET: signingSecret,
            R26_ENCRYPTION_KEY: encryptionSecret,
            R26_AUTH_ISSUER: 'twenty-r26-prod',
            R26_AUTH_AUDIENCE: 'twenty-r26-api',
          }) as Record<string, string>
        )[k],
    });
    authGuard = new R26ProdAuthGuard(envService, undefined, {
      findActiveMembership: async (userId, workspaceId) => ({
        userId,
        workspaceId,
        roles: resolveRolesForUser(userId),
        active: true,
      }),
    });

    const f16Repo = createMockTypeOrmRepo<R26F16ApiKeyGrantStateEntity>();
    const f17Repo =
      createMockTypeOrmRepo<R26F17StoragePartitionCatalogStateEntity>();
    f18Repo = createMockTypeOrmRepo<R26F18SecurityAuditLedgerStateEntity>();
    const f19Repo =
      createMockTypeOrmRepo<R26F19OnboardingProgressStateEntity>();
    const f20Repo =
      createMockTypeOrmRepo<R26F20BillingEntitlementStateEntity>();
    const ledgerRepo = createMockTypeOrmRepo<R26Batch4UsageLedgerEntity>();
    const ckptRepo = createMockTypeOrmRepo<R26Batch4CheckpointEntity>();

    store = new TypeOrmR26Batch4StateRepository(
      f16Repo as unknown as Repository<R26F16ApiKeyGrantStateEntity>,
      f17Repo as unknown as Repository<R26F17StoragePartitionCatalogStateEntity>,
      f18Repo as unknown as Repository<R26F18SecurityAuditLedgerStateEntity>,
      f19Repo as unknown as Repository<R26F19OnboardingProgressStateEntity>,
      f20Repo as unknown as Repository<R26F20BillingEntitlementStateEntity>,
      ledgerRepo as unknown as Repository<R26Batch4UsageLedgerEntity>,
      ckptRepo as unknown as Repository<R26Batch4CheckpointEntity>,
    );
    service = new R26F18E2eeVaultService(store, envService);
    controller = new R26F18E2eeVaultController(authGuard, service);
  });

  it('encrypts secrets with real AES-256-GCM, never persists plaintext in payloadJson, roundtrips decrypt, replays idempotency, and tracks < 6ms SLO', async () => {
    const adminReq = makeAuthReq('ws-alpha', 'user-admin-1');
    const secretValue = 'ssn-999-01-4421-ultra-sensitive-crm-note';

    const created = await controller.create(
      adminReq,
      {
        vaultKeyName: 'crm/contacts/ssn-vault',
        sensitivityTier: 'ZERO_KNOWLEDGE',
        plaintextSecret: secretValue,
        requiredTuples: ['vault:custodian'],
        metadata: { classification: 'PII-TIER-0' },
      },
      'idem-f18-001',
    );

    expect(created.feature).toBe('R26-F18');
    expect(created.replayed).toBe(false);
    expect(created.record.status).toBe('ACTIVE');
    expect(created.record.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(created.keyRotation.keyVersion).toBe(1);
    expect(created.keyRotation.rotatedFromKeyVersion).toBeNull();
    expect(created.keyRotation.dekFingerprintSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(created.rebac.allowed).toBe(true);
    expect(created.rebac.sensitivityTier).toBe('ZERO_KNOWLEDGE');
    expect(created.cloudEvent.specversion).toBe('1.0');
    expect(created.cloudEvent.type).toBe(
      'com.meridian.r26.r08_zero_knowledge_e2ee_sensitive_vault_mode.v1',
    );
    expect(created.latencyMs).toBeGreaterThan(0);
    expect(created.vaultSloMs).toBe(6);

    // Plaintext MUST NEVER appear anywhere in stored payloadJson or CloudEvent
    const serializedRecord = JSON.stringify(created.record.payloadJson);
    expect(serializedRecord).not.toContain(secretValue);
    expect(JSON.stringify(created.cloudEvent)).not.toContain(secretValue);

    const envelope = created.record.payloadJson
      .encryptedEnvelope as R26EncryptedEnvelope;
    expect(envelope.algorithm).toBe('aes-256-gcm');
    expect(envelope.ivHex).toMatch(/^[a-f0-9]{24}$/);
    expect(envelope.authTagHex).toMatch(/^[a-f0-9]{32}$/);
    expect(envelope.ciphertextHex.length).toBeGreaterThan(0);

    // Real AES-256-GCM decryption roundtrip
    const decrypted = await controller.decrypt(adminReq, created.record.id);
    expect(decrypted.plaintextSecret).toBe(secretValue);
    expect(decrypted.keyRotation.keyVersion).toBe(1);

    // Idempotency replay returns identical record without duplicate creation
    const replayed = await controller.create(
      adminReq,
      {
        vaultKeyName: 'crm/contacts/ssn-vault',
        sensitivityTier: 'ZERO_KNOWLEDGE',
        plaintextSecret: secretValue,
        requiredTuples: ['vault:custodian'],
        metadata: { classification: 'PII-TIER-0' },
      },
      'idem-f18-001',
    );
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.id).toBe(created.record.id);

    const listed = await controller.list(adminReq);
    expect(listed.count).toBe(1);
    expect(listed.records[0].id).toBe(created.record.id);
  });

  it('rotates encryption keys on PATCH with rotateKey: true, increments keyVersion, updates dekFingerprintSha256, and re-encrypts cleanly', async () => {
    const opReq = makeAuthReq('ws-alpha', 'user-operator-1');
    const secretValue = 'stripe-live-webhook-signing-key-rk_998877';

    const created = await controller.create(
      opReq,
      {
        vaultKeyName: 'billing/stripe-webhook',
        sensitivityTier: 'RESTRICTED',
        plaintextSecret: secretValue,
      },
      'idem-f18-rot-1',
    );

    const initialEnvelope = created.record.payloadJson
      .encryptedEnvelope as R26EncryptedEnvelope;
    const initialDekFp = created.keyRotation.dekFingerprintSha256;

    const rotated = await controller.update(opReq, created.record.id, {
      expectedVersion: 1,
      rotateKey: true,
    });

    expect(rotated.record.version).toBe(2);
    expect(rotated.keyRotation.keyVersion).toBe(2);
    expect(rotated.keyRotation.rotatedFromKeyVersion).toBe(1);
    expect(rotated.keyRotation.dekFingerprintSha256).not.toBe(initialDekFp);

    const rotatedEnvelope = rotated.record.payloadJson
      .encryptedEnvelope as R26EncryptedEnvelope;
    expect(rotatedEnvelope.ciphertextHex).not.toBe(
      initialEnvelope.ciphertextHex,
    );
    expect(rotatedEnvelope.ivHex).not.toBe(initialEnvelope.ivHex);
    expect(JSON.stringify(rotated.record.payloadJson)).not.toContain(
      secretValue,
    );

    // Decrypt still returns the exact original plaintext after key rotation
    const decryptedAfterRotate = await controller.decrypt(
      opReq,
      created.record.id,
    );
    expect(decryptedAfterRotate.plaintextSecret).toBe(secretValue);
    expect(decryptedAfterRotate.keyRotation.keyVersion).toBe(2);
    expect(decryptedAfterRotate.keyRotation.rotatedFromKeyVersion).toBe(1);

    // Stale expectedVersion -> 409 ConflictException
    await expect(
      controller.update(opReq, created.record.id, {
        expectedVersion: 1,
        rotateKey: true,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces Zanzibar-style ReBAC access checks and fails closed with 403 VAULT_REBAC_DENIED on insufficient role or missing tuple', async () => {
    const adminReq = makeAuthReq('ws-alpha', 'user-admin-1');
    const operatorReq = makeAuthReq('ws-alpha', 'user-operator-1');
    const memberReq = makeAuthReq('ws-alpha', 'user-member-1');

    // Member cannot create RESTRICTED vault -> 403 VAULT_REBAC_DENIED
    let memberErr: ForbiddenException | null = null;
    try {
      await controller.create(
        memberReq,
        {
          vaultKeyName: 'finance/wire-pin',
          sensitivityTier: 'RESTRICTED',
          plaintextSecret: 'pin-482910',
        },
        'idem-rebac-member',
      );
    } catch (error) {
      memberErr = error as ForbiddenException;
    }
    expect(memberErr).toBeInstanceOf(ForbiddenException);
    expect((memberErr?.getResponse() as { code?: string })?.code).toBe(
      'VAULT_REBAC_DENIED',
    );

    // Admin creates ZERO_KNOWLEDGE vault
    const zkEntry = await controller.create(
      adminReq,
      {
        vaultKeyName: 'legal/board-ma-memo',
        sensitivityTier: 'ZERO_KNOWLEDGE',
        plaintextSecret: 'project-apollo-acquisition-terms',
        requiredTuples: ['vault:custodian'],
      },
      'idem-rebac-zk',
    );

    // Operator cannot decrypt ZERO_KNOWLEDGE vault -> 403 VAULT_REBAC_DENIED
    let opDecryptErr: ForbiddenException | null = null;
    try {
      await controller.decrypt(operatorReq, zkEntry.record.id);
    } catch (error) {
      opDecryptErr = error as ForbiddenException;
    }
    expect(opDecryptErr).toBeInstanceOf(ForbiddenException);
    expect((opDecryptErr?.getResponse() as { code?: string })?.code).toBe(
      'VAULT_REBAC_DENIED',
    );

    // Admin with narrowed x-vault-scopes header missing vault:custodian -> 403 VAULT_REBAC_DENIED
    let missingTupleErr: ForbiddenException | null = null;
    try {
      await controller.decrypt(
        adminReq,
        zkEntry.record.id,
        {},
        'vault:confidential,vault:restricted,vault:zero_knowledge',
      );
    } catch (error) {
      missingTupleErr = error as ForbiddenException;
    }
    expect(missingTupleErr).toBeInstanceOf(ForbiddenException);
    expect((missingTupleErr?.getResponse() as { code?: string })?.code).toBe(
      'VAULT_REBAC_DENIED',
    );
  });

  it('rejects tampered AES-256-GCM ciphertext or authTag with fail-closed 403 VAULT_CIPHERTEXT_INTEGRITY_FAILED', async () => {
    const opReq = makeAuthReq('ws-alpha', 'user-operator-1');
    const created = await controller.create(
      opReq,
      {
        vaultKeyName: 'security/root-recovery-seed',
        sensitivityTier: 'RESTRICTED',
        plaintextSecret: 'seed-phrase-alpha-bravo-charlie',
      },
      'idem-f18-tamper',
    );

    // Tamper stored authTag directly in repository row
    const persistedRow = f18Repo.rows.find((r) => r.id === created.record.id);
    expect(persistedRow).toBeDefined();
    const env = persistedRow?.payloadJson
      .encryptedEnvelope as R26EncryptedEnvelope;
    const flippedLastChar = env.authTagHex.endsWith('0') ? '1' : '0';
    env.authTagHex = `${env.authTagHex.slice(0, -1)}${flippedLastChar}`;

    let decryptErr: ForbiddenException | null = null;
    try {
      await controller.decrypt(opReq, created.record.id);
    } catch (error) {
      decryptErr = error as ForbiddenException;
    }
    expect(decryptErr).toBeInstanceOf(ForbiddenException);
    expect((decryptErr?.getResponse() as { code?: string })?.code).toBe(
      'VAULT_CIPHERTEXT_INTEGRITY_FAILED',
    );

    // Key rotation also fails closed when existing ciphertext/authTag is tampered
    await expect(
      controller.update(opReq, created.record.id, {
        expectedVersion: 1,
        rotateKey: true,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('streams SSE checkpoints without leaking plaintext and performs cascading DELETE with immutable usage ledger', async () => {
    const opReq = makeAuthReq('ws-alpha', 'user-operator-1');
    const secretValue = 'never-leak-in-sse-stream-token-999';

    const created = await controller.create(
      opReq,
      {
        vaultKeyName: 'ops/db-replica-secret',
        sensitivityTier: 'CONFIDENTIAL',
        plaintextSecret: secretValue,
      },
      'idem-f18-sse',
    );

    await controller.update(opReq, created.record.id, {
      expectedVersion: 1,
      rotateKey: true,
    });

    const sse = await controller.stream(opReq, created.record.id);
    expect(sse).toContain('event: checkpoint');
    expect(sse).toContain('VAULT_SECRET_SEALED');
    expect(sse).toContain('VAULT_KEY_ROTATED');
    expect(sse).toContain('event: state');
    expect(sse).not.toContain(secretValue);

    const deleted = await controller.remove(opReq, created.record.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.checkpointsRemoved).toBe(2);

    const usage = await controller.usage(opReq);
    expect(usage.totalUnits).toBe(2);
    expect(usage.totalEvents).toBe(3);
  });

  it('enforces fail-closed auth (401), RBAC (403), validation (400), cross-tenant isolation (404), and per-tenant [SES-2] degraded fallback', async () => {
    // 401 Unauthenticated spoofed headers
    await expect(
      controller.list({
        headers: { 'x-tenant-id': 'ws-alpha', 'x-actor-id': 'attacker' },
      }),
    ).rejects.toThrow(UnauthorizedException);

    // 403 Viewer cannot create vault entry
    const viewerReq = makeAuthReq('ws-alpha', 'user-viewer-1', ['viewer']);
    await expect(
      controller.create(
        viewerReq,
        {
          vaultKeyName: 'crm/test',
          sensitivityTier: 'CONFIDENTIAL',
          plaintextSecret: 'secret-1',
        },
        'idem-viewer-denied',
      ),
    ).rejects.toThrow(ForbiddenException);

    // 400 Invalid payload rejected by Zod
    const alphaReq = makeAuthReq('ws-alpha', 'user-operator-1');
    await expect(
      controller.create(
        alphaReq,
        {
          vaultKeyName: 'invalid key name with spaces!',
          plaintextSecret: '',
        },
        'idem-bad-input',
      ),
    ).rejects.toThrow(BadRequestException);

    // Per-tenant degraded mode affects ONLY ws-alpha
    const betaReq = makeAuthReq('ws-beta', 'user-operator-2');
    await controller.setDegradedMode(alphaReq, { degraded: true });

    const degradedRes = await controller.create(
      alphaReq,
      {
        vaultKeyName: 'crm/degraded-key',
        sensitivityTier: 'CONFIDENTIAL',
        plaintextSecret: 'degraded-mode-secret',
      },
      'idem-degraded',
    );
    expect(degradedRes.record.status).toBe('DEGRADED');
    expect(degradedRes.fallback?.degraded_fallback_used).toBe(true);
    expect(degradedRes.fallback?.code).toBe('OWN16_PROVIDER_UNAVAILABLE');

    // Cross-tenant read & decrypt from ws-beta -> 404 NotFoundException
    await expect(
      controller.getOne(betaReq, degradedRes.record.id),
    ).rejects.toThrow(NotFoundException);
    await expect(
      controller.decrypt(betaReq, degradedRes.record.id),
    ).rejects.toThrow(NotFoundException);

    // ws-beta is NOT degraded
    const betaRes = await controller.create(
      betaReq,
      {
        vaultKeyName: 'crm/beta-key',
        sensitivityTier: 'CONFIDENTIAL',
        plaintextSecret: 'beta-tenant-secret',
      },
      'idem-beta',
    );
    expect((betaRes.record as R26StateRow).status).toBe('ACTIVE');
    expect(betaRes.fallback).toBeUndefined();
  });

  it('fails closed with 503 when encryption secret is unconfigured and enforces per-tenant 429 rate limiting', async () => {
    const missingSecretEnv = new R26ProdEnvService({
      get: () => undefined,
    });
    const failClosedService = new R26F18E2eeVaultService(
      store,
      missingSecretEnv,
    );

    await expect(
      failClosedService.createVaultEntry(
        {
          tenantId: 'ws-alpha',
          actorId: 'user-operator-1',
          roles: ['operator'],
          authMethod: 'bearer_token',
        },
        'idem-no-secret',
        {
          vaultKeyName: 'crm/unconfigured',
          sensitivityTier: 'CONFIDENTIAL',
          plaintextSecret: 'secret-value',
          keyVersion: 1,
          requiredTuples: [],
        },
      ),
    ).rejects.toThrow(ServiceUnavailableException);

    // Exhaust 120-token per-tenant bucket synchronously (no setTimeout)
    for (let i = 0; i < 120; i += 1) {
      await service.listVaultEntries('ws-burst', 10);
    }
    await expect(service.listVaultEntries('ws-burst', 10)).rejects.toThrow(
      HttpException,
    );
  });
});
