import { z } from 'zod';

export const F15ContractCheckSchema = z.object({
  contractId: z.string().min(3).max(128),
  expectedSemVer: z.string().regex(/^\d+\.\d+\.\d+$/),
  observedSemVer: z.string().regex(/^\d+\.\d+\.\d+$/),
  breakingFieldsRemoved: z.number().int().min(0).default(0),
});

export const F15LoadBenchmarkSchema = z.object({
  suiteName: z.string().min(2).max(128),
  baselineP95Ms: z.number().min(0.1).max(60_000),
  observedP95Ms: z.number().min(0.1).max(60_000),
  maxAllowedRegressionPct: z.number().min(0).max(100).default(15),
  errorRatePct: z.number().min(0).max(100).default(0),
  maxErrorRatePct: z.number().min(0).max(100).default(0.5),
});

export const F15RegressionSuiteSchema = z.object({
  suiteName: z.string().min(2).max(128),
  passedCount: z.number().int().min(0),
  failedCount: z.number().int().min(0),
  skippedCount: z.number().int().min(0),
  durationSeconds: z.number().min(0).max(3600),
});

export const CreateCiQualitySnapshotSchema = z.object({
  idempotencyKey: z.string().min(4).max(256).optional(),
  commitSha: z.string().regex(/^[a-f0-9]{7,40}$/i),
  branchName: z.string().min(2).max(128),
  maxPipelineSeconds: z.number().int().min(30).max(1800).default(480),
  hermeticFixtures: z
    .array(z.enum(['postgres-16', 'redis-7', 'minio-s3', 'authzed-mem']))
    .min(1)
    .max(8)
    .default(['postgres-16', 'redis-7']),
  contractChecks: z.array(F15ContractCheckSchema).min(1).max(50),
  loadBenchmarks: z.array(F15LoadBenchmarkSchema).min(1).max(30),
  regressionSuites: z.array(F15RegressionSuiteSchema).min(1).max(50),
});

export const UpdateCiQualitySnapshotSchema = z.object({
  expectedVersion: z.number().int().min(1),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
  maxPipelineSeconds: z.number().int().min(30).max(1800).optional(),
  contractChecks: z.array(F15ContractCheckSchema).min(1).max(50).optional(),
  loadBenchmarks: z.array(F15LoadBenchmarkSchema).min(1).max(30).optional(),
  regressionSuites: z.array(F15RegressionSuiteSchema).min(1).max(50).optional(),
});

export const F15DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type CreateCiQualitySnapshotInput = z.infer<
  typeof CreateCiQualitySnapshotSchema
>;
export type UpdateCiQualitySnapshotInput = z.infer<
  typeof UpdateCiQualitySnapshotSchema
>;
export type F15ContractCheck = z.infer<typeof F15ContractCheckSchema>;
export type F15LoadBenchmark = z.infer<typeof F15LoadBenchmarkSchema>;
export type F15RegressionSuite = z.infer<typeof F15RegressionSuiteSchema>;
