import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
  computeSha256AuditChecksum,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  F68_EVENT_TYPE,
  F68_FEATURE_CODE,
  type CreateFuzzyDedupeMergeInput,
  type DedupeCandidateRecord,
  type UpdateFuzzyDedupeMergeInput,
} from 'src/engine/core-modules/r26-prod/batch14/f68-fuzzy-dedupe-merge/f68-fuzzy-dedupe-merge.schema';
import { TypeOrmR26Batch14StateRepository } from 'src/engine/core-modules/r26-prod/batch14/repositories/r26-batch14-state.repository';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export type TrigramPairScore = {
  recordIdA: string;
  recordIdB: string;
  nameSimilarity: number;
  domainHashExactMatch: boolean;
  combinedScore: number;
  matched: boolean;
  requiresReview: boolean;
};

export type GoldenRecordCluster = {
  clusterId: string;
  primaryRecordId: string;
  mergedRecordIds: string[];
  goldenRecord: DedupeCandidateRecord;
  fieldProvenance: Record<string, string>;
  maxPairScore: number;
};

export type PreMergeSnapshot = {
  clusterId: string;
  records: DedupeCandidateRecord[];
};

export type PersistedPreMergeSnapshot = {
  mergedAtIso: string;
  entityType: CreateFuzzyDedupeMergeInput['entityType'];
  records: DedupeCandidateRecord[];
  clusters: PreMergeSnapshot[];
  relationships: NonNullable<CreateFuzzyDedupeMergeInput['relationships']>;
};

export type FuzzyDedupeMergeResult = {
  entityType: string;
  duplicateThreshold: number;
  totalCandidates: number;
  duplicatePairCount: number;
  reviewPairCount: number;
  clusterCount: number;
  mergedDuplicateCount: number;
  pairScores: TrigramPairScore[];
  clusters: GoldenRecordCluster[];
  preMergeSnapshots: PreMergeSnapshot[];
  unmergeTokenSha256: string;
  reversible: boolean;
  reverted: boolean;
  mergeDigestSha256: string;
  attestationHmac: string;
  slaWithin50ms: boolean;
};

/**
 * Normalize a name for PostgreSQL pg_trgm-compatible trigram extraction.
 */
export function normalizeForTrigram(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generate PostgreSQL pg_trgm-compatible trigrams (two leading spaces, one trailing space per word).
 */
export function buildPgTrigrams(raw: string): Set<string> {
  const normalized = normalizeForTrigram(raw);
  const trigrams = new Set<string>();
  if (!normalized) {
    return trigrams;
  }
  const words = normalized.split(' ');
  for (const word of words) {
    if (!word) {
      continue;
    }
    const padded = Array.from(`  ${word} `);
    for (let i = 0; i <= padded.length - 3; i += 1) {
      trigrams.add(padded.slice(i, i + 3).join(''));
    }
  }
  return trigrams;
}

/**
 * Jaccard similarity between two trigram sets matching pg_trgm similarity().
 */
export function computeTrigramJaccardSimilarity(a: string, b: string): number {
  return scoreTrigrams(buildPgTrigrams(a), buildPgTrigrams(b));
}
function scoreTrigrams(setA: Set<string>, setB: Set<string>): number {
  if (setA.size === 0 || setB.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const gram of setA) {
    if (setB.has(gram)) {
      intersection += 1;
    }
  }
  const union = setA.size + setB.size - intersection;
  return Number((intersection / union).toFixed(4));
}

/**
 * Normalize domain (lowercase, strip protocol/www/path) and compute SHA-256 hex hash.
 */
export function computeNormalizedDomainHash(
  domain?: string,
  email?: string,
): string | null {
  const raw = domain?.trim() || email?.split('@').pop()?.trim();
  if (!raw) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
  } catch {
    throw new BadRequestException('Invalid candidate domain');
  }
  const candidate = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
  if (
    url.password ||
    url.username ||
    url.port ||
    !candidate.includes('.') ||
    candidate.length > 253 ||
    candidate
      .split('.')
      .some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    /^\d+$/.test(candidate.split('.').pop() ?? '')
  ) {
    throw new BadRequestException('Invalid candidate domain');
  }
  return createHash('sha256').update(candidate, 'utf8').digest('hex');
}

function scoreCompleteness(record: DedupeCandidateRecord): number {
  const fields = [
    record.name,
    record.domain,
    record.email,
    record.phone,
    record.title,
    record.industry,
    record.address,
    record.ownerId,
  ];
  const baseCount = fields.filter(
    (v) => typeof v === 'string' && v.trim().length > 0,
  ).length;
  const customCount = record.customFields
    ? Object.values(record.customFields).filter(
        (v) => v !== null && v !== undefined && `${v}`.trim().length > 0,
      ).length
    : 0;
  return baseCount + customCount;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function buildPersistedPreMergeSnapshot(
  input: CreateFuzzyDedupeMergeInput,
  dedupe: FuzzyDedupeMergeResult,
): PersistedPreMergeSnapshot {
  return {
    mergedAtIso: new Date().toISOString(),
    relationships: (input.relationships ?? []).map((link) => ({ ...link })),
    entityType: input.entityType,
    records: input.candidates.map((candidate) => ({ ...candidate })),
    clusters: dedupe.preMergeSnapshots.map((snapshot) => ({
      clusterId: snapshot.clusterId,
      records: snapshot.records.map((record) => ({ ...record })),
    })),
  };
}

function buildGoldenRecord(
  records: DedupeCandidateRecord[],
  strategy: 'COMPLETENESS_THEN_RECENCY' | 'RECENCY_THEN_COMPLETENESS',
): {
  primaryRecordId: string;
  goldenRecord: DedupeCandidateRecord;
  fieldProvenance: Record<string, string>;
} {
  const ranked = [...records].sort((a, b) => {
    const compDiff = scoreCompleteness(b) - scoreCompleteness(a);
    const timeDiff =
      new Date(b.updatedAtIso).getTime() - new Date(a.updatedAtIso).getTime();
    if (strategy === 'RECENCY_THEN_COMPLETENESS') {
      if (timeDiff !== 0) {
        return timeDiff;
      }
      if (compDiff !== 0) {
        return compDiff;
      }
    } else {
      if (compDiff !== 0) {
        return compDiff;
      }
      if (timeDiff !== 0) {
        return timeDiff;
      }
    }
    return a.recordId.localeCompare(b.recordId);
  });

  const primary = ranked[0];
  const fieldProvenance: Record<string, string> = {};
  const merged: DedupeCandidateRecord = {
    recordId: primary.recordId,
    name: primary.name,
    updatedAtIso: primary.updatedAtIso,
  };

  fieldProvenance.recordId = primary.recordId;
  fieldProvenance.name = primary.recordId;
  fieldProvenance.updatedAtIso = primary.recordId;

  const optionalKeys = [
    'domain',
    'email',
    'phone',
    'title',
    'industry',
    'address',
    'ownerId',
  ] as const;

  for (const key of optionalKeys) {
    for (const candidate of ranked) {
      const value = candidate[key];
      if (isNonEmptyString(value)) {
        merged[key] = value;
        fieldProvenance[key] = candidate.recordId;
        break;
      }
    }
  }

  const mergedCustomFields: NonNullable<DedupeCandidateRecord['customFields']> =
    Object.create(null);
  for (const candidate of ranked) {
    if (!candidate.customFields) {
      continue;
    }
    for (const [k, v] of Object.entries(candidate.customFields)) {
      if (
        !(k in mergedCustomFields) &&
        v !== null &&
        v !== undefined &&
        `${v}`.trim().length > 0
      ) {
        mergedCustomFields[k] = v;
        fieldProvenance[`customFields.${k}`] = candidate.recordId;
      }
    }
  }
  if (Object.keys(mergedCustomFields).length > 0) {
    merged.customFields = mergedCustomFields;
  }

  // Keep the latest updatedAtIso across all merged records
  const latest = [...records].sort(
    (a, b) =>
      new Date(b.updatedAtIso).getTime() - new Date(a.updatedAtIso).getTime(),
  )[0];
  if (latest) {
    merged.updatedAtIso = latest.updatedAtIso;
    fieldProvenance.updatedAtIso = latest.recordId;
  }

  return {
    primaryRecordId: primary.recordId,
    goldenRecord: merged,
    fieldProvenance,
  };
}

class DisjointSet {
  private readonly parent = new Map<string, string>();

  constructor(ids: readonly string[]) {
    for (const id of ids) {
      this.parent.set(id, id);
    }
  }

  public find(id: string): string {
    const p = this.parent.get(id);
    if (!p || p === id) {
      return id;
    }
    const root = this.find(p);
    this.parent.set(id, root);
    return root;
  }

  public union(a: string, b: string): void {
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA === rootB) {
      return;
    }
    if (rootA < rootB) {
      this.parent.set(rootB, rootA);
    } else {
      this.parent.set(rootA, rootB);
    }
  }
}

export function computeFuzzyDedupeMerge(
  tenantId: string,
  input: CreateFuzzyDedupeMergeInput,
  signingSecret: string,
  startedAtMs: number,
): FuzzyDedupeMergeResult {
  const seenIds = new Set<string>();
  const domainHashes = new Map<string, string | null>();
  for (const candidate of input.candidates) {
    if (seenIds.has(candidate.recordId)) {
      throw new BadRequestException(
        `Duplicate recordId '${candidate.recordId}' in dedupe batch`,
      );
    }
    seenIds.add(candidate.recordId);
    domainHashes.set(
      candidate.recordId,
      computeNormalizedDomainHash(candidate.domain, candidate.email),
    );
  }

  const linkIds = new Set<string>();
  for (const link of input.relationships ?? []) {
    if (linkIds.has(link.relationshipId) || !seenIds.has(link.recordId)) {
      throw new BadRequestException(
        'Relationships require a unique link and an existing candidate',
      );
    }
    linkIds.add(link.relationshipId);
  }
  const grams = input.candidates.map((candidate) =>
    buildPgTrigrams(candidate.name),
  );
  const pairScores: TrigramPairScore[] = [];
  const ids = input.candidates.map((c) => c.recordId);
  const possible = new DisjointSet(ids);
  const maxPairByNode = new Map<string, number>();

  for (let i = 0; i < input.candidates.length; i += 1) {
    for (let j = i + 1; j < input.candidates.length; j += 1) {
      const a = input.candidates[i];
      const b = input.candidates[j];
      const nameSimilarity = scoreTrigrams(grams[i], grams[j]);
      const hashA = domainHashes.get(a.recordId);
      const hashB = domainHashes.get(b.recordId);
      const domainHashExactMatch = Boolean(hashA && hashB && hashA === hashB);
      const sameEmail = Boolean(
        a.email && b.email && a.email.toLowerCase() === b.email.toLowerCase(),
      );
      const allowBoost =
        input.entityType === 'COMPANY' ? domainHashExactMatch : sameEmail;
      const combinedScore = Number(
        Math.min(
          1,
          nameSimilarity + (allowBoost ? input.domainMatchBoost : 0),
        ).toFixed(4),
      );
      const matched = combinedScore >= input.duplicateThreshold;

      pairScores.push({
        recordIdA: a.recordId,
        recordIdB: b.recordId,
        nameSimilarity,
        domainHashExactMatch,
        combinedScore,
        matched,
        requiresReview: false,
      });

      if (matched) {
        possible.union(a.recordId, b.recordId);
      }
    }
  }

  // A row missing an identifier must never bridge two conflicting identities.
  // Inspect the full connected component before accepting any individual edge.
  const identity = new Map<string, string>();
  const byGroup = new Map<string, Set<string>>();
  for (const candidate of input.candidates) {
    const key =
      input.entityType === 'CONTACT'
        ? candidate.email?.toLowerCase()
        : domainHashes.get(candidate.recordId);
    if (!key) {
      continue;
    }
    identity.set(candidate.recordId, key);
    const root = possible.find(candidate.recordId);
    const keys = byGroup.get(root) ?? new Set<string>();
    keys.add(key);
    byGroup.set(root, keys);
  }

  const dsu = new DisjointSet(ids);
  let reviewPairCount = 0;
  for (const pair of pairScores) {
    if (!pair.matched) {
      continue;
    }
    const { recordIdA: a, recordIdB: b, combinedScore } = pair;
    const keys = byGroup.get(possible.find(a));
    if (
      keys &&
      keys.size > 1 &&
      (!identity.has(a) || identity.get(a) !== identity.get(b))
    ) {
      pair.matched = false;
      pair.requiresReview = true;
      reviewPairCount++;
      continue;
    }
    dsu.union(a, b);
    maxPairByNode.set(a, Math.max(maxPairByNode.get(a) ?? 0, combinedScore));
    maxPairByNode.set(b, Math.max(maxPairByNode.get(b) ?? 0, combinedScore));
  }

  const grouped = new Map<string, DedupeCandidateRecord[]>();
  for (const candidate of input.candidates) {
    const root = dsu.find(candidate.recordId);
    const list = grouped.get(root) ?? [];
    list.push(candidate);
    grouped.set(root, list);
  }

  const sortedRoots = Array.from(grouped.keys()).sort();
  const clusters: GoldenRecordCluster[] = [];
  const preMergeSnapshots: PreMergeSnapshot[] = [];

  for (let idx = 0; idx < sortedRoots.length; idx += 1) {
    const root = sortedRoots[idx];
    const records = grouped.get(root) ?? [];
    const clusterId = `cluster-${idx + 1}-${root}`;
    const { primaryRecordId, goldenRecord, fieldProvenance } =
      buildGoldenRecord(records, input.survivorshipStrategy);
    const maxPairScore = records.reduce(
      (max, r) => Math.max(max, maxPairByNode.get(r.recordId) ?? 0),
      0,
    );

    clusters.push({
      clusterId,
      primaryRecordId,
      mergedRecordIds: records.map((r) => r.recordId).sort(),
      goldenRecord,
      fieldProvenance,
      maxPairScore,
    });
    preMergeSnapshots.push({
      clusterId,
      records: records.map((r) => ({ ...r })),
    });
  }

  const duplicatePairCount = pairScores.filter((p) => p.matched).length;
  const mergedDuplicateCount = input.candidates.length - clusters.length;

  const mergeDigestSha256 = computeSha256AuditChecksum({
    tenantId,
    entityType: input.entityType,
    threshold: input.duplicateThreshold,
    boost: input.domainMatchBoost,
    strategy: input.survivorshipStrategy,
    records: input.candidates,
    relationships: input.relationships ?? [],
    clusters,
  });
  const unmergeTokenSha256 = computeHmacSha256(
    signingSecret,
    `${F68_FEATURE_CODE}:UNMERGE:${tenantId}:${mergeDigestSha256}`,
  );
  const attestationHmac = computeHmacSha256(
    signingSecret,
    `${F68_FEATURE_CODE}:${tenantId}:${mergeDigestSha256}`,
  );

  const elapsedMs = performance.now() - startedAtMs;

  return {
    entityType: input.entityType,
    duplicateThreshold: input.duplicateThreshold,
    totalCandidates: input.candidates.length,
    duplicatePairCount,
    reviewPairCount,
    clusterCount: clusters.length,
    mergedDuplicateCount,
    pairScores,
    clusters,
    preMergeSnapshots,
    unmergeTokenSha256,
    reversible: mergedDuplicateCount > 0,
    reverted: false,
    mergeDigestSha256,
    attestationHmac,
    slaWithin50ms: elapsedMs <= 50,
  };
}

export function applyGoldenRecords(
  input: CreateFuzzyDedupeMergeInput,
  dedupe: FuzzyDedupeMergeResult,
) {
  const primary = new Map(
    dedupe.clusters.flatMap((cluster) =>
      cluster.mergedRecordIds.map(
        (id) => [id, cluster.primaryRecordId] as const,
      ),
    ),
  );
  return {
    activeRecords: dedupe.clusters.map((cluster) => cluster.goldenRecord),
    activeRelationships: (input.relationships ?? []).map((link) => {
      const recordId = primary.get(link.recordId);
      if (!recordId) {
        throw new BadRequestException('Missing relationship target');
      }
      return { ...link, recordId };
    }),
  };
}

@Injectable()
export class R26F68FuzzyDedupeMergeService {
  constructor(
    @Inject(R26TenantResilienceGuard)
    private readonly resilience: R26TenantResilienceGuard,
    @Inject(TypeOrmR26Batch14StateRepository)
    private readonly store: TypeOrmR26Batch14StateRepository,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
    @Optional()
    private readonly cloudEventBus?: R26CloudEventBusService,
  ) {}

  public async setDegradedMode(tenantId: string, degraded: boolean) {
    await this.resilience.setTenantDegraded(tenantId, degraded);
    return {
      feature: F68_FEATURE_CODE,
      tenantId,
      degraded: await this.resilience.isTenantDegraded(tenantId),
    };
  }

  public async recordFailure(tenantId: string): Promise<void> {
    await this.resilience.recordFailure(tenantId);
  }

  public async createMerge(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateFuzzyDedupeMergeInput,
  ): Promise<{
    feature: typeof F68_FEATURE_CODE;
    replayed: boolean;
    record: R26StateRow;
    dedupe: FuzzyDedupeMergeResult;
    preMergeSnapshot: PersistedPreMergeSnapshot;
    cloudEvent: ReturnType<typeof buildCloudEvent>;
    measuredLatencyMs: number;
    slaWithin50ms: boolean;
    fallback?: R26Ses2FallbackEnvelope;
  }> {
    const startMs = performance.now();
    const isDegraded = await this.resilience.assertRateLimit(tenantId);

    const signingSecret = this.envService.getValidatedConfig().signingSecret;

    const computed = computeFuzzyDedupeMerge(
      tenantId,
      input,
      signingSecret,
      performance.now(),
    );
    const snapshot = buildPersistedPreMergeSnapshot(input, computed);

    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'COMPLETED';
    const payloadJson: Record<string, unknown> = {
      ...input,
      dedupe: computed,
      preMergeSnapshot: snapshot,
      ...applyGoldenRecords(input, computed),
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(F68_FEATURE_CODE, {
        requestPayload: { ...input },
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_DEDUPE_LOCAL'
          : `MERGED_${computed.mergedDuplicateCount}_DUPLICATES`,
        unitsConsumed: input.candidates.length,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        await this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const { record, replayed } = idempotentResult;
    const dedupe = record.payloadJson.dedupe as FuzzyDedupeMergeResult;
    const preMergeSnapshot = record.payloadJson
      .preMergeSnapshot as PersistedPreMergeSnapshot;
    const measuredLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const slaWithin50ms = measuredLatencyMs <= 50;

    const cloudEvent = buildCloudEvent({
      eventType: F68_EVENT_TYPE,
      source: '/api/v2/r26/f68/fuzzy-dedupe-merge',
      subject: record.id,
      data: {
        tenantId,
        entityType: dedupe.entityType,
        totalCandidates: dedupe.totalCandidates,
        clusterCount: dedupe.clusterCount,
        mergedDuplicateCount: dedupe.mergedDuplicateCount,
        unmergeTokenSha256: dedupe.unmergeTokenSha256,
        mergeDigestSha256: dedupe.mergeDigestSha256,
        replayed,
      },
    });
    if (!replayed) {
      this.cloudEventBus?.publish(F68_FEATURE_CODE, cloudEvent);
    }

    if (record.status === 'DEGRADED') {
      return {
        feature: F68_FEATURE_CODE,
        replayed,
        record,
        dedupe,
        preMergeSnapshot,
        cloudEvent,
        measuredLatencyMs,
        slaWithin50ms,
        fallback: buildSes2FallbackEnvelope(
          'Tenant is degraded. Scoring used only the submitted candidates.',
          startMs,
        ),
      };
    }

    return {
      feature: F68_FEATURE_CODE,
      replayed,
      record,
      dedupe,
      preMergeSnapshot,
      cloudEvent,
      measuredLatencyMs,
      slaWithin50ms,
    };
  }

  public async searchCandidates(tenantId: string, name: string) {
    await this.resilience.assertRateLimit(tenantId);
    return { items: await this.store.searchCandidates(tenantId, name) };
  }

  public async listMerges(tenantId: string) {
    await this.resilience.assertRateLimit(tenantId);
    const items = await this.store.listByTenant(F68_FEATURE_CODE, tenantId);
    return {
      feature: F68_FEATURE_CODE,
      tenantId,
      count: items.length,
      items,
    };
  }

  public async getMerge(tenantId: string, id: string) {
    await this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F68_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Fuzzy dedupe merge '${id}' not found`);
    }
    return { feature: F68_FEATURE_CODE, record };
  }

  public async streamMerge(tenantId: string, id: string): Promise<string> {
    await this.resilience.assertRateLimit(tenantId);
    const record = await this.store.findById(F68_FEATURE_CODE, tenantId, id);
    if (!record) {
      throw new NotFoundException(`Fuzzy dedupe merge '${id}' not found`);
    }
    const checkpoints = await this.store.listCheckpoints(
      F68_FEATURE_CODE,
      tenantId,
      id,
    );
    const events = checkpoints.map((cp) => ({
      id: cp.id,
      event: cp.stage,
      data: {
        feature: F68_FEATURE_CODE,
        stateId: id,
        digestSha256: cp.digestSha256,
        createdAt: cp.createdAt.toISOString(),
      },
    }));
    return formatSseStream(events);
  }

  public async unmergeGoldenRecord(
    tenantId: string,
    actorId: string,
    id: string,
    expectedVersion: number,
    source: 'UNMERGE_COMPLETED' | 'REVERTED' = 'UNMERGE_COMPLETED',
    token?: string,
    nativeAdmin = false,
  ) {
    const startMs = performance.now();
    await this.resilience.assertRateLimit(tenantId);

    const existing = await this.store.findById(F68_FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException(`Fuzzy dedupe merge '${id}' not found`);
    }
    if (existing.version !== expectedVersion) {
      throw new ConflictException({
        code: 'VERSION_CONFLICT',
        message: `Expected version ${expectedVersion}, actual version ${existing.version}`,
        currentVersion: existing.version,
      });
    }

    const prevPayload = existing.payloadJson as Record<string, unknown>;
    if (prevPayload.nativeChanges && !nativeAdmin) {
      throw new ForbiddenException(
        'Native CRM undo requires workspace administrator',
      );
    }
    const prevDedupe = prevPayload.dedupe as FuzzyDedupeMergeResult | undefined;
    const savedSnapshot = prevPayload.preMergeSnapshot as
      | PersistedPreMergeSnapshot
      | undefined;
    if (
      !prevDedupe?.reversible ||
      prevDedupe.reverted ||
      !savedSnapshot?.records.length ||
      !savedSnapshot.relationships
    ) {
      throw new ConflictException('No reversible merge for this version');
    }
    if (token !== undefined && token !== prevDedupe.unmergeTokenSha256) {
      throw new BadRequestException('Invalid unmerge token');
    }
    const effectiveRestored = savedSnapshot.records;
    const nowIso = new Date().toISOString();
    const revertedDedupe: FuzzyDedupeMergeResult = {
      ...prevDedupe,
      reverted: true,
      reversible: false,
      mergedDuplicateCount: 0,
      clusterCount: effectiveRestored.length,
      clusters: [],
      slaWithin50ms: performance.now() - startMs <= 50,
    };

    const updated = await this.store.updateOptimistic(F68_FEATURE_CODE, {
      tenantId,
      id,
      expectedVersion,
      status: 'ACTIVE',
      payloadJson: {
        ...prevPayload,
        candidates: effectiveRestored,
        relationships: savedSnapshot.relationships,
        activeRecords: effectiveRestored,
        activeRelationships: savedSnapshot.relationships,
        previousClusters: prevDedupe.clusters,
        restoredRecords: effectiveRestored,
        restoredPreMergeRecords: effectiveRestored,
        unmerged: true,
        unmergedBy: actorId,
        unmergedAtIso: nowIso,
        dedupe: revertedDedupe,
        degradedFallbackUsed: await this.resilience.isTenantDegraded(tenantId),
      },
      stage: source,
      actorId,
      unitsConsumed: 1,
    });

    const cloudEvent = buildCloudEvent({
      eventType: F68_EVENT_TYPE,
      source: '/api/v2/r26/f68/fuzzy-dedupe-merge',
      subject: updated.id,
      data: {
        tenantId,
        id: updated.id,
        action: source,
        reverted: true,
        unmerged: true,
        unmergedBy: actorId,
        unmergedAtIso: nowIso,
        restoredRecordCount: effectiveRestored.length,
        version: updated.version,
      },
    });
    this.cloudEventBus?.publish(F68_FEATURE_CODE, cloudEvent);

    const measuredLatencyMs = Number((performance.now() - startMs).toFixed(3));
    return {
      feature: F68_FEATURE_CODE,
      record: updated,
      dedupe: revertedDedupe,
      reverted: true,
      restoredRecords: effectiveRestored,
      unmerged: true,
      unmergedBy: actorId,
      unmergedAtIso: nowIso,
      cloudEvent,
      measuredLatencyMs,
      slaWithin50ms: measuredLatencyMs <= 50,
    };
  }

  public async updateMerge(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateFuzzyDedupeMergeInput,
    nativeAdmin = false,
  ) {
    if (input.revertMerge) {
      if (
        input.entityType ||
        input.candidates ||
        input.relationships ||
        input.status ||
        input.survivorshipStrategy ||
        input.domainMatchBoost !== undefined ||
        input.duplicateThreshold !== undefined
      ) {
        throw new BadRequestException('Undo cannot be combined with edits');
      }
      return this.unmergeGoldenRecord(
        tenantId,
        actorId,
        id,
        input.expectedVersion,
        'REVERTED',
        input.unmergeTokenSha256,
        nativeAdmin,
      );
    }
    const startMs = performance.now();
    await this.resilience.assertRateLimit(tenantId);
    const existing = await this.store.findById(F68_FEATURE_CODE, tenantId, id);
    if (!existing) {
      throw new NotFoundException(`Fuzzy dedupe merge '${id}' not found`);
    }

    const prevPayload = existing.payloadJson as Record<string, unknown>;
    const prevInput = prevPayload as unknown as CreateFuzzyDedupeMergeInput;
    if (input.entityType && input.entityType !== prevInput.entityType) {
      throw new BadRequestException(
        'Entity type cannot change on an existing merge',
      );
    }
    const mergedInput: CreateFuzzyDedupeMergeInput = {
      entityType: prevInput.entityType,
      duplicateThreshold:
        input.duplicateThreshold ?? prevInput.duplicateThreshold,
      domainMatchBoost: input.domainMatchBoost ?? prevInput.domainMatchBoost,
      relationships: input.relationships ?? prevInput.relationships ?? [],
      candidates: input.candidates ?? prevInput.candidates,
      survivorshipStrategy:
        input.survivorshipStrategy ?? prevInput.survivorshipStrategy,
    };

    const signingSecret = this.envService.getValidatedConfig().signingSecret;
    const dedupe = computeFuzzyDedupeMerge(
      tenantId,
      mergedInput,
      signingSecret,
      performance.now(),
    );
    const preMergeSnapshot = buildPersistedPreMergeSnapshot(
      mergedInput,
      dedupe,
    );

    let updated: R26StateRow;
    try {
      updated = await this.store.updateOptimistic(F68_FEATURE_CODE, {
        tenantId,
        id,
        expectedVersion: input.expectedVersion,
        status: input.status ?? 'COMPLETED',
        payloadJson: {
          ...mergedInput,
          ...applyGoldenRecords(mergedInput, dedupe),
          dedupe,
          preMergeSnapshot,
          degradedFallbackUsed:
            await this.resilience.isTenantDegraded(tenantId),
        },
        stage: `REMERGED_${dedupe.mergedDuplicateCount}_DUPLICATES`,
        actorId,
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        await this.resilience.recordFailure(tenantId);
      }
      throw error;
    }

    const cloudEvent = buildCloudEvent({
      eventType: F68_EVENT_TYPE,
      source: '/api/v2/r26/f68/fuzzy-dedupe-merge',
      subject: updated.id,
      data: {
        tenantId,
        id: updated.id,
        action: 'REMERGED',
        entityType: dedupe.entityType,
        clusterCount: dedupe.clusterCount,
        mergedDuplicateCount: dedupe.mergedDuplicateCount,
        version: updated.version,
      },
    });
    this.cloudEventBus?.publish(F68_FEATURE_CODE, cloudEvent);

    const measuredLatencyMs = Number((performance.now() - startMs).toFixed(3));
    const slaWithin50ms = measuredLatencyMs <= 50;

    return {
      feature: F68_FEATURE_CODE,
      record: updated,
      dedupe,
      preMergeSnapshot,
      cloudEvent,
      measuredLatencyMs,
      slaWithin50ms,
    };
  }

  public async deleteMerge(tenantId: string, actorId: string, id: string) {
    await this.resilience.assertRateLimit(tenantId);
    const result = await this.store.deleteCascading(
      F68_FEATURE_CODE,
      tenantId,
      id,
      actorId,
    );
    return {
      feature: F68_FEATURE_CODE,
      ...result,
    };
  }

  public async getUsageSummary(tenantId: string) {
    await this.resilience.assertRateLimit(tenantId);
    const summary = await this.store.getUsageSummary(
      F68_FEATURE_CODE,
      tenantId,
    );
    return {
      feature: F68_FEATURE_CODE,
      tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
  }
}
