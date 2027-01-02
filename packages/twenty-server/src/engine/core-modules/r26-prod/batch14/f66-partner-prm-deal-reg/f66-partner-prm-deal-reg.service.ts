import { z } from 'zod';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  BadRequestException,
  ServiceUnavailableException,
  ForbiddenException,
  ConflictException,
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
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F66_EVENT_TYPE,
  F66_FEATURE_CODE,
  type CreatePartnerDealRegInput,
  type ExistingClaimInput,
  type PartnerTier,
  type UpdatePartnerDealRegInput,
} from 'src/engine/core-modules/r26-prod/batch14/f66-partner-prm-deal-reg/f66-partner-prm-deal-reg.schema';
import { TypeOrmR26Batch14StateRepository } from 'src/engine/core-modules/r26-prod/batch14/repositories/r26-batch14-state.repository';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
export type PartnerDealRegistrationResult = {
  partnerId: string;
  partnerOrgName: string;
  partnerTier: PartnerTier;
  r22PartnerRoleScope: string;
  partnerRowIsolationKey: string;
  prospectCompanyName: string;
  normalizedProspectDomain: string;
  domainFingerprintSha256: string;
  duplicateClaimCount: number;
  persistedClaimsChecked: number;
  channelConflictDetected: boolean;
  estimatedArrUsd: number;
  currency: string;
  commissionRatePct: number;
  estimatedCommissionUsd: number;
  protectionWindowDays: number;
  protectionExpiresAtIso: string;
  r20PayoutReady: boolean;
  registrationDigestSha256: string;
  attestationHmac: string;
};

const TIER_COMMISSION_PCT: Record<PartnerTier, number> = {
  REGISTERED: 10,
  SILVER: 15,
  GOLD: 20,
  PLATINUM: 25,
};

function firstNonEmptyString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
}

function extractPersistedDomainClaims(
  records: readonly R26StateRow[],
  excludeIdempotencyKey: string,
  excludePartnerId: string,
  referenceTimeMs: number,
): {
  persistedClaims: ExistingClaimInput[];
  persistedClaimsChecked: number;
} {
  const persistedClaims: ExistingClaimInput[] = [];
  let persistedClaimsChecked = 0;

  for (const record of records) {
    if (record.idempotencyKey === excludeIdempotencyKey) {
      continue;
    }
    const statusUpper = String(record.status).toUpperCase();
    if (statusUpper === 'FAILED' || statusUpper === 'ARCHIVED') {
      continue;
    }
    const payload = record.payloadJson as Record<string, unknown>;
    const payloadInput = payload.input as Record<string, unknown> | undefined;
    const payloadRegistration = payload.registration as
      | Record<string, unknown>
      | undefined;

    const rawDomain = firstNonEmptyString(
      payload.customerDomain,
      payloadRegistration?.normalizedProspectDomain,
      payloadInput?.prospectDomain,
    );
    const partnerId = firstNonEmptyString(
      payload.partnerId,
      payloadRegistration?.partnerId,
      payloadInput?.partnerId,
    );
    const expiresAtIso = firstNonEmptyString(
      payload.expiresAtIso,
      payloadRegistration?.protectionExpiresAtIso,
    );

    if (!rawDomain || !partnerId || !expiresAtIso) {
      continue;
    }

    const expiryMs = Date.parse(expiresAtIso);
    if (!Number.isFinite(expiryMs) || expiryMs <= referenceTimeMs) {
      continue;
    }

    persistedClaimsChecked += 1;

    if (partnerId === excludePartnerId) {
      continue;
    }

    persistedClaims.push({
      claimId: record.id,
      partnerId,
      prospectDomain: rawDomain,
      protectionExpiresAtIso: expiresAtIso,
      status: 'APPROVED',
    });
  }

  return { persistedClaims, persistedClaimsChecked };
}

export function normalizeProspectDomain(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (value.includes('@')) {
    throw new BadRequestException('Invalid prospect host');
  }
  let url: URL;
  try {
    url = new URL(value.includes('://') ? value : 'https://' + value);
  } catch {
    throw new BadRequestException('Invalid account host');
  }
  const domain = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    domain.length > 253 ||
    !domain.includes('.') ||
    domain
      .split('.')
      .some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    /^\d+$/.test(domain.split('.').pop() ?? '')
  ) {
    throw new BadRequestException('Invalid account host');
  }
  return domain;
}

export function computePartnerDealRegistration(
  tenantId: string,
  input: CreatePartnerDealRegInput,
  signingSecret: string,
  persistedClaimsChecked = 0,
): PartnerDealRegistrationResult {
  const normalizedDomain = normalizeProspectDomain(input.prospectDomain);
  const registeredMs = Date.parse(input.registeredAtIso);
  if (!Number.isFinite(registeredMs)) {
    throw new BadRequestException('Invalid registeredAtIso timestamp');
  }

  const conflictingClaims = input.existingActiveClaims.filter((claim) => {
    if (claim.status === 'EXPIRED' || claim.status === 'REJECTED') {
      return false;
    }
    const claimDomain = normalizeProspectDomain(claim.prospectDomain);
    const claimExpiryMs = Date.parse(claim.protectionExpiresAtIso);
    const stillProtected =
      Number.isFinite(claimExpiryMs) && claimExpiryMs > registeredMs;
    return claimDomain === normalizedDomain && stillProtected;
  });

  if (conflictingClaims.length > 0) {
    throw new ConflictException({
      code: 'PARTNER_DEAL_DOMAIN_CONFLICT',
      message: `Duplicate deal claim blocked for domain '${normalizedDomain}' (${conflictingClaims.length} active protected claim(s))`,

      persistedClaimsChecked,
    });
  }

  const commissionRatePct = TIER_COMMISSION_PCT[input.partnerTier];
  const estimatedCommissionUsd = Number(
    ((input.estimatedArrUsd * commissionRatePct) / 100).toFixed(2),
  );
  const protectionExpiresAtIso = new Date(
    registeredMs + input.protectionWindowDays * 24 * 60 * 60 * 1000,
  ).toISOString();

  const domainFingerprintSha256 = createHash('sha256')
    .update(`${tenantId}:${normalizedDomain}`)
    .digest('hex');

  const partnerRowIsolationKey = createHash('sha256')
    .update(`${tenantId}:${input.partnerId}:${input.r22PartnerRoleScope}`)
    .digest('hex')
    .slice(0, 32);

  const registrationDigestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        tenantId,
        partnerId: input.partnerId,
        normalizedDomain,
        estimatedArrUsd: input.estimatedArrUsd,
        commissionRatePct,
        protectionExpiresAtIso,
      }),
    )
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    `${tenantId}:${F66_FEATURE_CODE}:${registrationDigestSha256}`,
    signingSecret,
  );

  return {
    partnerId: input.partnerId,
    partnerOrgName: input.partnerOrgName,
    partnerTier: input.partnerTier,
    r22PartnerRoleScope: input.r22PartnerRoleScope,
    partnerRowIsolationKey,
    prospectCompanyName: input.prospectCompanyName,
    normalizedProspectDomain: normalizedDomain,
    domainFingerprintSha256,
    duplicateClaimCount: 0,
    persistedClaimsChecked,
    channelConflictDetected: false,
    estimatedArrUsd: input.estimatedArrUsd,
    currency: input.currency.toUpperCase(),
    commissionRatePct,
    estimatedCommissionUsd,
    protectionWindowDays: input.protectionWindowDays,
    protectionExpiresAtIso,
    r20PayoutReady: Boolean(input.r20PayoutAccountId),
    registrationDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F66PartnerPrmDealRegService {
  constructor(
    @Inject(R26TenantResilienceGuard)
    private readonly resilience: R26TenantResilienceGuard,
    @Inject(TypeOrmR26Batch14StateRepository)
    private readonly repository: TypeOrmR26Batch14StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
    @Optional()
    private readonly cloudEventBus?: R26CloudEventBusService,
  ) {}

  public async setDegradedMode(tenantId: string, degraded: boolean) {
    await this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F66_FEATURE_CODE,
      tenantId,
      degradedMode: await this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createDealRegistration(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreatePartnerDealRegInput,
  ): Promise<
    | {
        record: R26StateRow;
        replayed: boolean;
        checkpointId: string | null;
        registration: PartnerDealRegistrationResult;
        persistedClaimsChecked: number;
        cloudEvent: ReturnType<typeof buildCloudEvent>;
        latencyMs: number;
      }
    | R26Ses2FallbackEnvelope
  > {
    const start = performance.now();
    await this.resilience.assertRateLimit(tenantId);

    if (await this.resilience.isTenantDegraded(tenantId)) {
      return buildSes2FallbackEnvelope(
        F66_FEATURE_CODE,
        30,
        'Partner PRM deal registration portal is in tenant-scoped degraded mode; no new claim was saved.',
      );
    }

    try {
      const { signingSecret } = this.envService.getValidatedConfig();
      const persistedRecords = await this.repository.listByTenant(
        F66_FEATURE_CODE,
        tenantId,
        200,
      );
      const isSameKeyReplay = persistedRecords.some(
        (record) => record.idempotencyKey === idempotencyKey,
      );
      const registeredMs = Date.now();
      const { persistedClaims, persistedClaimsChecked } = isSameKeyReplay
        ? {
            persistedClaims: [] as ExistingClaimInput[],
            persistedClaimsChecked: 0,
          }
        : extractPersistedDomainClaims(
            persistedRecords,
            idempotencyKey,
            input.partnerId,
            Number.isFinite(registeredMs) ? registeredMs : Date.now(),
          );
      const effectiveInput: CreatePartnerDealRegInput =
        persistedClaims.length > 0
          ? {
              ...input,
              existingActiveClaims: [
                ...input.existingActiveClaims,
                ...persistedClaims,
              ],
            }
          : input;

      const registration = computePartnerDealRegistration(
        tenantId,
        {
          ...effectiveInput,
          registeredAtIso: new Date(registeredMs).toISOString(),
        },
        signingSecret,
        persistedClaimsChecked,
      );

      const upsert = await this.repository.createIdempotent(F66_FEATURE_CODE, {
        requestPayload: { ...input },
        tenantId,
        actorId,
        idempotencyKey,
        status: 'ACTIVE',
        stage: 'DEAL_REGISTERED',
        unitsConsumed: 1,
        payloadJson: {
          input: {
            ...input,
            registeredAtIso: new Date(registeredMs).toISOString(),
          },
          protectedFrom: registeredMs,
          protectedUntil: Date.parse(registration.protectionExpiresAtIso),
          registration,
        },
      });

      await this.resilience.recordSuccess(tenantId);
      const latencyMs = Number((performance.now() - start).toFixed(3));
      const cloudEvent = buildCloudEvent({
        eventType: F66_EVENT_TYPE,
        source: `urn:meridian:r26:${F66_FEATURE_CODE.toLowerCase()}`,
        subject: upsert.record.id,
        data: {
          tenantId,
          id: upsert.record.id,
          partnerId: registration.partnerId,
          normalizedProspectDomain: registration.normalizedProspectDomain,
          persistedClaimsChecked: registration.persistedClaimsChecked,
          estimatedArrUsd: registration.estimatedArrUsd,
          estimatedCommissionUsd: registration.estimatedCommissionUsd,
          registrationDigestSha256: registration.registrationDigestSha256,
        },
      });
      if (!upsert.replayed) {
        this.cloudEventBus?.publish(F66_FEATURE_CODE, cloudEvent);
      }

      return {
        ...upsert,
        registration: upsert.record.payloadJson
          .registration as PartnerDealRegistrationResult,
        persistedClaimsChecked: registration.persistedClaimsChecked,
        cloudEvent,
        latencyMs,
      };
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === '23P01') {
        throw new ConflictException({
          code: 'PARTNER_DEAL_DOMAIN_CONFLICT',
          message: 'Domain already protected',
        });
      }
      if (!(error instanceof HttpException) || error.getStatus() >= 500) {
        await this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
  }

  public async listDealRegistrations(tenantId: string, owner: string | null) {
    await this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      F66_FEATURE_CODE,
      tenantId,
      50,
      owner ?? undefined,
    );
    return {
      feature: F66_FEATURE_CODE,
      tenantId,
      degradedMode: await this.resilience.isTenantDegraded(tenantId),
      total: items.length,
      items,
    };
  }

  public async getDealRegistration(
    tenantId: string,
    id: string,
    owner: string | null,
  ) {
    await this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F66_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record || (owner !== null && record.createdBy !== owner)) {
      throw new NotFoundException(
        `${F66_FEATURE_CODE} deal registration ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F66_FEATURE_CODE,
      tenantId,
      id,
    );
    return {
      feature: F66_FEATURE_CODE,
      record,
      checkpoints,
      degradedMode: await this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async payout(tenantId: string, actorId: string, id: string) {
    const { record } = await this.getDealRegistration(tenantId, id, null);
    const input = record.payloadJson.input as CreatePartnerDealRegInput;
    const registration = record.payloadJson.registration as {
      estimatedCommissionUsd: number;
    };
    if (record.status !== 'COMPLETED' || !input.r20PayoutAccountId) {
      throw new ConflictException('Approved deal and payout account required');
    }
    const partnerId = input.partnerId;
    const accountId = input.r20PayoutAccountId;
    const amountCents = Math.round(registration.estimatedCommissionUsd * 100);
    const key = tenantId + ':' + id;
    const call = async (service: 'R22' | 'R20'): Promise<unknown> => {
      const url = process.env['R26_' + service + '_PARTNER_URL'],
        token = process.env['R26_' + service + '_PARTNER_TOKEN'];
      if (
        !url ||
        !token ||
        !URL.canParse(url) ||
        new URL(url).protocol !== 'https:'
      ) {
        throw new ServiceUnavailableException('Partner gateway unavailable');
      }
      return fetch(url, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          'idempotency-key': key,
        },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({
          tenantId,
          actorId,
          partnerId,
          accountId,
          id,
          amountCents,
          currency: 'USD',
        }),
      })
        .then(async (r) => (r.ok ? await r.json() : null))
        .catch(() => null);
    };
    const binding = z.object({
      tenantId: z.literal(tenantId),
      partnerId: z.literal(partnerId),
      accountId: z.literal(accountId),
    });
    if (
      !binding
        .extend({
          actorId: z.literal(actorId),
          allowed: z.literal(true),
          permission: z.literal('partner:payout'),
        })
        .safeParse(await call('R22')).success
    ) {
      throw new ForbiddenException();
    }
    if (record.payloadJson.payout) {
      return record.payloadJson.payout;
    }
    const result = binding
      .extend({
        id: z.literal(id),
        amountCents: z.literal(amountCents),
        currency: z.literal('USD'),
        payoutId: z.string().min(1),
        paid: z.literal(true),
      })
      .safeParse(await call('R20'));
    if (!result.success) {
      throw new ServiceUnavailableException('Missing payout receipt');
    }
    await this.repository.updateOptimistic(F66_FEATURE_CODE, {
      tenantId,
      actorId,
      id,
      expectedVersion: record.version,
      stage: 'PARTNER_PAID',
      status: 'COMPLETED',
      unitsConsumed: 1,
      payloadJson: { ...record.payloadJson, payout: result.data },
    });
    return result.data;
  }
  public async updateDealRegistration(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdatePartnerDealRegInput,
  ) {
    const start = performance.now();
    await this.resilience.assertRateLimit(tenantId);

    const existing = await this.repository.findById(
      F66_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException(
        `${F66_FEATURE_CODE} deal registration ${id} not found`,
      );
    }

    if (
      input.protectionWindowDays !== undefined &&
      input.protectionWindowDays !==
        (existing.payloadJson.input as CreatePartnerDealRegInput)
          .protectionWindowDays
    ) {
      throw new ConflictException('Protection window locked at registration');
    }
    if (existing.payloadJson.payout) {
      throw new ConflictException('Payout is final');
    }
    const existingInput = (existing.payloadJson.input ??
      {}) as CreatePartnerDealRegInput;
    const mergedInput: CreatePartnerDealRegInput = {
      ...existingInput,
      partnerTier: input.partnerTier ?? existingInput.partnerTier,
      estimatedArrUsd: input.estimatedArrUsd ?? existingInput.estimatedArrUsd,
      protectionWindowDays:
        input.protectionWindowDays ?? existingInput.protectionWindowDays,
      r20PayoutAccountId:
        input.r20PayoutAccountId ?? existingInput.r20PayoutAccountId,
    };

    const { signingSecret } = this.envService.getValidatedConfig();
    const registration = computePartnerDealRegistration(
      tenantId,
      mergedInput,
      signingSecret,
    );

    const nextStatus: R26StateStatus = input.status ?? existing.status;
    const updated = await this.repository.updateOptimistic(F66_FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      stage: 'DEAL_REG_UPDATED',
      unitsConsumed: 1,
      payloadJson: {
        protectedFrom: existing.payloadJson.protectedFrom,
        protectedUntil: Date.parse(registration.protectionExpiresAtIso),
        input: mergedInput,
        registration,
        approvalNote: input.approvalNote ?? null,
      },
    });

    const latencyMs = Number((performance.now() - start).toFixed(3));
    return {
      feature: F66_FEATURE_CODE,
      record: updated,
      registration,
      latencyMs,
    };
  }

  public async deleteDealRegistration(
    tenantId: string,
    actorId: string,
    id: string,
  ) {
    await this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(
      F66_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
  }

  public async streamDealRegistration(
    tenantId: string,
    id: string,
    owner: string | null,
  ) {
    await this.resilience.assertRateLimit(tenantId);
    const record = await this.repository.findById(
      F66_FEATURE_CODE,
      tenantId,
      id,
    );
    if (!record || (owner !== null && record.createdBy !== owner)) {
      throw new NotFoundException(
        `${F66_FEATURE_CODE} deal registration ${id} not found`,
      );
    }
    const checkpoints = await this.repository.listCheckpoints(
      F66_FEATURE_CODE,
      tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((cp) => ({
        id: cp.id,
        event: 'partner_deal_reg_checkpoint',
        data: {
          sequenceNo: cp.sequenceNo,
          stage: cp.stage,
          digestSha256: cp.digestSha256,
          createdAt: cp.createdAt,
        },
      })),
    );
  }

  public async getUsageSummary(tenantId: string) {
    await this.resilience.assertRateLimit(tenantId);
    const summary = await this.repository.getUsageSummary(
      F66_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F66_FEATURE_CODE,
      tenantId,
      ...summary,
    };
  }
}
