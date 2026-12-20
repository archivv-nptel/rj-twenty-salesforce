import { BadRequestException, Injectable, HttpException } from '@nestjs/common';

import {
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  buildCloudEvent,
  buildSes2FallbackEnvelope,
  formatSseStream,
  R26TenantResilienceGuard,
  type R26CloudEvent,
  type R26Ses2FallbackEnvelope,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  type CreateOnboardingImportInput,
  type ImportRow,
  type OnboardingState,
  type TemplateId,
  type UpdateOnboardingImportInput,
} from 'src/engine/core-modules/r26-prod/batch4/f19-onboarding-importer/f19-onboarding-importer.schema';
import { TypeOrmR26Batch4StateRepository } from 'src/engine/core-modules/r26-prod/batch4/repositories/r26-batch4-state.repository';

export type F19FieldType = 'email' | 'string' | 'number' | 'phone' | 'url';

export interface F19TemplateFieldSpec {
  readonly targetField: string;
  readonly label: string;
  readonly required: boolean;
  readonly fieldType: F19FieldType;
  readonly aliases: readonly string[];
}

export interface F19InteractiveTemplate {
  readonly id: TemplateId;
  readonly name: string;
  readonly industry: string;
  readonly targetEntity: string;
  readonly defaultDedupeKey: string;
  readonly fields: readonly F19TemplateFieldSpec[];
}

export interface F19ResolvedFieldMapping {
  sourceColumn: string;
  targetField: string;
  matchType: 'explicit' | 'exact' | 'alias';
  confidence: number;
}

export interface F19FieldMappingScore {
  templateId: TemplateId;
  resolvedMappings: F19ResolvedFieldMapping[];
  mappedRequiredCount: number;
  totalRequiredCount: number;
  unmappedRequiredFields: string[];
  unmappedSourceColumns: string[];
  completionPct: number;
  overallCompletionPct: number;
  readyForImport: boolean;
}

export type F19DryRunErrorCode =
  | 'MISSING_REQUIRED_VALUE'
  | 'INVALID_EMAIL_FORMAT'
  | 'DUPLICATE_KEY';

export interface F19DryRunRowError {
  rowIndex: number;
  field: string;
  code: F19DryRunErrorCode;
  message: string;
  duplicateKey?: string;
  firstSeenRowIndex?: number;
}

export interface F19DryRunSummary {
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateCount: number;
  duplicateKeys: string[];
  errors: F19DryRunRowError[];
  errorCountsByCode: Record<F19DryRunErrorCode, number>;
  passed: boolean;
}

export interface F19OperationResponse {
  feature: 'R26-F19';
  record: R26StateRow;
  replayed: boolean;
  cloudEvent: R26CloudEvent;
  template: F19InteractiveTemplate;
  onboardingState: OnboardingState;
  mappingScore: F19FieldMappingScore;
  dryRunSummary: F19DryRunSummary;
  latencyMs: number;
  lcpBudgetMs: number;
  lcpBudgetMet: boolean;
  fallback?: R26Ses2FallbackEnvelope;
}

const FEATURE_CODE = 'R26-F19' as const;
const EVENT_TYPE =
  'com.meridian.r26.zero_friction_importer_interactive_templates.v1';
const EVENT_SOURCE =
  '/api/v2/rj_twenty_salesforce/zero-friction-importer-interactive-templates';
const LCP_BUDGET_MS = 1200;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ALLOWED_ONBOARDING_TRANSITIONS: Record<
  OnboardingState,
  readonly OnboardingState[]
> = {
  TEMPLATE_SELECTED: ['TEMPLATE_SELECTED', 'FIELD_MAPPING', 'FAILED'],
  FIELD_MAPPING: ['FIELD_MAPPING', 'DRY_RUN_VALIDATED', 'FAILED'],
  DRY_RUN_VALIDATED: [
    'DRY_RUN_VALIDATED',
    'FIELD_MAPPING',
    'IMPORTED',
    'FAILED',
  ],
  IMPORTED: ['IMPORTED'],
  FAILED: ['FAILED'],
};

export const INTERACTIVE_TEMPLATE_CATALOG: readonly F19InteractiveTemplate[] = [
  {
    id: 'b2b-saas-crm',
    name: 'B2B SaaS Revenue CRM',
    industry: 'SaaS',
    targetEntity: 'person',
    defaultDedupeKey: 'email',
    fields: [
      {
        targetField: 'email',
        label: 'Work Email',
        required: true,
        fieldType: 'email',
        aliases: ['work_email', 'email_address', 'contact_email', 'e_mail'],
      },
      {
        targetField: 'full_name',
        label: 'Full Name',
        required: true,
        fieldType: 'string',
        aliases: ['name', 'contact_name', 'lead_name', 'person_name'],
      },
      {
        targetField: 'company_name',
        label: 'Company Name',
        required: true,
        fieldType: 'string',
        aliases: ['company', 'account', 'organization', 'org_name'],
      },
      {
        targetField: 'job_title',
        label: 'Job Title',
        required: false,
        fieldType: 'string',
        aliases: ['title', 'role', 'position'],
      },
      {
        targetField: 'phone',
        label: 'Phone',
        required: false,
        fieldType: 'phone',
        aliases: ['phone_number', 'mobile', 'tel'],
      },
    ],
  },
  {
    id: 'real-estate-pipeline',
    name: 'Real Estate Deal Pipeline',
    industry: 'Real Estate',
    targetEntity: 'opportunity',
    defaultDedupeKey: 'email',
    fields: [
      {
        targetField: 'email',
        label: 'Client Email',
        required: true,
        fieldType: 'email',
        aliases: ['client_email', 'buyer_email', 'email_address'],
      },
      {
        targetField: 'property_address',
        label: 'Property Address',
        required: true,
        fieldType: 'string',
        aliases: ['address', 'listing_address', 'street_address'],
      },
      {
        targetField: 'asking_price',
        label: 'Asking Price',
        required: false,
        fieldType: 'number',
        aliases: ['price', 'list_price', 'deal_value'],
      },
    ],
  },
  {
    id: 'recruiting-ats',
    name: 'Recruiting & Candidate ATS',
    industry: 'Recruiting',
    targetEntity: 'candidate',
    defaultDedupeKey: 'email',
    fields: [
      {
        targetField: 'email',
        label: 'Candidate Email',
        required: true,
        fieldType: 'email',
        aliases: ['candidate_email', 'applicant_email', 'email_address'],
      },
      {
        targetField: 'full_name',
        label: 'Candidate Name',
        required: true,
        fieldType: 'string',
        aliases: ['name', 'candidate_name', 'applicant_name'],
      },
      {
        targetField: 'role_applied',
        label: 'Role Applied',
        required: true,
        fieldType: 'string',
        aliases: ['role', 'position', 'job_title', 'opening'],
      },
      {
        targetField: 'linkedin_url',
        label: 'LinkedIn Profile',
        required: false,
        fieldType: 'url',
        aliases: ['linkedin', 'profile_url'],
      },
    ],
  },
  {
    id: 'agency-client-ops',
    name: 'Agency Client Operations',
    industry: 'Services',
    targetEntity: 'company',
    defaultDedupeKey: 'email',
    fields: [
      {
        targetField: 'email',
        label: 'Primary Contact Email',
        required: true,
        fieldType: 'email',
        aliases: ['contact_email', 'client_email', 'email_address'],
      },
      {
        targetField: 'client_name',
        label: 'Client Name',
        required: true,
        fieldType: 'string',
        aliases: ['company', 'client', 'account_name'],
      },
      {
        targetField: 'retainer_usd',
        label: 'Monthly Retainer (USD)',
        required: false,
        fieldType: 'number',
        aliases: ['retainer', 'mrr', 'monthly_budget'],
      },
    ],
  },
];

@Injectable()
export class R26F19OnboardingImporterService {
  private readonly resilience = new R26TenantResilienceGuard(
    5,
    30_000,
    120,
    20,
  );

  constructor(private readonly store: TypeOrmR26Batch4StateRepository) {}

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

  public listTemplates(): readonly F19InteractiveTemplate[] {
    return INTERACTIVE_TEMPLATE_CATALOG;
  }

  public getTemplateOrThrow(templateId: TemplateId): F19InteractiveTemplate {
    const found = INTERACTIVE_TEMPLATE_CATALOG.find(
      (item) => item.id === templateId,
    );
    if (!found) {
      throw new BadRequestException({
        code: 'UNKNOWN_ONBOARDING_TEMPLATE',
        message: `Unknown interactive onboarding template: ${templateId}`,
      });
    }
    return found;
  }

  public scoreFieldMappings(
    template: F19InteractiveTemplate,
    sourceColumns: readonly string[],
    explicitMappings: Readonly<Record<string, string>>,
  ): F19FieldMappingScore {
    const validTargetFields = new Set(
      template.fields.map((field) => field.targetField),
    );
    const resolvedMappings: F19ResolvedFieldMapping[] = [];
    const claimedTargets = new Set<string>();
    const mappedSources = new Set<string>();

    // Pass 1: apply explicit user mappings first
    for (const sourceColumn of sourceColumns) {
      const explicitTarget = explicitMappings[sourceColumn];
      if (
        explicitTarget &&
        validTargetFields.has(explicitTarget) &&
        !claimedTargets.has(explicitTarget)
      ) {
        resolvedMappings.push({
          sourceColumn,
          targetField: explicitTarget,
          matchType: 'explicit',
          confidence: 1,
        });
        claimedTargets.add(explicitTarget);
        mappedSources.add(sourceColumn);
      }
    }

    // Pass 2: deterministic auto-matching by exact targetField or normalized alias
    for (const sourceColumn of sourceColumns) {
      if (mappedSources.has(sourceColumn)) {
        continue;
      }
      const normalizedSource = this.normalizeColumnName(sourceColumn);

      const exactMatch = template.fields.find(
        (field) =>
          !claimedTargets.has(field.targetField) &&
          this.normalizeColumnName(field.targetField) === normalizedSource,
      );
      if (exactMatch) {
        resolvedMappings.push({
          sourceColumn,
          targetField: exactMatch.targetField,
          matchType: 'exact',
          confidence: 0.95,
        });
        claimedTargets.add(exactMatch.targetField);
        mappedSources.add(sourceColumn);
        continue;
      }

      const aliasMatch = template.fields.find(
        (field) =>
          !claimedTargets.has(field.targetField) &&
          field.aliases.some(
            (alias) => this.normalizeColumnName(alias) === normalizedSource,
          ),
      );
      if (aliasMatch) {
        resolvedMappings.push({
          sourceColumn,
          targetField: aliasMatch.targetField,
          matchType: 'alias',
          confidence: 0.85,
        });
        claimedTargets.add(aliasMatch.targetField);
        mappedSources.add(sourceColumn);
      }
    }

    const requiredFields = template.fields.filter((field) => field.required);
    const unmappedRequiredFields = requiredFields
      .filter((field) => !claimedTargets.has(field.targetField))
      .map((field) => field.targetField);
    const mappedRequiredCount =
      requiredFields.length - unmappedRequiredFields.length;
    const totalRequiredCount = requiredFields.length;
    const completionPct =
      totalRequiredCount === 0
        ? 100
        : Math.round((mappedRequiredCount / totalRequiredCount) * 100);
    const overallCompletionPct =
      template.fields.length === 0
        ? 100
        : Math.round((claimedTargets.size / template.fields.length) * 100);
    const unmappedSourceColumns = sourceColumns.filter(
      (column) => !mappedSources.has(column),
    );

    return {
      templateId: template.id,
      resolvedMappings,
      mappedRequiredCount,
      totalRequiredCount,
      unmappedRequiredFields,
      unmappedSourceColumns,
      completionPct,
      overallCompletionPct,
      readyForImport: unmappedRequiredFields.length === 0,
    };
  }

  public validateDryRunRows(
    template: F19InteractiveTemplate,
    mappingScore: F19FieldMappingScore,
    rows: readonly ImportRow[],
    dedupeKeyField: string,
  ): F19DryRunSummary {
    const targetToSource = new Map<string, string>();
    for (const mapping of mappingScore.resolvedMappings) {
      targetToSource.set(mapping.targetField, mapping.sourceColumn);
    }

    const errors: F19DryRunRowError[] = [];
    const invalidRowIndexes = new Set<number>();
    const seenKeys = new Map<string, number>();
    const duplicateKeySet = new Set<string>();
    const errorCountsByCode: Record<F19DryRunErrorCode, number> = {
      MISSING_REQUIRED_VALUE: 0,
      INVALID_EMAIL_FORMAT: 0,
      DUPLICATE_KEY: 0,
    };

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];

      for (const field of template.fields) {
        const sourceColumn = targetToSource.get(field.targetField);
        const rawValue = sourceColumn ? row[sourceColumn] : undefined;
        const stringValue =
          rawValue === null || rawValue === undefined
            ? ''
            : String(rawValue).trim();

        if (field.required && stringValue.length === 0) {
          errors.push({
            rowIndex,
            field: field.targetField,
            code: 'MISSING_REQUIRED_VALUE',
            message: `Row ${rowIndex} is missing required field "${field.targetField}"`,
          });
          errorCountsByCode.MISSING_REQUIRED_VALUE += 1;
          invalidRowIndexes.add(rowIndex);
          continue;
        }

        if (
          field.fieldType === 'email' &&
          stringValue.length > 0 &&
          !EMAIL_REGEX.test(stringValue)
        ) {
          errors.push({
            rowIndex,
            field: field.targetField,
            code: 'INVALID_EMAIL_FORMAT',
            message: `Row ${rowIndex} has invalid email "${stringValue}" for "${field.targetField}"`,
          });
          errorCountsByCode.INVALID_EMAIL_FORMAT += 1;
          invalidRowIndexes.add(rowIndex);
        }
      }

      const dedupeSourceColumn =
        targetToSource.get(dedupeKeyField) ?? dedupeKeyField;
      const rawKey = row[dedupeSourceColumn];
      const normalizedKey =
        rawKey === null || rawKey === undefined
          ? ''
          : String(rawKey).trim().toLowerCase();

      if (normalizedKey.length > 0) {
        const firstSeen = seenKeys.get(normalizedKey);
        if (firstSeen !== undefined) {
          errors.push({
            rowIndex,
            field: dedupeKeyField,
            code: 'DUPLICATE_KEY',
            message: `Row ${rowIndex} duplicates ${dedupeKeyField} "${normalizedKey}" first seen at row ${firstSeen}`,
            duplicateKey: normalizedKey,
            firstSeenRowIndex: firstSeen,
          });
          errorCountsByCode.DUPLICATE_KEY += 1;
          duplicateKeySet.add(normalizedKey);
          invalidRowIndexes.add(rowIndex);
        } else {
          seenKeys.set(normalizedKey, rowIndex);
        }
      }
    }

    const totalRows = rows.length;
    const invalidRows = invalidRowIndexes.size;
    const validRows = totalRows - invalidRows;
    const duplicateKeys = Array.from(duplicateKeySet).sort();

    return {
      totalRows,
      validRows,
      invalidRows,
      duplicateCount: errorCountsByCode.DUPLICATE_KEY,
      duplicateKeys,
      errors,
      errorCountsByCode,
      passed: errors.length === 0,
    };
  }

  public async createOnboardingImport(
    tenantId: string,
    actorId: string,
    idempotencyKey: string,
    input: CreateOnboardingImportInput,
  ): Promise<F19OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const template = this.getTemplateOrThrow(input.templateId);
    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const dedupeKeyField = input.dedupeKeyField || template.defaultDedupeKey;

    const mappingScore = this.scoreFieldMappings(
      template,
      input.sourceColumns,
      input.fieldMappings,
    );
    const dryRunSummary = this.validateDryRunRows(
      template,
      mappingScore,
      input.sampleRows,
      dedupeKeyField,
    );

    const onboardingState: OnboardingState = 'TEMPLATE_SELECTED';
    const status: R26StateStatus = isDegraded ? 'DEGRADED' : 'ACTIVE';

    const payloadJson: Record<string, unknown> = {
      templateId: template.id,
      importName: input.importName,
      sourceColumns: input.sourceColumns,
      fieldMappings: input.fieldMappings,
      sampleRows: input.sampleRows,
      dedupeKeyField,
      correlationId: input.correlationId ?? null,
      onboardingState,
      mappingScore,
      dryRunSummary,
      lastFailureReason: null,
      degradedFallbackUsed: isDegraded,
    };

    let idempotentResult: Awaited<
      ReturnType<typeof this.store.createIdempotent>
    >;
    try {
      idempotentResult = await this.store.createIdempotent(FEATURE_CODE, {
        tenantId,
        idempotencyKey,
        actorId,
        status,
        payloadJson,
        stage: isDegraded
          ? 'DEGRADED_TEMPLATE_QUEUED'
          : 'ONBOARDING_TEMPLATE_SELECTED',
        unitsConsumed: 1,
      });
    } catch (error: unknown) {
      if (!(error instanceof HttpException)) {
        this.resilience.recordFailure(tenantId);
      }
      throw error;
    }
    const { record, replayed } = idempotentResult;

    const persistedPayload = record.payloadJson;
    const persistedState =
      (persistedPayload.onboardingState as OnboardingState | undefined) ??
      onboardingState;
    const persistedMappingScore =
      (persistedPayload.mappingScore as F19FieldMappingScore | undefined) ??
      mappingScore;
    const persistedDryRun =
      (persistedPayload.dryRunSummary as F19DryRunSummary | undefined) ??
      dryRunSummary;

    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${record.id}`,
      data: {
        id: record.id,
        templateId: template.id,
        importName: input.importName,
        onboardingState: persistedState,
        completionPct: persistedMappingScore.completionPct,
        unmappedRequiredFields: persistedMappingScore.unmappedRequiredFields,
        dryRunPassed: persistedDryRun.passed,
        duplicateCount: persistedDryRun.duplicateCount,
        replayed,
        auditChecksum: record.auditChecksum,
      },
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    return {
      feature: FEATURE_CODE,
      record,
      replayed,
      cloudEvent,
      template,
      onboardingState: persistedState,
      mappingScore: persistedMappingScore,
      dryRunSummary: persistedDryRun,
      latencyMs,
      lcpBudgetMs: LCP_BUDGET_MS,
      lcpBudgetMet: latencyMs < LCP_BUDGET_MS,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F19 onboarding importer degraded; template draft persisted for deferred validation',
              startedAt,
              input.correlationId,
            ),
          }
        : {}),
    };
  }

  public async listOnboardingImports(
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.listByTenant(FEATURE_CODE, tenantId, limit);
  }

  public async getOnboardingImportById(
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    this.resilience.assertRateLimit(tenantId, 1);
    return this.store.findById(FEATURE_CODE, tenantId, id);
  }

  public async transitionOnboardingImport(
    tenantId: string,
    actorId: string,
    id: string,
    input: UpdateOnboardingImportInput,
  ): Promise<F19OperationResponse> {
    const startedAt = performance.now();
    this.resilience.assertRateLimit(tenantId, 1);

    const existing = await this.store.findById(FEATURE_CODE, tenantId, id);
    const existingPayload = (existing?.payloadJson ?? {}) as Record<
      string,
      unknown
    >;

    const templateId =
      (existingPayload.templateId as TemplateId | undefined) ?? 'b2b-saas-crm';
    const template = this.getTemplateOrThrow(templateId);

    const currentState: OnboardingState =
      (existingPayload.onboardingState as OnboardingState | undefined) ??
      'TEMPLATE_SELECTED';
    const nextState: OnboardingState = input.onboardingState ?? currentState;

    if (existing) {
      this.assertValidTransition(currentState, nextState);
    }

    const sourceColumns =
      input.sourceColumns ??
      (existingPayload.sourceColumns as string[] | undefined) ??
      [];
    const fieldMappings =
      input.fieldMappings ??
      (existingPayload.fieldMappings as Record<string, string> | undefined) ??
      {};
    const sampleRows =
      input.sampleRows ??
      (existingPayload.sampleRows as ImportRow[] | undefined) ??
      [];
    const dedupeKeyField =
      input.dedupeKeyField ??
      (existingPayload.dedupeKeyField as string | undefined) ??
      template.defaultDedupeKey;

    const mappingScore = this.scoreFieldMappings(
      template,
      sourceColumns,
      fieldMappings,
    );
    const dryRunSummary = this.validateDryRunRows(
      template,
      mappingScore,
      sampleRows,
      dedupeKeyField,
    );

    if (
      nextState === 'IMPORTED' &&
      mappingScore.unmappedRequiredFields.length > 0
    ) {
      throw new BadRequestException({
        code: 'UNMAPPED_REQUIRED_FIELDS',
        message: `Cannot transition to IMPORTED while required fields remain unmapped: ${mappingScore.unmappedRequiredFields.join(', ')}`,
        unmappedRequiredFields: mappingScore.unmappedRequiredFields,
      });
    }

    const isDegraded = this.resilience.isTenantDegraded(tenantId);
    const recordStatus = this.mapOnboardingStateToRowStatus(
      nextState,
      isDegraded,
    );

    const updated = await this.store.updateOptimistic(FEATURE_CODE, {
      tenantId,
      id,
      actorId,
      expectedVersion: input.expectedVersion,
      status: recordStatus,
      payloadJson: {
        ...existingPayload,
        ...(input.importName ? { importName: input.importName } : {}),
        templateId: template.id,
        sourceColumns,
        fieldMappings,
        sampleRows,
        dedupeKeyField,
        onboardingState: nextState,
        mappingScore,
        dryRunSummary,
        ...(input.failureReason
          ? { lastFailureReason: input.failureReason }
          : {}),
        degradedFallbackUsed: isDegraded,
      },
      stage: this.stageForOnboardingState(nextState, isDegraded),
      unitsConsumed: 1,
    });

    const cloudEvent = buildCloudEvent({
      eventType: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${updated.id}`,
      data: {
        id: updated.id,
        version: updated.version,
        status: updated.status,
        templateId: template.id,
        onboardingState: nextState,
        completionPct: mappingScore.completionPct,
        unmappedRequiredFields: mappingScore.unmappedRequiredFields,
        dryRunPassed: dryRunSummary.passed,
        duplicateCount: dryRunSummary.duplicateCount,
        auditChecksum: updated.auditChecksum,
      },
    });

    const latencyMs = Math.max(
      0.01,
      Number((performance.now() - startedAt).toFixed(3)),
    );

    return {
      feature: FEATURE_CODE,
      record: updated,
      replayed: false,
      cloudEvent,
      template,
      onboardingState: nextState,
      mappingScore,
      dryRunSummary,
      latencyMs,
      lcpBudgetMs: LCP_BUDGET_MS,
      lcpBudgetMet: latencyMs < LCP_BUDGET_MS,
      ...(isDegraded
        ? {
            fallback: buildSes2FallbackEnvelope(
              'R26-F19 onboarding importer degraded during state transition',
              startedAt,
            ),
          }
        : {}),
    };
  }

  public async deleteOnboardingImport(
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
    const payload = record.payloadJson;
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
          templateId: payload.templateId ?? 'b2b-saas-crm',
          onboardingState: payload.onboardingState ?? 'TEMPLATE_SELECTED',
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

  private normalizeColumnName(name: string): string {
    return name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  private assertValidTransition(
    current: OnboardingState,
    next: OnboardingState,
  ): void {
    const allowed = ALLOWED_ONBOARDING_TRANSITIONS[current];
    if (!allowed.includes(next)) {
      throw new BadRequestException({
        code: 'INVALID_ONBOARDING_TRANSITION',
        message: `Cannot transition onboarding import from ${current} to ${next}`,
      });
    }
  }

  private mapOnboardingStateToRowStatus(
    onboardingState: OnboardingState,
    isDegraded: boolean,
  ): R26StateStatus {
    if (
      isDegraded &&
      onboardingState !== 'IMPORTED' &&
      onboardingState !== 'FAILED'
    ) {
      return 'DEGRADED';
    }
    switch (onboardingState) {
      case 'TEMPLATE_SELECTED':
      case 'FIELD_MAPPING':
      case 'DRY_RUN_VALIDATED':
        return 'ACTIVE';
      case 'IMPORTED':
        return 'COMPLETED';
      case 'FAILED':
        return 'FAILED';
    }
  }

  private stageForOnboardingState(
    onboardingState: OnboardingState,
    isDegraded: boolean,
  ): string {
    if (
      isDegraded &&
      onboardingState !== 'IMPORTED' &&
      onboardingState !== 'FAILED'
    ) {
      return 'DEGRADED_ONBOARDING_QUEUED';
    }
    switch (onboardingState) {
      case 'TEMPLATE_SELECTED':
        return 'ONBOARDING_TEMPLATE_SELECTED';
      case 'FIELD_MAPPING':
        return 'ONBOARDING_FIELD_MAPPING';
      case 'DRY_RUN_VALIDATED':
        return 'ONBOARDING_DRY_RUN_VALIDATED';
      case 'IMPORTED':
        return 'ONBOARDING_IMPORTED';
      case 'FAILED':
        return 'ONBOARDING_FAILED';
    }
  }
}
