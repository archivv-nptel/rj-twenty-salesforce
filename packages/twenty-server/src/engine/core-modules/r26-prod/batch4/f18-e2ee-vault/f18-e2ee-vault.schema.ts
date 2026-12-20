import { z } from 'zod';

const VAULT_KEY_NAME_REGEX = /^[a-zA-Z0-9._:/-]+$/;
const REBAC_TUPLE_REGEX = /^[a-zA-Z0-9._:#/-]+$/;

export const VaultSensitivityTierSchema = z.enum([
  'CONFIDENTIAL',
  'RESTRICTED',
  'ZERO_KNOWLEDGE',
]);

export const VaultStateStatusSchema = z.enum([
  'ACTIVE',
  'DEGRADED',
  'COMPLETED',
  'FAILED',
]);

export const CreateVaultSecretSchema = z.object({
  vaultKeyName: z
    .string()
    .min(2)
    .max(128)
    .regex(
      VAULT_KEY_NAME_REGEX,
      'vaultKeyName must contain only alphanumeric, dot, underscore, colon, slash, or hyphen characters',
    ),
  sensitivityTier: VaultSensitivityTierSchema.default('CONFIDENTIAL'),
  plaintextSecret: z.string().min(1).max(16384),
  keyVersion: z.number().int().min(1).max(10000).default(1),
  requiredTuples: z
    .array(
      z
        .string()
        .min(2)
        .max(128)
        .regex(
          REBAC_TUPLE_REGEX,
          'ReBAC tuple must contain only valid relation characters',
        ),
    )
    .max(16)
    .default([]),
  principalScopes: z
    .array(
      z
        .string()
        .min(2)
        .max(128)
        .regex(
          REBAC_TUPLE_REGEX,
          'Principal scope must contain only valid relation characters',
        ),
    )
    .max(32)
    .optional(),
  metadata: z.record(z.string(), z.string().max(256)).optional(),
  idempotencyKey: z.string().min(4).max(256).optional(),
});

export const UpdateVaultSecretSchema = z.object({
  expectedVersion: z.number().int().min(1),
  rotateKey: z.boolean().default(false),
  plaintextSecret: z.string().min(1).max(16384).optional(),
  sensitivityTier: VaultSensitivityTierSchema.optional(),
  requiredTuples: z
    .array(
      z
        .string()
        .min(2)
        .max(128)
        .regex(
          REBAC_TUPLE_REGEX,
          'ReBAC tuple must contain only valid relation characters',
        ),
    )
    .max(16)
    .optional(),
  principalScopes: z
    .array(
      z
        .string()
        .min(2)
        .max(128)
        .regex(
          REBAC_TUPLE_REGEX,
          'Principal scope must contain only valid relation characters',
        ),
    )
    .max(32)
    .optional(),
  metadata: z.record(z.string(), z.string().max(256)).optional(),
  status: VaultStateStatusSchema.optional(),
});

export const DecryptVaultSecretSchema = z.object({
  principalScopes: z
    .array(
      z
        .string()
        .min(2)
        .max(128)
        .regex(
          REBAC_TUPLE_REGEX,
          'Principal scope must contain only valid relation characters',
        ),
    )
    .max(32)
    .optional(),
});

export const F18DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type VaultSensitivityTier = z.infer<typeof VaultSensitivityTierSchema>;
export type VaultStateStatus = z.infer<typeof VaultStateStatusSchema>;
export type CreateVaultSecretInput = z.infer<typeof CreateVaultSecretSchema>;
export type UpdateVaultSecretInput = z.infer<typeof UpdateVaultSecretSchema>;
export type DecryptVaultSecretInput = z.infer<typeof DecryptVaultSecretSchema>;
