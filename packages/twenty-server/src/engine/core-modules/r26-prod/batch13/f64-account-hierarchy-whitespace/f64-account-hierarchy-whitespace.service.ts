import { visibleHierarchy } from './visible-hierarchy';
import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  R26TenantResilienceGuard,
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeHmacSha256,
  formatSseStream,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  CreateF64AccountHierarchySchema,
  DegradedModeF64Schema,
  R26_F64_EVENT_TYPE,
  R26_F64_FEATURE_CODE,
  R26_F64_MAX_HIERARCHY_DEPTH,
  R26_F64_PRIMARY_ROUTE,
  UpdateF64AccountHierarchySchema,
  type AccountNodeInput,
  type CreateF64AccountHierarchyInput,
  type F64HierarchyComputationResult,
  type HierarchyRollupNode,
  type ProductLineCoverageSummary,
  type WhitespaceMatrixRow,
} from 'src/engine/core-modules/r26-prod/batch13/f64-account-hierarchy-whitespace/f64-account-hierarchy-whitespace.schema';
import { TypeOrmR26Batch13StateRepository } from 'src/engine/core-modules/r26-prod/batch13/repositories/r26-batch13-state.repository';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26ProdEnvService } from 'src/engine/core-modules/r26-prod/security/r26-prod-env';
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

@Injectable()
export class R26F64AccountHierarchyWhitespaceService {
  constructor(
    @Inject(R26TenantResilienceGuard)
    private readonly resilience: R26TenantResilienceGuard,
    @Inject(TypeOrmR26Batch13StateRepository)
    private readonly store: TypeOrmR26Batch13StateRepository,
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
  ) {}

  public computeHierarchyAndWhitespace(
    input: CreateF64AccountHierarchyInput,
    signingSecret: string,
  ): F64HierarchyComputationResult {
    const startedAtMs = performance.now();

    const catalogProductLines = Array.from(
      new Set(input.catalogProductLines.map((line) => line.trim())),
    ).sort();
    const catalogSet = new Set(catalogProductLines);

    const nodeMap = new Map<string, AccountNodeInput>();
    for (const node of input.accounts) {
      if (nodeMap.has(node.accountId)) {
        throw new BadRequestException({
          code: 'DUPLICATE_ACCOUNT_ID',
          message: `Duplicate accountId '${node.accountId}' detected in hierarchy payload`,
        });
      }
      nodeMap.set(node.accountId, node);
    }

    const inDegree = new Map<string, number>();
    const childrenMap = new Map<string, string[]>();
    for (const accountId of nodeMap.keys()) {
      inDegree.set(accountId, 0);
      childrenMap.set(accountId, []);
    }

    for (const node of input.accounts) {
      const parentId = node.parentAccountId ?? null;
      if (parentId === null) {
        continue;
      }
      if (parentId === node.accountId) {
        throw new BadRequestException({
          code: 'SELF_PARENT_CYCLE',
          message: `Account '${node.accountId}' cannot reference itself as parentAccountId`,
        });
      }
      if (!nodeMap.has(parentId)) {
        throw new BadRequestException({
          code: 'MISSING_PARENT_ACCOUNT',
          message: `Account '${node.accountId}' references missing parentAccountId '${parentId}'`,
        });
      }
      childrenMap.get(parentId)?.push(node.accountId);
      inDegree.set(node.accountId, (inDegree.get(node.accountId) ?? 0) + 1);
    }

    for (const childIds of childrenMap.values()) {
      childIds.sort();
    }

    // Kahn's topological sort and cycle detection
    const queue: string[] = [];
    for (const [accountId, degree] of inDegree.entries()) {
      if (degree === 0) {
        queue.push(accountId);
      }
    }
    queue.sort();

    const topologicalOrder: string[] = [];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      topologicalOrder.push(current);
      const nextQueue: string[] = [];
      for (const childId of childrenMap.get(current) ?? []) {
        const nextDeg = (inDegree.get(childId) ?? 1) - 1;
        inDegree.set(childId, nextDeg);
        if (nextDeg === 0) {
          nextQueue.push(childId);
        }
      }
      if (nextQueue.length > 0) {
        queue.push(...nextQueue);
        queue.sort();
      }
    }

    if (topologicalOrder.length !== nodeMap.size) {
      const cycleNodes = Array.from(nodeMap.keys())
        .filter((id) => !topologicalOrder.includes(id))
        .sort();
      throw new BadRequestException({
        code: 'HIERARCHY_CYCLE_DETECTED',
        message:
          'Cyclic parent-child relationship detected in account hierarchy',
        cycleNodes,
      });
    }

    // Depth computation (root = level 1, max allowed = 5)
    const levelMap = new Map<string, number>();
    let maxDepthObserved = 0;
    for (const accountId of topologicalOrder) {
      const node = nodeMap.get(accountId) as AccountNodeInput;
      const parentId = node.parentAccountId ?? null;
      const level = parentId === null ? 1 : (levelMap.get(parentId) ?? 1) + 1;
      if (level > R26_F64_MAX_HIERARCHY_DEPTH) {
        throw new BadRequestException({
          code: 'MAX_HIERARCHY_DEPTH_EXCEEDED',
          message: `Account '${accountId}' exceeds maximum supported hierarchy depth of ${R26_F64_MAX_HIERARCHY_DEPTH}`,
          accountId,
          depth: level,
          maxDepth: R26_F64_MAX_HIERARCHY_DEPTH,
        });
      }
      levelMap.set(accountId, level);
      if (level > maxDepthObserved) {
        maxDepthObserved = level;
      }
    }

    // Bottom-up 5-level ARR rollup with privacy masking for restricted subsidiaries
    const rollupMap = new Map<string, HierarchyRollupNode>();
    for (let i = topologicalOrder.length - 1; i >= 0; i -= 1) {
      const accountId = topologicalOrder[i];
      const node = nodeMap.get(accountId) as AccountNodeInput;
      const childIds = childrenMap.get(accountId) ?? [];
      const masked = Boolean(node.arrVisibilityMasked);
      const ownVisibleArr = masked ? 0 : node.annualRecurringRevenueUsd;

      let childRolledUpArr = 0;
      let childMaskedCount = 0;
      for (const childId of childIds) {
        const childRollup = rollupMap.get(childId);
        if (childRollup) {
          childRolledUpArr += childRollup.rolledUpArrUsd;
          childMaskedCount += childRollup.maskedSubsidiaryCount;
        }
      }

      rollupMap.set(accountId, {
        accountId,
        accountName: node.accountName,
        parentAccountId: node.parentAccountId ?? null,
        region: node.region ?? 'GLOBAL',
        level: levelMap.get(accountId) ?? 1,
        arrVisibilityMasked: masked,
        directArrUsd: masked ? null : round2(node.annualRecurringRevenueUsd),
        rolledUpArrUsd: round2(ownVisibleArr + childRolledUpArr),
        maskedSubsidiaryCount: (masked ? 1 : 0) + childMaskedCount,
        childrenAccountIds: childIds,
      });
    }

    const nodes = topologicalOrder.map(
      (accountId) => rollupMap.get(accountId) as HierarchyRollupNode,
    );
    const rootRollups = nodes.filter((node) => node.level === 1);
    const globalVisibleArrUsd = round2(
      rootRollups.reduce((sum, root) => sum + root.rolledUpArrUsd, 0),
    );
    const totalMaskedAccounts = nodes.filter(
      (node) => node.arrVisibilityMasked,
    ).length;

    // Cross-sell whitespace matrix
    const adoptedCounts = new Map<string, number>();
    for (const productLine of catalogProductLines) {
      adoptedCounts.set(productLine, 0);
    }

    const whitespaceMatrix: WhitespaceMatrixRow[] = topologicalOrder.map(
      (accountId) => {
        const node = nodeMap.get(accountId) as AccountNodeInput;
        const adoptedSet = new Set(
          (node.adoptedProductLines ?? [])
            .map((line) => line.trim())
            .filter((line) => catalogSet.has(line)),
        );
        const adoptedProductLines = Array.from(adoptedSet).sort();
        const whitespaceProductLines = catalogProductLines.filter(
          (line) => !adoptedSet.has(line),
        );
        for (const adopted of adoptedProductLines) {
          adoptedCounts.set(adopted, (adoptedCounts.get(adopted) ?? 0) + 1);
        }
        return {
          accountId,
          accountName: node.accountName,
          level: levelMap.get(accountId) ?? 1,
          region: node.region ?? 'GLOBAL',
          adoptedProductLines,
          whitespaceProductLines,
          adoptionCoveragePct: round2(
            (adoptedProductLines.length / catalogProductLines.length) * 100,
          ),
        };
      },
    );

    const catalogCoverageSummary: ProductLineCoverageSummary[] =
      catalogProductLines.map((productLine) => {
        const adoptedAccountCount = adoptedCounts.get(productLine) ?? 0;
        const whitespaceAccountCount = nodeMap.size - adoptedAccountCount;
        return {
          productLine,
          adoptedAccountCount,
          whitespaceAccountCount,
          adoptionRatePct: round2((adoptedAccountCount / nodeMap.size) * 100),
        };
      });

    const digestInput = JSON.stringify({
      hierarchyName: input.hierarchyName,
      currency: input.currency.toUpperCase(),
      catalogProductLines,
      topologicalOrder,
      nodes,
      whitespaceMatrix,
    });
    const hierarchyDigestSha256 = createHash('sha256')
      .update(digestInput, 'utf8')
      .digest('hex');
    const attestationHmac = computeHmacSha256(
      signingSecret,
      hierarchyDigestSha256,
    );

    const measuredLatencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAtMs).toFixed(3)),
    );

    return {
      hierarchyName: input.hierarchyName,
      currency: input.currency.toUpperCase(),
      catalogProductLines,
      accountCount: nodeMap.size,
      maxDepthObserved,
      topologicalOrder,
      globalVisibleArrUsd,
      totalMaskedAccounts,
      rootRollups,
      nodes,
      whitespaceMatrix,
      catalogCoverageSummary,
      hierarchyDigestSha256,
      attestationHmac,
      measuredLatencyMs,
      slaWithin100ms: measuredLatencyMs <= 100,
    };
  }

  public async create(
    req: R26AuthRequestLike,
    body: unknown,
    idempotencyKeyHeader?: string,
  ) {
    const startedAtMs = performance.now();
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'member',
    });

    const idempotencyKey = idempotencyKeyHeader?.trim();
    if (!idempotencyKey || idempotencyKey.length > 256) {
      throw new BadRequestException({
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: 'Header Idempotency-Key (1..256 chars) is required',
      });
    }

    await this.resilience.assertRateLimit(principal.tenantId);
    if (await this.resilience.isTenantDegraded(principal.tenantId)) {
      throw new ServiceUnavailableException(
        buildSes2FallbackEnvelope(
          `${R26_F64_FEATURE_CODE} tenant degraded mode active`,
          startedAtMs,
        ),
      );
    }

    const parsed = CreateF64AccountHierarchySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_REQUEST_PAYLOAD',
        message: 'Invalid account hierarchy whitespace request payload',
        issues: parsed.error.issues,
      });
    }

    const env = this.envService.getValidatedConfig();
    if (
      typeof body === 'object' &&
      body &&
      'bindCompanies' in body &&
      body.bindCompanies === true
    ) {
      await this.authGuard.authenticateRequest(req, { requiredRole: 'admin' });
      const companies = await this.store.companyRecords(
        principal.tenantId,
        parsed.data.accounts.map((a) => a.accountId),
      );
      for (const node of parsed.data.accounts) {
        const company = companies.find((c) => c.accountId === node.accountId);
        if (!company) {
          throw new BadRequestException('Unbound company');
        }
        node.accountName = company.accountName;
        node.arrVisibilityMasked = true;
        node.annualRecurringRevenueUsd = company.annualRecurringRevenueUsd ?? 0;
      }
    }
    const computation = this.computeHierarchyAndWhitespace(
      parsed.data,
      env.signingSecret,
    );
    const payloadJson = {
      ...computation,
      rawInput: visibleHierarchy(parsed.data),
    };

    try {
      const created = await this.store.createIdempotent(R26_F64_FEATURE_CODE, {
        requestPayload: { ...parsed.data },
        tenantId: principal.tenantId,
        idempotencyKey,
        actorId: principal.actorId,
        status: 'ACTIVE',
        payloadJson,
        stage: 'HIERARCHY_COMPUTED',
        unitsConsumed: 1,
      });
      await this.resilience.recordSuccess(principal.tenantId);

      const cloudEvent = buildCloudEvent({
        eventType: R26_F64_EVENT_TYPE,
        source: R26_F64_PRIMARY_ROUTE,
        subject: `${principal.tenantId}:${created.record.id}`,
        data: {
          id: created.record.id,
          tenantId: principal.tenantId,
          replayed: created.replayed,
          hierarchyDigestSha256: computation.hierarchyDigestSha256,
          accountCount: computation.accountCount,
          globalVisibleArrUsd: computation.globalVisibleArrUsd,
        },
      });

      return {
        record: created.record,
        id: created.record.id,
        tenantId: created.record.tenantId,
        status: created.record.status,
        version: created.record.version,
        replayed: created.replayed,
        checkpointId: created.checkpointId,
        auditChecksum: created.record.auditChecksum,
        cloudEvent,
        result: created.record.payloadJson,
      };
    } catch (error) {
      if (!(error instanceof HttpException)) {
        await this.resilience.recordFailure(principal.tenantId);
      }
      throw error;
    }
  }

  public async list(req: R26AuthRequestLike, limitRaw?: string) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    await this.resilience.assertRateLimit(principal.tenantId);
    const parsedLimit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
    const limit = Number.isFinite(parsedLimit)
      ? Math.min(Math.max(parsedLimit, 1), 200)
      : 50;
    const items = await this.store.listByTenant(
      R26_F64_FEATURE_CODE,
      principal.tenantId,
      limit,
    );
    return {
      featureCode: R26_F64_FEATURE_CODE,
      tenantId: principal.tenantId,
      count: items.length,
      items,
    };
  }

  public async getById(req: R26AuthRequestLike, id: string) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    await this.resilience.assertRateLimit(principal.tenantId);
    const record = await this.store.findById(
      R26_F64_FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${R26_F64_FEATURE_CODE} resource '${id}' not found`,
      });
    }
    return record;
  }

  public async stream(req: R26AuthRequestLike, id: string): Promise<string> {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const record = await this.store.findById(
      R26_F64_FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${R26_F64_FEATURE_CODE} resource '${id}' not found`,
      });
    }
    const checkpoints = await this.store.listCheckpoints(
      R26_F64_FEATURE_CODE,
      principal.tenantId,
      id,
    );
    return formatSseStream(
      checkpoints.map((ckpt) => ({
        id: ckpt.id,
        event: ckpt.stage,
        data: {
          sequenceNo: ckpt.sequenceNo,
          digestSha256: ckpt.digestSha256,
          status: record.status,
          version: record.version,
          metadataJson: ckpt.metadataJson,
        },
      })),
    );
  }

  public async update(req: R26AuthRequestLike, id: string, body: unknown) {
    const startedAtMs = performance.now();
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'member',
    });

    await this.resilience.assertRateLimit(principal.tenantId);
    if (await this.resilience.isTenantDegraded(principal.tenantId)) {
      throw new ServiceUnavailableException(
        buildSes2FallbackEnvelope(
          `${R26_F64_FEATURE_CODE} tenant degraded mode active`,
          startedAtMs,
        ),
      );
    }

    const parsed = UpdateF64AccountHierarchySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_UPDATE_PAYLOAD',
        message: 'Invalid account hierarchy update payload',
        issues: parsed.error.issues,
      });
    }

    const existing = await this.store.findById(
      R26_F64_FEATURE_CODE,
      principal.tenantId,
      id,
    );
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${R26_F64_FEATURE_CODE} resource '${id}' not found`,
      });
    }

    const previousRaw = existing.payloadJson.rawInput as
      | CreateF64AccountHierarchyInput
      | undefined;
    let nextPayloadJson = existing.payloadJson;

    const hasDomainChange =
      parsed.data.hierarchyName !== undefined ||
      parsed.data.catalogProductLines !== undefined ||
      parsed.data.accounts !== undefined ||
      parsed.data.currency !== undefined;

    if (hasDomainChange) {
      const mergedInput = CreateF64AccountHierarchySchema.parse({
        hierarchyName:
          parsed.data.hierarchyName ?? previousRaw?.hierarchyName ?? '',
        catalogProductLines:
          parsed.data.catalogProductLines ??
          previousRaw?.catalogProductLines ??
          [],
        accounts: parsed.data.accounts ?? previousRaw?.accounts ?? [],
        currency: parsed.data.currency ?? previousRaw?.currency ?? 'USD',
      });
      const env = this.envService.getValidatedConfig();
      const computation = this.computeHierarchyAndWhitespace(
        mergedInput,
        env.signingSecret,
      );
      nextPayloadJson = {
        ...computation,
        rawInput: visibleHierarchy(mergedInput, previousRaw),
      };
    }

    const updated = await this.store.updateOptimistic(R26_F64_FEATURE_CODE, {
      tenantId: principal.tenantId,
      id,
      expectedVersion: parsed.data.expectedVersion,
      status: parsed.data.status,
      payloadJson: nextPayloadJson,
      stage: 'HIERARCHY_UPDATED',
      actorId: principal.actorId,
      unitsConsumed: 1,
    });

    const cloudEvent = buildCloudEvent({
      eventType: R26_F64_EVENT_TYPE,
      source: R26_F64_PRIMARY_ROUTE,
      subject: `${principal.tenantId}:${updated.id}`,
      data: {
        id: updated.id,
        tenantId: principal.tenantId,
        version: updated.version,
        status: updated.status,
      },
    });

    return {
      record: updated,
      cloudEvent,
    };
  }

  public async delete(req: R26AuthRequestLike, id: string) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    return this.store.deleteCascading(
      R26_F64_FEATURE_CODE,
      principal.tenantId,
      id,
      principal.actorId,
    );
  }

  public async getUsage(req: R26AuthRequestLike) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const summary = await this.store.getUsageSummary(
      R26_F64_FEATURE_CODE,
      principal.tenantId,
    );
    return {
      featureCode: R26_F64_FEATURE_CODE,
      tenantId: principal.tenantId,
      ...summary,
    };
  }

  public async setDegradedMode(req: R26AuthRequestLike, body: unknown) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    const parsed = DegradedModeF64Schema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DEGRADED_MODE_PAYLOAD',
        message: 'Invalid degraded-mode request payload',
        issues: parsed.error.issues,
      });
    }
    await this.resilience.setTenantDegraded(
      principal.tenantId,
      parsed.data.enabled,
    );
    return {
      featureCode: R26_F64_FEATURE_CODE,
      tenantId: principal.tenantId,
      degraded: parsed.data.enabled,
      reason: parsed.data.reason ?? null,
    };
  }
}
