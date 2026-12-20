import { z } from 'zod';

export const R26_F64_FEATURE_CODE = 'R26-F64' as const;
export const R26_F64_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/parent-child-global-account-hierarchy-whitespace-matrix';
export const R26_F64_ALIAS_ROUTE =
  'api/v2/r26/f64/account-hierarchy-whitespace';
export const R26_F64_EVENT_TYPE =
  'com.meridian.r26.parent_child_global_account_hierarchy_whitespace_matrix.v1';
export const R26_F64_MAX_HIERARCHY_DEPTH = 5;

export const AccountNodeSchema = z.object({
  accountId: z.string().trim().min(1).max(128),
  accountName: z.string().trim().min(1).max(200),
  parentAccountId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .nullable()
    .optional()
    .default(null),
  annualRecurringRevenueUsd: z.number().finite().min(0).max(1_000_000_000),
  arrVisibilityMasked: z.boolean().optional().default(false),
  adoptedProductLines: z
    .array(z.string().trim().min(1).max(64))
    .max(50)
    .optional()
    .default([]),
  region: z.string().trim().min(1).max(64).optional().default('GLOBAL'),
});

export const CreateF64AccountHierarchySchema = z.object({
  hierarchyName: z.string().trim().min(1).max(160),
  catalogProductLines: z.array(z.string().trim().min(1).max(64)).min(1).max(50),
  accounts: z.array(AccountNodeSchema).min(1).max(500),
  currency: z.string().trim().length(3).optional().default('USD'),
});

export const UpdateF64AccountHierarchySchema = z.object({
  expectedVersion: z.number().int().positive(),
  status: z.enum(['ACTIVE', 'COMPLETED', 'FAILED', 'DEGRADED']).optional(),
  hierarchyName: z.string().trim().min(1).max(160).optional(),
  catalogProductLines: z
    .array(z.string().trim().min(1).max(64))
    .min(1)
    .max(50)
    .optional(),
  accounts: z.array(AccountNodeSchema).min(1).max(500).optional(),
  currency: z.string().trim().length(3).optional(),
});

export const DegradedModeF64Schema = z.object({
  enabled: z.boolean(),
  reason: z.string().trim().max(256).optional(),
});

export type AccountNodeInput = z.infer<typeof AccountNodeSchema>;
export type CreateF64AccountHierarchyInput = z.infer<
  typeof CreateF64AccountHierarchySchema
>;
export type UpdateF64AccountHierarchyInput = z.infer<
  typeof UpdateF64AccountHierarchySchema
>;
export type DegradedModeF64Input = z.infer<typeof DegradedModeF64Schema>;

export interface HierarchyRollupNode {
  accountId: string;
  accountName: string;
  parentAccountId: string | null;
  region: string;
  level: number;
  arrVisibilityMasked: boolean;
  directArrUsd: number | null;
  rolledUpArrUsd: number;
  maskedSubsidiaryCount: number;
  childrenAccountIds: string[];
}

export interface WhitespaceMatrixRow {
  accountId: string;
  accountName: string;
  level: number;
  region: string;
  adoptedProductLines: string[];
  whitespaceProductLines: string[];
  adoptionCoveragePct: number;
}

export interface ProductLineCoverageSummary {
  productLine: string;
  adoptedAccountCount: number;
  whitespaceAccountCount: number;
  adoptionRatePct: number;
}

export interface F64HierarchyComputationResult {
  hierarchyName: string;
  currency: string;
  catalogProductLines: string[];
  accountCount: number;
  maxDepthObserved: number;
  topologicalOrder: string[];
  globalVisibleArrUsd: number;
  totalMaskedAccounts: number;
  rootRollups: HierarchyRollupNode[];
  nodes: HierarchyRollupNode[];
  whitespaceMatrix: WhitespaceMatrixRow[];
  catalogCoverageSummary: ProductLineCoverageSummary[];
  hierarchyDigestSha256: string;
  attestationHmac: string;
  measuredLatencyMs: number;
  slaWithin100ms: boolean;
}
