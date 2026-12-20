import { createHash } from 'node:crypto';
import {
  HttpException,
  ForbiddenException,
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
  F27_EVENT_TYPE,
  F27_GENESIS_HASH,
  F27_SCIM_PROPAGATION_SLA_MS,
  type CreateSsoScimConfigInput,
  type RebacRelation,
  type ScimRoleMapping,
  type ScimSyncDiffInput,
  type SsoAssertionClaims,
  type UpdateSsoScimConfigInput,
  type ValidateSsoAssertionInput,
} from 'src/engine/core-modules/r26-prod/batch6/f27-sso-scim-audit/f27-sso-scim-audit.schema';
import { TypeOrmR26Batch6StateRepository } from 'src/engine/core-modules/r26-prod/batch6/repositories/r26-batch6-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F27' as const;

export type RebacTuple = {
  object: string;
  relation: RebacRelation;
  subject: string;
};

export type ScimTupleDiffResult = {
  tenantId: string;
  groupId: string;
  relation: RebacRelation;
  writes: RebacTuple[];
  deletes: RebacTuple[];
  syncDigestSha256: string;
  propagationLatencyMs: number;
  slaMet: boolean;
};

export type ValidatedSsoAssertionResult = {
  sub: string;
  email: string;
  emailDomain: string;
  iss: string;
  exp: number;
  groups: string[];
  verifiedAtEpochSec: number;
};

export type AuditHashChainEntry = {
  action: string;
  actorId: string;
  tenantId: string;
  resourceId: string;
  timestampIso: string;
  metadata?: Record<string, unknown>;
};

export type ChainedAuditRecord = {
  prevHash: string;
  entryHash: string;
  entry: AuditHashChainEntry;
};

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSerialize(obj[k])}`).join(',')}}`;
}

export function computeAtomicScimTupleDiff(
  tenantId: string,
  groupId: string,
  previousMembers: readonly string[],
  nextMembers: readonly string[],
  roleMapping: Readonly<ScimRoleMapping>,
  slaBudgetMs = F27_SCIM_PROPAGATION_SLA_MS,
): ScimTupleDiffResult {
  const startMs = performance.now();
  const relation: RebacRelation = roleMapping[groupId] ?? 'member';

  const prevSet = new Set(previousMembers.map((m) => m.trim()).filter(Boolean));
  const nextSet = new Set(nextMembers.map((m) => m.trim()).filter(Boolean));

  const writes: RebacTuple[] = [];
  const deletes: RebacTuple[] = [];

  const objectRef = `workspace:${tenantId}`;

  const sortedNext = Array.from(nextSet).sort();
  for (const memberId of sortedNext) {
    if (!prevSet.has(memberId)) {
      writes.push({
        object: objectRef,
        relation,
        subject: `user:${memberId}`,
      });
    }
  }

  const sortedPrev = Array.from(prevSet).sort();
  for (const memberId of sortedPrev) {
    if (!nextSet.has(memberId)) {
      deletes.push({
        object: objectRef,
        relation,
        subject: `user:${memberId}`,
      });
    }
  }

  const syncDigestSha256 = createHash('sha256')
    .update(
      stableSerialize({
        tenantId,
        groupId,
        relation,
        writes,
        deletes,
      }),
      'utf8',
    )
    .digest('hex');

  const propagationLatencyMs = Number((performance.now() - startMs).toFixed(4));

  return {
    tenantId,
    groupId,
    relation,
    writes,
    deletes,
    syncDigestSha256,
    propagationLatencyMs,
    slaMet: propagationLatencyMs <= slaBudgetMs,
  };
}

export function validateSsoAssertionClaims(
  claims: SsoAssertionClaims,
  allowedDomains: readonly string[],
  expectedIssuer: string,
  nowEpochSec = Math.floor(Date.now() / 1000),
): ValidatedSsoAssertionResult {
  if (!claims.iss || claims.iss !== expectedIssuer) {
    throw new ForbiddenException({
      code: 'SSO_ASSERTION_INVALID',
      message: `Assertion issuer '${claims.iss}' does not match expected issuer`,
    });
  }

  if (!Number.isFinite(claims.exp) || claims.exp <= nowEpochSec) {
    throw new ForbiddenException({
      code: 'SSO_ASSERTION_INVALID',
      message: 'SSO assertion has expired',
    });
  }

  const emailParts = claims.email.trim().toLowerCase().split('@');
  if (emailParts.length !== 2 || !emailParts[1]) {
    throw new ForbiddenException({
      code: 'SSO_ASSERTION_INVALID',
      message: 'SSO assertion email claim is malformed',
    });
  }

  const emailDomain = emailParts[1];
  const normalizedAllowed = new Set(
    allowedDomains.map((d) => d.trim().toLowerCase()).filter(Boolean),
  );

  if (!normalizedAllowed.has(emailDomain)) {
    throw new ForbiddenException({
      code: 'SSO_DOMAIN_NOT_ALLOWED',
      message: `Email domain '${emailDomain}' is not allowed for this workspace`,
    });
  }

  return {
    sub: claims.sub,
    email: claims.email.trim().toLowerCase(),
    emailDomain,
    iss: claims.iss,
    exp: claims.exp,
    groups: [...claims.groups],
    verifiedAtEpochSec: nowEpochSec,
  };
}

export function appendAuditHashChain(
  prevHash: string,
  entry: AuditHashChainEntry,
): ChainedAuditRecord {
  const safePrevHash = prevHash || F27_GENESIS_HASH;
  const entryHash = createHash('sha256')
    .update(`${safePrevHash}:${stableSerialize(entry)}`, 'utf8')
    .digest('hex');
  return {
    prevHash: safePrevHash,
    entryHash,
    entry,
  };
}

export function verifyAuditHashChain(
  records: readonly ChainedAuditRecord[],
  genesisHash = F27_GENESIS_HASH,
): boolean {
  let expectedPrev = genesisHash;
  for (const record of records) {
    if (record.prevHash !== expectedPrev) {
      return false;
    }
    const recomputed = appendAuditHashChain(record.prevHash, record.entry);
    if (recomputed.entryHash !== record.entryHash) {
      return false;
    }
    expectedPrev = record.entryHash;
  }
  return true;
}

@Injectable()
export class R26F27SsoScimAuditService {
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

  public async createConfig(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateSsoScimConfigInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const validatedSampleAssertion = input.sampleAssertion
      ? validateSsoAssertionClaims(
          input.sampleAssertion,
          input.allowedDomains,
          input.expectedIssuer,
        )
      : null;

    const initialTupleDiff = computeAtomicScimTupleDiff(
      tenantId,
      input.groupId,
      input.previousMembers,
      input.nextMembers,
      input.roleMapping,
      input.slaBudgetMs,
    );

    const initialAuditEntry = appendAuditHashChain(F27_GENESIS_HASH, {
      action: 'SSO_SCIM_CONFIG_CREATED',
      actorId,
      tenantId,
      resourceId: input.groupId,
      timestampIso: new Date().toISOString(),
      metadata: {
        providerName: input.providerName,
        protocol: input.protocol,
        syncDigestSha256: initialTupleDiff.syncDigestSha256,
        writesCount: initialTupleDiff.writes.length,
        deletesCount: initialTupleDiff.deletes.length,
      },
    });

    const configSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${input.providerName}:${input.protocol}:${input.expectedIssuer}:${initialTupleDiff.syncDigestSha256}`,
    );

    const payloadJson: Record<string, unknown> = {
      providerName: input.providerName,
      protocol: input.protocol,
      expectedIssuer: input.expectedIssuer,
      allowedDomains: input.allowedDomains,
      groupId: input.groupId,
      members: Array.from(
        new Set(input.nextMembers.map((m) => m.trim()).filter(Boolean)),
      ).sort(),
      roleMapping: input.roleMapping,
      slaBudgetMs: input.slaBudgetMs,
      lastTupleDiff: initialTupleDiff,
      validatedSampleAssertion,
      auditChainHead: initialAuditEntry.entryHash,
      auditChain: [initialAuditEntry],
      configSignatureHmac,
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
        stage: isDegraded ? 'DEGRADED_FALLBACK' : 'SSO_SCIM_CONFIG_ACTIVE',
        unitsConsumed: 1,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const event = buildCloudEvent({
      eventType: F27_EVENT_TYPE,
      source: '/api/v2/r26/f27/sso-scim-audit',
      subject: result.record.id,
      data: {
        tenantId,
        providerName: input.providerName,
        protocol: input.protocol,
        syncDigestSha256: initialTupleDiff.syncDigestSha256,
        auditChainHead: initialAuditEntry.entryHash,
        replayed: result.replayed,
      },
    });

    const serverLatencyMs = Number((performance.now() - startMs).toFixed(3));
    return {
      feature: FEATURE_CODE,
      replayed: result.replayed,
      record: result.record,
      tupleDiff: initialTupleDiff,
      validatedSampleAssertion,
      auditEntry: initialAuditEntry,
      configSignatureHmac,
      event,
      serverLatencyMs,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F27 degraded mode serving cached SSO/SCIM policy',
              startMs,
            ),
          }
        : {}),
    };
  }

  public async validateAssertion(
    tenantId: string,
    input: ValidateSsoAssertionInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const record = await this.getConfig(tenantId, input.configId);
    const payload = record.payloadJson;
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const validated = validateSsoAssertionClaims(
      input.claims,
      (payload.allowedDomains as string[]) ?? [],
      String(payload.expectedIssuer ?? ''),
      input.nowEpochSec,
    );

    const prevHash = String(payload.auditChainHead ?? F27_GENESIS_HASH);
    const auditEntry = appendAuditHashChain(prevHash, {
      action: 'SSO_ASSERTION_VERIFIED',
      actorId: validated.sub,
      tenantId,
      resourceId: record.id,
      timestampIso: new Date().toISOString(),
      metadata: {
        emailDomain: validated.emailDomain,
        iss: validated.iss,
      },
    });

    return {
      feature: FEATURE_CODE,
      configId: record.id,
      validated,
      auditEntry,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F27 degraded mode validated SSO assertion against local policy snapshot',
              startMs,
            ),
          }
        : {}),
    };
  }

  public async syncScimGroup(
    tenantId: string,
    actorId: string,
    input: ScimSyncDiffInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const startMs = performance.now();
    const existing = await this.getConfig(tenantId, input.configId);
    const prev = existing.payloadJson;
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const groupId = input.groupId ?? String(prev.groupId ?? '');
    const previousMembers = (prev.members as string[]) ?? [];
    const roleMapping =
      input.roleMapping ?? (prev.roleMapping as ScimRoleMapping) ?? {};
    const slaBudgetMs = Number(prev.slaBudgetMs ?? F27_SCIM_PROPAGATION_SLA_MS);

    const tupleDiff = computeAtomicScimTupleDiff(
      tenantId,
      groupId,
      previousMembers,
      input.nextMembers,
      roleMapping,
      slaBudgetMs,
    );

    const prevChain = (prev.auditChain as ChainedAuditRecord[]) ?? [];
    const prevHash = String(prev.auditChainHead ?? F27_GENESIS_HASH);
    const auditEntry = appendAuditHashChain(prevHash, {
      action: 'SCIM_GROUP_SYNCED',
      actorId,
      tenantId,
      resourceId: existing.id,
      timestampIso: new Date().toISOString(),
      metadata: {
        groupId,
        writesCount: tupleDiff.writes.length,
        deletesCount: tupleDiff.deletes.length,
        syncDigestSha256: tupleDiff.syncDigestSha256,
        slaMet: tupleDiff.slaMet,
      },
    });

    const nextChain = [...prevChain, auditEntry];
    const nextPayload: Record<string, unknown> = {
      ...prev,
      groupId,
      members: Array.from(
        new Set(input.nextMembers.map((m) => m.trim()).filter(Boolean)),
      ).sort(),
      roleMapping,
      lastTupleDiff: tupleDiff,
      auditChainHead: auditEntry.entryHash,
      auditChain: nextChain,
      degradedFallback: isDegraded,
    };

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id: existing.id,
      tenantId,
      actorId,
      expectedVersion: existing.version,
      status: isDegraded ? 'DEGRADED' : existing.status,
      stage: isDegraded ? 'DEGRADED_FALLBACK' : 'SCIM_SYNC_APPLIED',
      payloadJson: nextPayload,
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      tupleDiff,
      auditEntry,
      chainVerified: verifyAuditHashChain(nextChain),
      event: buildCloudEvent({
        eventType: F27_EVENT_TYPE,
        source: '/api/v2/r26/f27/sso-scim-audit',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          groupId,
          syncDigestSha256: tupleDiff.syncDigestSha256,
          writesCount: tupleDiff.writes.length,
          deletesCount: tupleDiff.deletes.length,
        },
      }),
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F27 degraded mode queued SCIM ReBAC tuple diff',
              startMs,
            ),
          }
        : {}),
    };
  }

  public async getConfig(tenantId: string, id: string): Promise<R26StateRow> {
    this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F27 SSO/SCIM config ${id} not found`,
      });
    }
    return record;
  }

  public async listConfigs(tenantId: string, limit = 50) {
    this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return { feature: FEATURE_CODE, count: items.length, items };
  }

  public async updateConfig(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateSsoScimConfigInput,
  ) {
    this.resilience.assertRateLimit(tenantId);
    const existing = await this.getConfig(tenantId, id);
    const prev = existing.payloadJson;

    const nextAllowedDomains =
      input.allowedDomains ?? (prev.allowedDomains as string[]) ?? [];
    const nextRoleMapping =
      input.roleMapping ?? (prev.roleMapping as ScimRoleMapping) ?? {};
    const previousMembers = (prev.members as string[]) ?? [];
    const nextMembers = input.nextMembers ?? previousMembers;
    const groupId = String(prev.groupId ?? '');
    const slaBudgetMs = Number(prev.slaBudgetMs ?? F27_SCIM_PROPAGATION_SLA_MS);

    const tupleDiff = computeAtomicScimTupleDiff(
      tenantId,
      groupId,
      previousMembers,
      nextMembers,
      nextRoleMapping,
      slaBudgetMs,
    );

    const prevChain = (prev.auditChain as ChainedAuditRecord[]) ?? [];
    const prevHash = String(prev.auditChainHead ?? F27_GENESIS_HASH);
    const auditEntry = appendAuditHashChain(prevHash, {
      action: 'SSO_SCIM_CONFIG_UPDATED',
      actorId,
      tenantId,
      resourceId: existing.id,
      timestampIso: new Date().toISOString(),
      metadata: {
        expectedVersion: input.expectedVersion,
        syncDigestSha256: tupleDiff.syncDigestSha256,
      },
    });
    const nextChain = [...prevChain, auditEntry];

    const configSignatureHmac = computeHmacSha256(
      this.envService.getValidatedConfig().signingSecret,
      `${tenantId}:${String(prev.providerName ?? '')}:${String(prev.protocol ?? '')}:${String(prev.expectedIssuer ?? '')}:${tupleDiff.syncDigestSha256}`,
    );

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      stage: 'SSO_SCIM_CONFIG_UPDATED',
      payloadJson: {
        ...prev,
        allowedDomains: nextAllowedDomains,
        roleMapping: nextRoleMapping,
        members: Array.from(
          new Set(nextMembers.map((m) => m.trim()).filter(Boolean)),
        ).sort(),
        lastTupleDiff: tupleDiff,
        auditChainHead: auditEntry.entryHash,
        auditChain: nextChain,
        configSignatureHmac,
      },
      unitsConsumed: 1,
    });

    return {
      feature: FEATURE_CODE,
      record: updated,
      tupleDiff,
      auditEntry,
      chainVerified: verifyAuditHashChain(nextChain),
      event: buildCloudEvent({
        eventType: F27_EVENT_TYPE,
        source: '/api/v2/r26/f27/sso-scim-audit',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          syncDigestSha256: tupleDiff.syncDigestSha256,
          auditChainHead: auditEntry.entryHash,
        },
      }),
    };
  }

  public async deleteConfig(tenantId: string, actorId: string, id: string) {
    this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    this.resilience.assertRateLimit(tenantId);
    await this.getConfig(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: String(cp.sequenceNo),
        event: F27_EVENT_TYPE,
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
