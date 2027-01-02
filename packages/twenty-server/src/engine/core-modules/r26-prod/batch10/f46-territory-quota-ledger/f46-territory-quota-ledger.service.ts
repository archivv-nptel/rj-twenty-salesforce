import { type LedgerEntry, postCredit } from './quota-posting';

import { createHash } from 'node:crypto';
import {
  HttpException,
  BadRequestException,
  ConflictException,
  Inject,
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
  F46_EVENT_TYPE,
  type CreateTerritoryQuotaInput,
  type RulePrecedenceEdge,
  type TerritoryRule,
  type UpdateTerritoryQuotaInput,
} from 'src/engine/core-modules/r26-prod/batch10/f46-territory-quota-ledger/f46-territory-quota-ledger.schema';
import { TypeOrmR26Batch10StateRepository } from 'src/engine/core-modules/r26-prod/batch10/repositories/r26-batch10-state.repository';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const FEATURE_CODE = 'R26-F46' as const;

export type TerritoryQuotaManifest = {
  fiscalQuarter: string;
  priorityOrder: string[];
  matchedRuleId: string | null;
  matchedOwnerRepId: string | null;
  totalQuotaUsd: number;
  totalAttainedUsd: number;
  attainmentPct: number;
  ledgerDigestSha256: string;
  attestationHmac: string;
};

/**
 * Kahn's algorithm cycle check for territory rule precedence DAG.
 */
export function validateTerritoryPriorityDag(
  rules: readonly TerritoryRule[],
  edges: readonly RulePrecedenceEdge[],
): string[] {
  const adjacency = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const rule of rules) {
    if (adjacency.has(rule.ruleId)) {
      throw new BadRequestException({
        code: 'DUPLICATE_TERRITORY_RULE',
        message: `Duplicate territory rule '${rule.ruleId}'`,
      });
    }
    adjacency.set(rule.ruleId, []);
    inDegree.set(rule.ruleId, 0);
  }

  for (const edge of edges) {
    if (edge.higherPriorityRuleId === edge.lowerPriorityRuleId) {
      throw new BadRequestException({
        code: 'TERRITORY_PRIORITY_SELF_CYCLE',
        message: `Self-cycle on rule '${edge.higherPriorityRuleId}'`,
      });
    }
    if (
      !adjacency.has(edge.higherPriorityRuleId) ||
      !adjacency.has(edge.lowerPriorityRuleId)
    ) {
      throw new BadRequestException({
        code: 'UNKNOWN_TERRITORY_RULE_EDGE',
        message: `Precedence edge references unknown rule`,
      });
    }
    adjacency.get(edge.higherPriorityRuleId)!.push(edge.lowerPriorityRuleId);
    inDegree.set(
      edge.lowerPriorityRuleId,
      (inDegree.get(edge.lowerPriorityRuleId) ?? 0) + 1,
    );
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) {
      queue.push(id);
    }
  }
  queue.sort();

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    order.push(current);
    for (const next of adjacency.get(current) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
        queue.sort();
      }
    }
  }

  if (order.length !== rules.length) {
    throw new BadRequestException({
      code: 'TERRITORY_PRIORITY_CYCLE_DETECTED',
      message: 'Circular priority detected among territory assignment rules',
    });
  }

  return order;
}

export function buildTerritoryQuotaManifest(params: {
  tenantId: string;
  fiscalQuarter: string;
  rules: readonly TerritoryRule[];
  precedenceEdges: readonly RulePrecedenceEdge[];
  sampleLeadGeo: string;
  sampleLeadSegment: string;
  signingSecret: string;
  history?: LedgerEntry[];
}): TerritoryQuotaManifest {
  const priorityOrder = validateTerritoryPriorityDag(
    params.rules,
    params.precedenceEdges,
  );
  const byId = new Map(params.rules.map((r) => [r.ruleId, r]));

  let matchedRule: TerritoryRule | null = null;
  for (const ruleId of priorityOrder) {
    const rule = byId.get(ruleId);
    if (
      rule &&
      rule.geoMatch.toUpperCase() === params.sampleLeadGeo.toUpperCase() &&
      rule.segment === params.sampleLeadSegment
    ) {
      matchedRule = rule;
      break;
    }
  }

  const totalQuotaUsd = Number(
    params.rules.reduce((sum, r) => sum + r.quotaUsd, 0).toFixed(2),
  );
  const totalAttainedUsd = Number(
    (
      (params.rules.reduce(
        (sum, r) => sum + Math.round(r.attainedUsd * 100),
        0,
      ) +
        (params.history ?? []).reduce((sum, entry) => sum + entry.cents, 0)) /
      100
    ).toFixed(2),
  );
  const attainmentPct =
    totalQuotaUsd > 0
      ? Number(((totalAttainedUsd / totalQuotaUsd) * 100).toFixed(2))
      : 0;

  const canonical = JSON.stringify({
    fiscalQuarter: params.fiscalQuarter.toUpperCase(),
    priorityOrder,
    rules: params.rules,
    edges: params.precedenceEdges,
    history: params.history ?? [],
    owner: matchedRule?.ownerRepId ?? null,
    totalQuotaUsd,
    totalAttainedUsd,
  });

  const ledgerDigestSha256 = createHash('sha256')
    .update(canonical, 'utf8')
    .digest('hex');

  const attestationHmac = computeHmacSha256(
    params.signingSecret,
    `territory-quota:${params.tenantId}:${params.fiscalQuarter.toUpperCase()}:${ledgerDigestSha256}`,
  );

  return {
    fiscalQuarter: params.fiscalQuarter.toUpperCase(),
    priorityOrder,
    matchedRuleId: matchedRule?.ruleId ?? null,
    matchedOwnerRepId: matchedRule?.ownerRepId ?? null,
    totalQuotaUsd,
    totalAttainedUsd,
    attainmentPct,
    ledgerDigestSha256,
    attestationHmac,
  };
}

@Injectable()
export class R26F46TerritoryQuotaLedgerService {
  constructor(
    @Inject(R26TenantResilienceGuard)
    private readonly resilience: R26TenantResilienceGuard,
    private readonly repository: TypeOrmR26Batch10StateRepository,
    private readonly envService: R26ProdEnvService,
  ) {}

  public async setTenantDegraded(tenantId: string, degraded: boolean) {
    await this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      featureCode: FEATURE_CODE,
      tenantId,
      degradedMode: await this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async createTerritoryLedger(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateTerritoryQuotaInput,
  ) {
    const startMs = performance.now();
    await this.resilience.assertRateLimit(tenantId);

    if (await this.resilience.isTenantDegraded(tenantId)) {
      return {
        featureCode: FEATURE_CODE,
        record: null,
        replayed: false,
        degradedMode: true,
        fallback: buildSes2FallbackEnvelope(
          'Territory routing unavailable. No assignment was committed.',
          startMs,
        ),
        event: buildCloudEvent({
          eventType: F46_EVENT_TYPE,
          source: '/api/v2/r26/f46/territory-quota-ledger',
          subject: idempotencyKey,
          data: {
            tenantId,
            degraded: true,
            fiscalQuarter: input.fiscalQuarter,
          },
        }),
        measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const secret = this.envService.getValidatedConfig().signingSecret;
    const manifest = buildTerritoryQuotaManifest({
      tenantId,
      fiscalQuarter: input.fiscalQuarter,
      rules: input.rules,
      precedenceEdges: input.precedenceEdges,
      sampleLeadGeo: input.sampleLeadGeo,
      sampleLeadSegment: input.sampleLeadSegment,
      signingSecret: secret,
    });

    const payloadJson = {
      history: [],
      fiscalQuarter: manifest.fiscalQuarter,
      rules: input.rules,
      precedenceEdges: input.precedenceEdges,
      sampleLeadGeo: input.sampleLeadGeo,
      sampleLeadSegment: input.sampleLeadSegment,
      manifest,
    };

    let result: Awaited<ReturnType<typeof this.repository.createIdempotent>>;
    try {
      result = await this.repository.createIdempotent(FEATURE_CODE, {
        requestPayload: { ...input },
        tenantId,
        actorId,
        idempotencyKey,
        status: 'ACTIVE',
        payloadJson,
        stage: 'TERRITORY_LEDGER_COMMITTED',
        unitsConsumed: input.rules.length,
      });
    } catch (error) {
      if (!(error instanceof HttpException)) {
        await this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    await this.resilience.recordSuccess(tenantId);
    const saved = result.record.payloadJson.manifest as TerritoryQuotaManifest;

    return {
      featureCode: FEATURE_CODE,
      record: result.record,
      replayed: result.replayed,
      checkpointId: result.checkpointId,
      degradedMode: false,
      manifest: saved,
      event: buildCloudEvent({
        eventType: F46_EVENT_TYPE,
        source: '/api/v2/r26/f46/territory-quota-ledger',
        subject: result.record.id,
        data: {
          tenantId,
          fiscalQuarter: saved.fiscalQuarter,
          attainmentPct: saved.attainmentPct,
          ledgerDigestSha256: saved.ledgerDigestSha256,
          replayed: result.replayed,
        },
      }),
      measuredLatencyMs: Number((performance.now() - startMs).toFixed(3)),
    };
  }

  public async listLedgers(tenantId: string, limit = 50) {
    await this.resilience.assertRateLimit(tenantId);
    const items = await this.repository.listByTenant(
      FEATURE_CODE,
      tenantId,
      limit,
    );
    return {
      featureCode: FEATURE_CODE,
      items,
      total: items.length,
      degradedMode: await this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async getLedger(tenantId: string, id: string): Promise<R26StateRow> {
    await this.resilience.assertRateLimit(tenantId);
    const found = await this.repository.findById(FEATURE_CODE, tenantId, id);
    if (!found) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${FEATURE_CODE} territory ledger ${id} not found for tenant`,
      });
    }
    return found;
  }

  public async updateLedger(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateTerritoryQuotaInput,
  ) {
    await this.resilience.assertRateLimit(tenantId);
    const existing = await this.getLedger(tenantId, id);
    if (
      existing.version !== input.expectedVersion ||
      existing.status === 'COMPLETED'
    ) {
      throw new ConflictException('Stale or closed reporting period');
    }
    const current = existing.payloadJson;

    const nextRules =
      input.rules ?? (current['rules'] as TerritoryRule[] | undefined) ?? [];
    const nextEdges =
      input.precedenceEdges ??
      (current['precedenceEdges'] as RulePrecedenceEdge[] | undefined) ??
      [];

    const previousRules = current.rules as TerritoryRule[];
    for (const original of previousRules) {
      const replacement = nextRules.find(
        (rule) => rule.ruleId === original.ruleId,
      );
      if ((replacement?.attainedUsd ?? 0) !== original.attainedUsd) {
        throw new BadRequestException('Opening balances are immutable');
      }
    }
    if (
      nextRules.some(
        (rule) =>
          rule.attainedUsd > 0 &&
          !previousRules.some((old) => old.ruleId === rule.ruleId),
      )
    ) {
      throw new BadRequestException('Post new attainment as a credit');
    }
    const history = (current.history as LedgerEntry[]) ?? [];
    let posting = input.posting;
    const close = input.closedDeal;
    let source:
      | {
          allocationId: string;
          allocationVersion: number;
          fxRateDate: string;
          lockedFxRate: number;
        }
      | undefined;
    if (close) {
      if (posting || input.rules || input.precedenceEdges) {
        throw new BadRequestException(
          'Reconcile independently of rule changes and manual credits',
        );
      }
      const allocation = await this.repository.findById(
        'R26-F47',
        tenantId,
        close.allocationId,
      );
      if (!allocation) {
        throw new NotFoundException('Deal allocation not found');
      }
      const {
        dealId,
        normalizedBaseCents,
        baseCurrency,
        fxRateDate,
        lockedFxRate,
      } = allocation.payloadJson;
      if (
        allocation.version !== close.allocationVersion ||
        allocation.status !== 'COMPLETED' ||
        baseCurrency !== 'USD' ||
        typeof dealId !== 'string' ||
        !dealId.trim() ||
        typeof normalizedBaseCents !== 'number' ||
        !Number.isSafeInteger(normalizedBaseCents) ||
        normalizedBaseCents < 1 ||
        normalizedBaseCents > 100000000000 ||
        typeof lockedFxRate !== 'number' ||
        !Number.isFinite(lockedFxRate) ||
        lockedFxRate <= 0 ||
        typeof fxRateDate !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(fxRateDate) ||
        !Number.isFinite(Date.parse(fxRateDate))
      ) {
        throw new ConflictException('Expected a current closed USD allocation');
      }
      const quarter =
        'FY' +
        fxRateDate.slice(2, 4) +
        '-Q' +
        Math.ceil(Number(fxRateDate.slice(5, 7)) / 3);
      if (quarter !== current.fiscalQuarter) {
        throw new ConflictException('Allocation outside reporting period');
      }
      source = {
        allocationId: allocation.id,
        allocationVersion: allocation.version,
        fxRateDate,
        lockedFxRate,
      };
      posting = {
        kind: 'CREDIT',
        sourceId: dealId,
        entryId: close.entryId,
        leadGeo: close.leadGeo,
        leadSegment: close.leadSegment,
        cents: normalizedBaseCents,
      };
    }
    if (
      input.lead &&
      (posting || input.rules || input.precedenceEdges || input.status)
    ) {
      throw new BadRequestException(
        'Route a lead separately from ledger changes',
      );
    }
    const sampleLeadGeo =
      input.lead?.leadGeo ??
      (posting?.kind === 'CREDIT'
        ? posting.leadGeo
        : String(current.sampleLeadGeo));
    const sampleLeadSegment =
      input.lead?.leadSegment ??
      (posting?.kind === 'CREDIT'
        ? posting.leadSegment
        : String(current.sampleLeadSegment));
    const params = {
      tenantId,
      fiscalQuarter: String(current.fiscalQuarter),
      rules: nextRules,
      precedenceEdges: nextEdges,
      sampleLeadGeo,
      sampleLeadSegment,
      signingSecret: this.envService.getValidatedConfig().signingSecret,
      history,
    };
    const routing = buildTerritoryQuotaManifest(params);
    const assignments = (current.assignments ?? []) as {
      leadId: string;
      ruleId: string;
      ownerRepId: string;
      actorId: string;
      version: number;
      leadGeo: string;
      leadSegment: string;
    }[];
    if (input.lead) {
      if (!routing.matchedRuleId || !routing.matchedOwnerRepId) {
        throw new BadRequestException('No territory matches this lead');
      }
      const previousAssignment = [...assignments]
        .reverse()
        .find((row) => row.leadId === input.lead?.leadId);
      if (
        previousAssignment &&
        previousAssignment.ruleId === routing.matchedRuleId &&
        previousAssignment.ownerRepId === routing.matchedOwnerRepId &&
        previousAssignment.leadGeo.toUpperCase() ===
          input.lead.leadGeo.toUpperCase() &&
        previousAssignment.leadSegment === input.lead.leadSegment
      ) {
        throw new ConflictException('Lead already assigned to this territory');
      }
      if (assignments.length >= 1000) {
        throw new ConflictException('Assignment log is full');
      }
      assignments.push({
        ...input.lead,
        ruleId: routing.matchedRuleId,
        ownerRepId: routing.matchedOwnerRepId,
        actorId,
        version: existing.version + 1,
      });
    }
    const nextHistory = posting
      ? postCredit(
          history,
          posting,
          nextRules.find((rule) => rule.ruleId === routing.matchedRuleId),
          actorId,
          existing.version + 1,
        )
      : history;
    if (source) {
      const index = nextHistory.length - 1;
      nextHistory[index] = { ...nextHistory[index], ...source };
    }
    const manifest = posting
      ? buildTerritoryQuotaManifest({ ...params, history: nextHistory })
      : routing;

    const updated = await this.repository.updateOptimistic(FEATURE_CODE, {
      id,
      tenantId,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status ?? existing.status,
      payloadJson: {
        ...current,
        assignments,
        history: nextHistory,
        sampleLeadGeo,
        sampleLeadSegment,
        rules: nextRules,
        precedenceEdges: nextEdges,
        manifest,
      },
      stage: input.lead
        ? 'LEAD_ASSIGNED'
        : posting
          ? 'TERRITORY_' + posting.kind
          : 'TERRITORY_LEDGER_UPDATED',
      unitsConsumed: 1,
    });

    return {
      featureCode: FEATURE_CODE,
      record: updated,
      manifest,
      event: buildCloudEvent({
        eventType: F46_EVENT_TYPE,
        source: '/api/v2/r26/f46/territory-quota-ledger',
        subject: updated.id,
        data: {
          tenantId,
          version: updated.version,
          attainmentPct: manifest.attainmentPct,
          ledgerDigestSha256: manifest.ledgerDigestSha256,
        },
      }),
    };
  }

  public async deleteLedger(tenantId: string, actorId: string, id: string) {
    await this.resilience.assertRateLimit(tenantId);
    return this.repository.deleteCascading(FEATURE_CODE, tenantId, id, actorId);
  }

  public async getUsageSummary(tenantId: string) {
    await this.resilience.assertRateLimit(tenantId);
    const summary = await this.repository.getUsageSummary(
      FEATURE_CODE,
      tenantId,
    );
    return {
      featureCode: FEATURE_CODE,
      tenantId,
      ...summary,
    };
  }

  public async streamCheckpoints(
    tenantId: string,
    id: string,
  ): Promise<string> {
    await this.resilience.assertRateLimit(tenantId);
    const existing = await this.getLedger(tenantId, id);
    const checkpoints = await this.repository.listCheckpoints(
      FEATURE_CODE,
      tenantId,
      existing.id,
    );
    const events: Array<{
      id: string;
      event: string;
      data: Record<string, unknown>;
    }> = checkpoints.map((cp) => ({
      id: String(cp.sequenceNo),
      event: 'r26.f46.checkpoint',
      data: {
        id: cp.id,
        stage: cp.stage,
        sequenceNo: cp.sequenceNo,
        digestSha256: cp.digestSha256,
      },
    }));
    return formatSseStream(events);
  }
}
