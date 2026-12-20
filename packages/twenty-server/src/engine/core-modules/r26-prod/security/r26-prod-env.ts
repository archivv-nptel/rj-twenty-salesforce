import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { z } from 'zod';

import { TwentyConfigService } from 'src/engine/core-modules/twenty-config/twenty-config.service';

export type R26ConfigSource = {
  get: (key: string) => string | undefined;
};

const R26_ENV_SCHEMA = z.object({
  signingSecret: z
    .string()
    .min(32, 'APP_SECRET or R26_SIGNING_SECRET must be at least 32 characters'),
  encryptionSecret: z
    .string()
    .min(32, 'R26_ENCRYPTION_KEY or APP_SECRET must be at least 32 characters'),
  issuer: z.string().min(1).default('rj-twenty-salesforce'),
  audience: z.string().min(1).default('meridian-r26-api'),
});

export type ValidatedR26ProdEnv = z.infer<typeof R26_ENV_SCHEMA>;

export class R26EnvConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'R26EnvConfigurationError';
  }
}

export function loadValidatedR26ProdEnv(
  source: R26ConfigSource,
): ValidatedR26ProdEnv {
  const appSecret = source.get('APP_SECRET')?.trim();
  const explicitSigning = source.get('R26_SIGNING_SECRET')?.trim();
  const explicitEncryption = source.get('R26_ENCRYPTION_KEY')?.trim();

  const parsed = R26_ENV_SCHEMA.safeParse({
    signingSecret: explicitSigning || appSecret || '',
    encryptionSecret: explicitEncryption || appSecret || '',
    issuer: source.get('R26_AUTH_ISSUER')?.trim() || 'rj-twenty-salesforce',
    audience: source.get('R26_AUTH_AUDIENCE')?.trim() || 'meridian-r26-api',
  });

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new R26EnvConfigurationError(
      `Invalid R26 production environment configuration: ${details}`,
    );
  }

  return parsed.data;
}

export function deriveAes256Key(secret: string): Buffer {
  return createHash('sha256').update(secret, 'utf8').digest();
}

@Injectable()
export class R26ProdEnvService {
  private readonly configSource: R26ConfigSource;

  constructor(
    @Optional()
    @Inject(TwentyConfigService)
    twentyConfigOrSource?: TwentyConfigService | R26ConfigSource,
  ) {
    if (
      twentyConfigOrSource &&
      typeof twentyConfigOrSource.get === 'function'
    ) {
      this.configSource = {
        get: (key: string) => {
          try {
            const val = (twentyConfigOrSource as R26ConfigSource).get(key);
            if (typeof val === 'string' && val.trim().length > 0) {
              return val;
            }
          } catch {
            // Fall through to process.env for non-TwentyConfig keys (R26_SIGNING_SECRET, etc.)
          }
          return process.env[key];
        },
      };
    } else {
      this.configSource = {
        get: (key: string) => process.env[key],
      };
    }
  }

  public getValidatedConfig(): ValidatedR26ProdEnv {
    return loadValidatedR26ProdEnv(this.configSource);
  }
}
