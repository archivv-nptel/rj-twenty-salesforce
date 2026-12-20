import { z } from 'zod';

export const F42_FEATURE_CODE = 'R26-F42' as const;
export const F42_EVENT_TYPE =
  'com.meridian.r26.visual_formula_fields_dependency_dag_engine.v1' as const;
export const F42_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/visual-formula-fields-dependency-dag-engine' as const;
export const F42_ALIAS_ROUTE = 'api/v2/r26/f42/visual-formula-dag' as const;
export const F42_EVAL_SLA_MS = 15 as const;

export const FormulaReturnTypeSchema = z.enum([
  'NUMBER',
  'CURRENCY',
  'BOOLEAN',
  'TEXT',
]);

export type FormulaReturnType = z.infer<typeof FormulaReturnTypeSchema>;

export const FormulaDagFieldSchema = z.object({
  fieldName: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'Invalid field identifier'),
  expression: z.string().trim().min(1).max(2048),
  dependencies: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(128)
        .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'Invalid dependency identifier'),
    )
    .max(50)
    .default([]),
  returnType: FormulaReturnTypeSchema,
});

export type FormulaDagField = z.infer<typeof FormulaDagFieldSchema>;

export const CreateFormulaDagSchema = z.object({
  objectApiName: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'Invalid object API name'),
  fields: z.array(FormulaDagFieldSchema).min(1).max(50),
  sampleBindings: z.record(z.string(), z.number().finite()).default({}),
  measuredEvalMs: z.number().finite().min(0).max(60_000).default(4.5),
  slaEvalMs: z
    .number()
    .finite()
    .positive()
    .max(60_000)
    .default(F42_EVAL_SLA_MS),
});

export type CreateFormulaDagInput = z.infer<typeof CreateFormulaDagSchema>;

export const UpdateFormulaDagSchema = z.object({
  expectedVersion: z.number().int().min(1),
  fields: z.array(FormulaDagFieldSchema).min(1).max(50).optional(),
  sampleBindings: z.record(z.string(), z.number().finite()).optional(),
  measuredEvalMs: z.number().finite().min(0).max(60_000).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export type UpdateFormulaDagInput = z.infer<typeof UpdateFormulaDagSchema>;

export const F42DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type F42DegradedModeInput = z.infer<typeof F42DegradedModeSchema>;

export interface FormulaDagValidationResult {
  topologicalOrder: string[];
  edgeCount: number;
  cycleCount: 0;
}
