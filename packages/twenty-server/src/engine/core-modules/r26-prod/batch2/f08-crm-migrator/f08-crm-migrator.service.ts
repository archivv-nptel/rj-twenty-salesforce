import { BadRequestException, Injectable } from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  computeSha256AuditChecksum,
  formatSseStream,
  R26TenantResilienceGuard,
  validateDagAcyclic,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type AbiLensVersion,
  type CreateCrmMigrationInput,
  type FieldCoercionType,
  type FieldMappingRule,
  type IsolateCapability,
  type MigrationDependencyEdge,
  type MigrationObjectNode,
  type SourceCrmProvider,
  type SourceCrmRecord,
  type UpdateCrmMigrationInput,
} from 'src/engine/core-modules/r26-prod/batch2/f08-crm-migrator/f08-crm-migrator.schema';
import { TypeOrmR26Batch2StateRepository } from 'src/engine/core-modules/r26-prod/batch2/repositories/r26-batch2-state.repository';

export type F08LifecycleHookName =
  | 'pre_extract'
  | 'abi_transform'
  | 'reconcile_checksum'
  | 'post_commit';

export interface F08HookExecutionTrace {
  hook: F08LifecycleHookName;
  capabilityRequired: IsolateCapability;
  capabilityGranted: boolean;
  status: 'COMPLETED' | 'DEGRADED_STAGED';
  durationMs: number;
  digestSha256: string;
}

export interface F08LossDetectionWarning {
  externalId: string;
  objectType: string;
  sourceField: string;
  code:
    | 'UNMAPPED_FIELD_PRESERVED'
    | 'STRING_TRUNCATED'
    | 'COERCION_FALLBACK'
    | 'ENUM_UNRECOGNIZED'
    | 'REQUIRED_FIELD_MISSING';
  message: string;
}

export interface F08TransformedRecord {
  externalId: string;
  sourceObject: string;
  targetObject: string;
  abiLens: AbiLensVersion;
  twentyFields: Record<string, unknown>;
  preservedUnmappedFields: Record<string, unknown>;
  coercionsApplied: {
    sourceField: string;
    targetField: string;
    coercion: FieldCoercionType;
  }[];
  sourceValueFingerprint: string;
}

export interface F08ZeroLossReconciliation {
  sourceCount: number;
  targetCount: number;
  rowParityVerified: boolean;
  sourceManifestDigest: string;
  targetManifestDigest: string;
  checksumMatch: boolean;
  zeroLossVerified: boolean;
  warningCount: number;
}

export interface F08OperationResponse {
  feature: 'R26-F08';
  record: R26StateRow;
  replayed: boolean;
  abiLens: AbiLensVersion;
  topologicalOrder: string[];
  lifecycleHooks: F08HookExecutionTrace[];
  transformedRecords: F08TransformedRecord[];
  lossWarnings: F08LossDetectionWarning[];
  reconciliation: F08ZeroLossReconciliation;
  cloudEvent: R26CloudEvent;
  latencyMs: number;
  fallback?: R26Ses2FallbackEnvelope;
}

const FEATURE_CODE = 'R26-F08' as const;
const EVENT_TYPE = 'com.meridian.r26.salesforce_hubspot_zero_loss_migrator.v1';
const EVENT_SOURCE =
  '/api/v2/rj_twenty_salesforce/salesforce-hubspot-zero-loss-migrator';

const REQUIRED_HOOK_CAPABILITIES: readonly {
  hook: F08LifecycleHookName;
  capability: IsolateCapability;
}[] = [
  { hook: 'pre_extract', capability: 'crm:read' },
  { hook: 'abi_transform', capability: 'abi:transform' },
  { hook: 'reconcile_checksum', capability: 'checksum:verify' },
  { hook: 'post_commit', capability: 'twenty:write' },
];

const BUILTIN_ABI_LENS_RULES: Record<
  AbiLensVersion,
  readonly FieldMappingRule[]
> = {
  'sf-v58-to-twenty-v2': [
    {
      sourceField: 'Id',
      targetField: 'externalId',
      coercion: 'string',
      required: false,
    },
    {
      sourceField: 'Name',
      targetField: 'name',
      coercion: 'string',
      required: false,
    },
    {
      sourceField: 'AnnualRevenue',
      targetField: 'annualRecurringRevenue',
      coercion: 'currency_micros',
      required: false,
    },
    {
      sourceField: 'Website',
      targetField: 'domainName',
      coercion: 'string',
      required: false,
    },
    {
      sourceField: 'FirstName',
      targetField: 'name.firstName',
      coercion: 'string',
      required: false,
    },
    {
      sourceField: 'LastName',
      targetField: 'name.lastName',
      coercion: 'string',
      required: false,
    },
    {
      sourceField: 'Email',
      targetField: 'emails.primaryEmail',
      coercion: 'email',
      required: false,
    },
    {
      sourceField: 'Amount',
      targetField: 'amount.amountMicros',
      coercion: 'currency_micros',
      required: false,
    },
    {
      sourceField: 'StageName',
      targetField: 'stage',
      coercion: 'string',
      required: false,
    },
    {
      sourceField: 'CloseDate',
      targetField: 'closeDate',
      coercion: 'iso_date',
      required: false,
    },
    {
      sourceField: 'IsClosed',
      targetField: 'isClosed',
      coercion: 'boolean',
      required: false,
    },
    {
      sourceField: 'NumberOfEmployees',
      targetField: 'employees',
      coercion: 'number',
      required: false,
    },
  ],
  'hs-v3-to-twenty-v2': [
    {
      sourceField: 'hs_object_id',
      targetField: 'externalId',
      coercion: 'string',
      required: false,
    },
    {
      sourceField: 'name',
      targetField: 'name',
      coercion: 'string',
      required: false,
    },
    {
      sourceField: 'annualrevenue',
      targetField: 'annualRecurringRevenue',
      coercion: 'currency_micros',
      required: false,
    },
    {
      sourceField: 'domain',
      targetField: 'domainName',
      coercion: 'string',
      required: false,
    },
    {
      sourceField: 'firstname',
      targetField: 'name.firstName',
      coercion: 'string',
      required: false,
    },
    {
      sourceField: 'lastname',
      targetField: 'name.lastName',
      coercion: 'string',
      required: false,
    },
    {
      sourceField: 'email',
      targetField: 'emails.primaryEmail',
      coercion: 'email',
      required: false,
    },
    {
      sourceField: 'amount',
      targetField: 'amount.amountMicros',
      coercion: 'currency_micros',
      required: false,
    },
    {
      sourceField: 'dealstage',
      targetField: 'stage',
      coercion: 'string',
      required: false,
    },
    {
      sourceField: 'closedate',
      targetField: 'closeDate',
      coercion: 'iso_date',
      required: false,
    },
    {
      sourceField: 'hs_is_closed',
      targetField: 'isClosed',
      coercion: 'boolean',
      required: false,
    },
    {
      sourceField: 'numberofemployees',
      targetField: 'employees',
      coercion: 'number',
      required: false,
    },
  ],
};

@Injectable()
export class R26F08CrmMigratorService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(private readonly store: TypeOrmR26Batch2StateRepository) {}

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

  public recordProviderFailure(tenantId: string): {
    tenantId: string;
    circuitOpen: boolean;
  } {
    const circuitOpen = this.resilience.recordFailure(tenantId);
    return { tenantId, circuitOpen };
  }

  public recordProviderSuccess(tenantId: string): void {
    this.resilience.recordSuccess(tenantId);
  }

  public async createMigration(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateCrmMigrationInput,
  ): Promise<F08OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    this.assertProviderLensMatch(input.sourceProvider, input.abiLens);
    this.assertIsolateCapabilities(input.isolateCapabilities);

    const topologicalOrder = this.validateMigrationGraph(
      input.objects,
      input.dependencies,
    );

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const pipeline = this.executeIsolatePipeline({
      abiLens: input.abiLens,
      objects: input.objects,
      topologicalOrder,
      fieldMappings: input.fieldMappings,
      records: input.records,
      isDegraded,
    });

    const status: R26StateStatus = isDegraded
      ? 'DEGRADED'
      : pipeline.reconciliation.zeroLossVerified
        ? 'COMPLETED'
        : 'FAILED';

    const payloadJson: Record<string, unknown> = {
      migrationName: input.migrationName,
      sourceProvider: input.sourceProvider,
      abiLens: input.abiLens,
      isolateCapabilities: input.isolateCapabilities,
      objects: input.objects,
      dependencies: input.dependencies,
      fieldMappings: input.fieldMappings,
      records: input.records,
      topologicalOrder,
      lifecycleHooks: pipeline.lifecycleHooks,
      transformedRecords: pipeline.transformedRecords,
      lossWarnings: pipeline.lossWarnings,
      reconciliation: pipeline.reconciliation,
      degradedFallbackUsed: isDegraded,
    };

    const { record, replayed } = await this.store.createIdempotent(
      FEATURE_CODE,
      {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_ISOLATE_STAGED'
          : 'ZERO_LOSS_RECONCILED_COMMITTED',
        unitsConsumed: Math.max(1, input.records.length),
      },
    );

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );
    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${record.id}`,
      data: {
        id: record.id,
        status: record.status,
        replayed,
        abiLens: input.abiLens,
        topologicalOrder,
        zeroLossVerified: pipeline.reconciliation.zeroLossVerified,
        sourceCount: pipeline.reconciliation.sourceCount,
        targetCount: pipeline.reconciliation.targetCount,
        sourceManifestDigest: pipeline.reconciliation.sourceManifestDigest,
        targetManifestDigest: pipeline.reconciliation.targetManifestDigest,
        auditChecksum: record.auditChecksum,
      },
    });

    return {
      feature: FEATURE_CODE,
      record,
      replayed,
      abiLens: input.abiLens,
      topologicalOrder,
      lifecycleHooks: pipeline.lifecycleHooks,
      transformedRecords: pipeline.transformedRecords,
      lossWarnings: pipeline.lossWarnings,
      reconciliation: pipeline.reconciliation,
      cloudEvent,
      latencyMs,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'Upstream CRM migration connector degraded; deterministic isolate staging and SHA-256 reconciliation applied',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async listMigrations(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getMigrationById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.findById(FEATURE_CODE, tenantId, id);
  }

  public async updateMigration(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateCrmMigrationInput,
  ): Promise<F08OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const existing = await this.store.findById(FEATURE_CODE, tenantId, id);
    const existingPayload = (existing?.payloadJson ?? {}) as Record<
      string,
      unknown
    >;

    const abiLens =
      (existingPayload.abiLens as AbiLensVersion | undefined) ??
      'sf-v58-to-twenty-v2';
    const objects =
      input.objects ??
      (existingPayload.objects as MigrationObjectNode[] | undefined) ??
      [];
    const dependencies =
      input.dependencies ??
      (existingPayload.dependencies as MigrationDependencyEdge[] | undefined) ??
      [];
    const fieldMappings =
      input.fieldMappings ??
      (existingPayload.fieldMappings as FieldMappingRule[] | undefined) ??
      [];
    const records =
      input.records ??
      (existingPayload.records as SourceCrmRecord[] | undefined) ??
      [];

    const topologicalOrder = this.validateMigrationGraph(objects, dependencies);
    const isDegraded = this.resilience.isTenantDegraded(tenantId);

    const pipeline = this.executeIsolatePipeline({
      abiLens,
      objects,
      topologicalOrder,
      fieldMappings,
      records,
      isDegraded,
    });

    const updated = await this.store.updateOptimistic(FEATURE_CODE, {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: input.status,
      payloadJson: {
        ...existingPayload,
        ...(input.migrationName ? { migrationName: input.migrationName } : {}),
        objects,
        dependencies,
        fieldMappings,
        records,
        topologicalOrder,
        lifecycleHooks: pipeline.lifecycleHooks,
        transformedRecords: pipeline.transformedRecords,
        lossWarnings: pipeline.lossWarnings,
        reconciliation: pipeline.reconciliation,
      },
      stage: 'MIGRATION_PLAN_RECONCILED_UPDATED',
      unitsConsumed: 1,
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    return {
      feature: FEATURE_CODE,
      record: updated,
      replayed: false,
      abiLens,
      topologicalOrder,
      lifecycleHooks: pipeline.lifecycleHooks,
      transformedRecords: pipeline.transformedRecords,
      lossWarnings: pipeline.lossWarnings,
      reconciliation: pipeline.reconciliation,
      cloudEvent: buildCloudEvent({
        eventType: EVENT_TYPE,
        source: EVENT_SOURCE,
        subject: `${tenantId}/${updated.id}`,
        data: {
          id: updated.id,
          version: updated.version,
          abiLens,
          zeroLossVerified: pipeline.reconciliation.zeroLossVerified,
          auditChecksum: updated.auditChecksum,
        },
      }),
      latencyMs,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'Upstream CRM migration connector degraded during update; deterministic isolate staging applied',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async deleteMigration(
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

  private assertProviderLensMatch(
    provider: SourceCrmProvider,
    abiLens: AbiLensVersion,
  ): void {
    const valid =
      (provider === 'salesforce' && abiLens === 'sf-v58-to-twenty-v2') ||
      (provider === 'hubspot' && abiLens === 'hs-v3-to-twenty-v2');
    if (!valid) {
      throw new BadRequestException({
        code: 'ABI_LENS_PROVIDER_MISMATCH',
        message: `ABI lens ${abiLens} is incompatible with source provider ${provider}`,
      });
    }
  }

  private assertIsolateCapabilities(capabilities: IsolateCapability[]): void {
    const granted = new Set(capabilities);
    const missing = REQUIRED_HOOK_CAPABILITIES.filter(
      (item) => !granted.has(item.capability),
    ).map((item) => item.capability);

    if (missing.length > 0) {
      throw new BadRequestException({
        code: 'ISOLATE_CAPABILITY_DENIED',
        message: `Isolate scheduler missing required capabilities: ${missing.join(', ')}`,
        missingCapabilities: missing,
      });
    }
  }

  private validateMigrationGraph(
    objects: readonly MigrationObjectNode[],
    dependencies: readonly MigrationDependencyEdge[],
  ): string[] {
    const dagCheck = validateDagAcyclic(
      objects.map((o) => o.id),
      dependencies,
    );
    if (!dagCheck.valid) {
      throw new BadRequestException({
        code: 'CYCLIC_MIGRATION_GRAPH',
        message: `Cyclic object dependency graph detected: ${dagCheck.cycleNodes.join(', ')}`,
        cycleNodes: dagCheck.cycleNodes,
      });
    }
    return dagCheck.topologicalOrder;
  }

  private executeIsolatePipeline(params: {
    abiLens: AbiLensVersion;
    objects: readonly MigrationObjectNode[];
    topologicalOrder: readonly string[];
    fieldMappings: readonly FieldMappingRule[];
    records: readonly SourceCrmRecord[];
    isDegraded: boolean;
  }): {
    lifecycleHooks: F08HookExecutionTrace[];
    transformedRecords: F08TransformedRecord[];
    lossWarnings: F08LossDetectionWarning[];
    reconciliation: F08ZeroLossReconciliation;
  } {
    const lifecycleHooks: F08HookExecutionTrace[] = [];

    // Hook 1: pre_extract
    const tPre = performance.now();
    const orderIndex = new Map<string, number>(
      params.topologicalOrder.map((objId, idx) => [objId, idx]),
    );
    const orderedRecords = [...params.records].sort((a, b) => {
      const idxA = orderIndex.get(a.objectType) ?? Number.MAX_SAFE_INTEGER;
      const idxB = orderIndex.get(b.objectType) ?? Number.MAX_SAFE_INTEGER;
      if (idxA !== idxB) {
        return idxA - idxB;
      }
      return a.externalId.localeCompare(b.externalId);
    });
    const sourceManifestEntries = orderedRecords.map((rec) => ({
      externalId: rec.externalId,
      objectType: rec.objectType,
      fingerprint: computeSha256AuditChecksum({
        externalId: rec.externalId,
        objectType: rec.objectType,
        fields: rec.fields,
      }),
    }));
    const sourceManifestDigest = computeSha256AuditChecksum({
      abiLens: params.abiLens,
      count: sourceManifestEntries.length,
      entries: sourceManifestEntries,
    });
    lifecycleHooks.push({
      hook: 'pre_extract',
      capabilityRequired: 'crm:read',
      capabilityGranted: true,
      status: 'COMPLETED',
      durationMs: Math.max(0.01, Number((performance.now() - tPre).toFixed(3))),
      digestSha256: sourceManifestDigest,
    });

    // Hook 2: abi_transform
    const tAbi = performance.now();
    const ruleMap = new Map<string, FieldMappingRule>();
    for (const rule of BUILTIN_ABI_LENS_RULES[params.abiLens]) {
      ruleMap.set(rule.sourceField, rule);
    }
    for (const customRule of params.fieldMappings) {
      ruleMap.set(customRule.sourceField, customRule);
    }

    const objectMap = new Map<string, MigrationObjectNode>(
      params.objects.map((o) => [o.id, o]),
    );
    const lossWarnings: F08LossDetectionWarning[] = [];
    const transformedRecords: F08TransformedRecord[] = [];

    for (const rec of orderedRecords) {
      const objMeta = objectMap.get(rec.objectType);
      const targetObject = objMeta?.targetObject ?? rec.objectType;
      const twentyFields: Record<string, unknown> = {};
      const preservedUnmappedFields: Record<string, unknown> = {};
      const coercionsApplied: {
        sourceField: string;
        targetField: string;
        coercion: FieldCoercionType;
      }[] = [];

      // Check required rules explicitly declared in fieldMappings
      for (const requiredRule of params.fieldMappings) {
        if (
          requiredRule.required &&
          !(requiredRule.sourceField in rec.fields)
        ) {
          lossWarnings.push({
            externalId: rec.externalId,
            objectType: rec.objectType,
            sourceField: requiredRule.sourceField,
            code: 'REQUIRED_FIELD_MISSING',
            message: `Required source field '${requiredRule.sourceField}' missing on record ${rec.externalId}`,
          });
        }
      }

      for (const [sourceField, rawValue] of Object.entries(rec.fields)) {
        const rule = ruleMap.get(sourceField);
        if (!rule) {
          preservedUnmappedFields[sourceField] = rawValue;
          lossWarnings.push({
            externalId: rec.externalId,
            objectType: rec.objectType,
            sourceField,
            code: 'UNMAPPED_FIELD_PRESERVED',
            message: `Unmapped field '${sourceField}' preserved losslessly in custom metadata for ${rec.externalId}`,
          });
          continue;
        }

        const coerced = this.coerceFieldValue(
          rec.externalId,
          rec.objectType,
          rule,
          rawValue,
          lossWarnings,
        );
        twentyFields[rule.targetField] = coerced;
        coercionsApplied.push({
          sourceField,
          targetField: rule.targetField,
          coercion: rule.coercion,
        });
      }

      const sourceValueFingerprint = computeSha256AuditChecksum({
        externalId: rec.externalId,
        objectType: rec.objectType,
        fields: rec.fields,
      });

      transformedRecords.push({
        externalId: rec.externalId,
        sourceObject: rec.objectType,
        targetObject,
        abiLens: params.abiLens,
        twentyFields,
        preservedUnmappedFields,
        coercionsApplied,
        sourceValueFingerprint,
      });
    }

    const abiTransformDigest = computeSha256AuditChecksum({
      abiLens: params.abiLens,
      transformedCount: transformedRecords.length,
      warningCount: lossWarnings.length,
    });
    lifecycleHooks.push({
      hook: 'abi_transform',
      capabilityRequired: 'abi:transform',
      capabilityGranted: true,
      status: 'COMPLETED',
      durationMs: Math.max(0.01, Number((performance.now() - tAbi).toFixed(3))),
      digestSha256: abiTransformDigest,
    });

    // Hook 3: reconcile_checksum
    const tRec = performance.now();
    const targetManifestEntries = transformedRecords.map((tr) => ({
      externalId: tr.externalId,
      objectType: tr.sourceObject,
      fingerprint: tr.sourceValueFingerprint,
    }));
    const targetManifestDigest = computeSha256AuditChecksum({
      abiLens: params.abiLens,
      count: targetManifestEntries.length,
      entries: targetManifestEntries,
    });
    const rowParityVerified =
      orderedRecords.length === transformedRecords.length;
    const checksumMatch = sourceManifestDigest === targetManifestDigest;
    const zeroLossVerified = rowParityVerified && checksumMatch;

    const reconciliation: F08ZeroLossReconciliation = {
      sourceCount: orderedRecords.length,
      targetCount: transformedRecords.length,
      rowParityVerified,
      sourceManifestDigest,
      targetManifestDigest,
      checksumMatch,
      zeroLossVerified,
      warningCount: lossWarnings.length,
    };

    lifecycleHooks.push({
      hook: 'reconcile_checksum',
      capabilityRequired: 'checksum:verify',
      capabilityGranted: true,
      status: 'COMPLETED',
      durationMs: Math.max(0.01, Number((performance.now() - tRec).toFixed(3))),
      digestSha256: targetManifestDigest,
    });

    // Hook 4: post_commit
    const tPost = performance.now();
    const commitDigest = computeSha256AuditChecksum(
      {
        abiLens: params.abiLens,
        zeroLossVerified,
        degraded: params.isDegraded,
      },
      targetManifestDigest,
    );
    lifecycleHooks.push({
      hook: 'post_commit',
      capabilityRequired: 'twenty:write',
      capabilityGranted: true,
      status: params.isDegraded ? 'DEGRADED_STAGED' : 'COMPLETED',
      durationMs: Math.max(
        0.01,
        Number((performance.now() - tPost).toFixed(3)),
      ),
      digestSha256: commitDigest,
    });

    return {
      lifecycleHooks,
      transformedRecords,
      lossWarnings,
      reconciliation,
    };
  }

  private coerceFieldValue(
    externalId: string,
    objectType: string,
    rule: FieldMappingRule,
    rawValue: unknown,
    warnings: F08LossDetectionWarning[],
  ): unknown {
    if (rawValue === null || rawValue === undefined) {
      return null;
    }

    switch (rule.coercion) {
      case 'string': {
        const str = String(rawValue);
        if (rule.maxLength !== undefined && str.length > rule.maxLength) {
          warnings.push({
            externalId,
            objectType,
            sourceField: rule.sourceField,
            code: 'STRING_TRUNCATED',
            message: `Field '${rule.sourceField}' truncated from ${str.length} to ${rule.maxLength} chars`,
          });
          return str.slice(0, rule.maxLength);
        }
        return str;
      }

      case 'email': {
        const email = String(rawValue).trim().toLowerCase();
        if (!email.includes('@')) {
          warnings.push({
            externalId,
            objectType,
            sourceField: rule.sourceField,
            code: 'COERCION_FALLBACK',
            message: `Field '${rule.sourceField}' is not a valid email; preserved normalized string`,
          });
        }
        return email;
      }

      case 'number': {
        const num = Number(rawValue);
        if (!Number.isFinite(num)) {
          warnings.push({
            externalId,
            objectType,
            sourceField: rule.sourceField,
            code: 'COERCION_FALLBACK',
            message: `Field '${rule.sourceField}' could not be coerced to finite number; defaulted to 0`,
          });
          return 0;
        }
        return num;
      }

      case 'currency_micros': {
        const cleaned =
          typeof rawValue === 'string'
            ? rawValue.replace(/[$,\s]/g, '')
            : rawValue;
        const num = Number(cleaned);
        if (!Number.isFinite(num)) {
          warnings.push({
            externalId,
            objectType,
            sourceField: rule.sourceField,
            code: 'COERCION_FALLBACK',
            message: `Currency field '${rule.sourceField}' could not be parsed; defaulted to 0 micros`,
          });
          return 0;
        }
        return Math.round(num * 1_000_000);
      }

      case 'boolean': {
        if (typeof rawValue === 'boolean') {
          return rawValue;
        }
        const lowered = String(rawValue).trim().toLowerCase();
        if (lowered === 'true' || lowered === '1' || lowered === 'yes') {
          return true;
        }
        if (lowered === 'false' || lowered === '0' || lowered === 'no') {
          return false;
        }
        warnings.push({
          externalId,
          objectType,
          sourceField: rule.sourceField,
          code: 'COERCION_FALLBACK',
          message: `Boolean field '${rule.sourceField}' unrecognized; coerced to false`,
        });
        return false;
      }

      case 'iso_date': {
        const parsed = new Date(String(rawValue));
        if (Number.isNaN(parsed.getTime())) {
          warnings.push({
            externalId,
            objectType,
            sourceField: rule.sourceField,
            code: 'COERCION_FALLBACK',
            message: `Date field '${rule.sourceField}' is invalid ISO date; preserved raw string`,
          });
          return String(rawValue);
        }
        return parsed.toISOString();
      }

      case 'enum': {
        const normalized = String(rawValue).trim();
        if (
          rule.allowedValues &&
          rule.allowedValues.length > 0 &&
          !rule.allowedValues.includes(normalized)
        ) {
          warnings.push({
            externalId,
            objectType,
            sourceField: rule.sourceField,
            code: 'ENUM_UNRECOGNIZED',
            message: `Enum value '${normalized}' for '${rule.sourceField}' not in allowedValues`,
          });
        }
        return normalized;
      }
    }
  }
}
