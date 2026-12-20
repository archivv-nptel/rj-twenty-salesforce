import {
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

import {
  R26ProdEnvService,
  type ValidatedR26ProdEnv,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

export type R26Role = 'viewer' | 'member' | 'operator' | 'admin';

export type R26AuthMethod = 'api_key' | 'bearer_token' | 'session_cookie';

export type R26AuthenticatedPrincipal = {
  readonly tenantId: string;
  readonly actorId: string;
  readonly roles: readonly R26Role[];
  readonly authMethod: R26AuthMethod;
  readonly apiKeyId?: string;
};

export type R26ApiKeyRecord = {
  readonly id: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly keyHashSha256: string;
  readonly roles: readonly R26Role[];
  readonly expiresAt: Date;
  readonly revokedAt?: Date | null;
};

export type R26MembershipRecord = {
  readonly userId: string;
  readonly workspaceId: string;
  readonly roles: readonly R26Role[];
  readonly active: boolean;
};

export type R26ApiKeyLookupPort = {
  findActiveByHash: (keyHashSha256: string) => Promise<R26ApiKeyRecord | null>;
};

export type R26MembershipLookupPort = {
  findActiveMembership: (
    userId: string,
    workspaceId: string,
  ) => Promise<R26MembershipRecord | null>;
};

export type R26AuthRequestLike = {
  readonly headers: Record<string, string | string[] | undefined>;
  readonly params?: Record<string, string | undefined>;
  readonly body?: Record<string, unknown>;
};

export type R26AuthErrorEnvelope = {
  readonly code:
    | 'UNAUTHENTICATED'
    | 'TENANT_MISMATCH'
    | 'TENANT_HEADER_MISMATCH'
    | 'FORBIDDEN_ROLE';
  readonly message: string;
  readonly retryable: false;
  readonly cacheControl: 'no-store';
};

export const R26_API_KEY_LOOKUP_TOKEN = 'R26_API_KEY_LOOKUP_PORT';
export const R26_MEMBERSHIP_LOOKUP_TOKEN = 'R26_MEMBERSHIP_LOOKUP_PORT';

const ROLE_WEIGHT: Record<R26Role, number> = {
  viewer: 1,
  member: 2,
  operator: 3,
  admin: 4,
};

const SIGNED_TOKEN_PAYLOAD_SCHEMA = z.object({
  sub: z.string().min(1),
  workspaceId: z.string().min(1),
  roles: z.array(z.enum(['viewer', 'member', 'operator', 'admin'])).min(1),
  iss: z.string().min(1),
  aud: z.string().min(1),
  exp: z.number().int().positive(),
});

export type R26SignedTokenPayload = z.infer<typeof SIGNED_TOKEN_PAYLOAD_SCHEMA>;

export function hashApiKeySha256(rawApiKey: string): string {
  return createHash('sha256').update(rawApiKey.trim(), 'utf8').digest('hex');
}

export function signR26Token(
  payload: R26SignedTokenPayload,
  signingSecret: string,
): string {
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
    'utf8',
  ).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = createHmac('sha256', signingSecret)
    .update(signingInput, 'utf8')
    .digest('base64url');

  return `${signingInput}.${signature}`;
}

export function verifyR26Token(
  token: string,
  config: ValidatedR26ProdEnv,
  nowMs: number = Date.now(),
): R26SignedTokenPayload | null {
  const parts = token.trim().split('.');
  if (parts.length !== 3) {
    return null;
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  const signingInput = `${headerB64}.${payloadB64}`;

  const expectedSig = createHmac('sha256', config.signingSecret)
    .update(signingInput, 'utf8')
    .digest();
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(signatureB64, 'base64url');
  } catch {
    return null;
  }

  if (
    expectedSig.length !== actualSig.length ||
    !timingSafeEqual(expectedSig, actualSig)
  ) {
    return null;
  }

  try {
    const header = JSON.parse(
      Buffer.from(headerB64, 'base64url').toString('utf8'),
    ) as { alg?: string };
    if (header.alg !== 'HS256') {
      return null;
    }

    const decoded = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    ) as unknown;
    const parsed = SIGNED_TOKEN_PAYLOAD_SCHEMA.safeParse(decoded);
    if (!parsed.success) {
      return null;
    }

    const claims = parsed.data;
    if (claims.iss !== config.issuer || claims.aud !== config.audience) {
      return null;
    }
    if (claims.exp * 1000 <= nowMs) {
      return null;
    }

    return claims;
  } catch {
    return null;
  }
}

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      if (Array.isArray(value)) {
        return value[0]?.trim();
      }
      return value?.trim();
    }
  }
  return undefined;
}

function extractSessionCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) {
    return null;
  }
  const segments = cookieHeader.split(';');
  for (const segment of segments) {
    const idx = segment.indexOf('=');
    if (idx === -1) {
      continue;
    }
    const key = segment.slice(0, idx).trim();
    const val = segment.slice(idx + 1).trim();
    if (key === 'r26_session' && val.length > 0) {
      return val;
    }
  }
  return null;
}

function makeErrorEnvelope(
  code: R26AuthErrorEnvelope['code'],
  message: string,
): R26AuthErrorEnvelope {
  return {
    code,
    message,
    retryable: false,
    cacheControl: 'no-store',
  };
}

@Injectable()
export class R26ProdAuthGuard {
  constructor(
    @Inject(R26ProdEnvService)
    private readonly envService: R26ProdEnvService,
    @Optional()
    @Inject(R26_API_KEY_LOOKUP_TOKEN)
    private readonly apiKeyLookup?: R26ApiKeyLookupPort,
    @Optional()
    @Inject(R26_MEMBERSHIP_LOOKUP_TOKEN)
    private readonly membershipLookup?: R26MembershipLookupPort,
  ) {}

  public async authenticateRequest(
    request: R26AuthRequestLike,
    options?: {
      readonly requiredRole?: R26Role;
      readonly expectedTenantId?: string;
      readonly nowMs?: number;
    },
  ): Promise<R26AuthenticatedPrincipal> {
    const nowMs = options?.nowMs ?? Date.now();
    const config = this.envService.getValidatedConfig();

    const authHeader = readHeader(request.headers, 'authorization');
    const apiKeyHeader = readHeader(request.headers, 'x-api-key');
    const sessionCookie = extractSessionCookie(
      readHeader(request.headers, 'cookie'),
    );

    let principal: R26AuthenticatedPrincipal | null = null;

    if (apiKeyHeader && apiKeyHeader.length > 0) {
      principal = await this.resolveApiKeyPrincipal(apiKeyHeader, nowMs);
    } else if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      const token = authHeader.slice(7).trim();
      principal = await this.resolveSignedTokenPrincipal(
        token,
        'bearer_token',
        config,
        nowMs,
      );
    } else if (sessionCookie) {
      principal = await this.resolveSignedTokenPrincipal(
        sessionCookie,
        'session_cookie',
        config,
        nowMs,
      );
    }

    if (!principal) {
      throw new UnauthorizedException(
        makeErrorEnvelope(
          'UNAUTHENTICATED',
          'Valid API key, signed Bearer token, or verified session cookie is required',
        ),
      );
    }

    // Never trust raw x-tenant-id for identity; fail closed if caller supplies a mismatched header
    const declaredTenantHeader = readHeader(request.headers, 'x-tenant-id');
    if (
      declaredTenantHeader &&
      declaredTenantHeader.length > 0 &&
      declaredTenantHeader !== principal.tenantId
    ) {
      throw new ForbiddenException(
        makeErrorEnvelope(
          'TENANT_HEADER_MISMATCH',
          'Header x-tenant-id does not match authenticated workspace tenant',
        ),
      );
    }

    const targetTenantId =
      options?.expectedTenantId ??
      (typeof request.body?.tenantId === 'string'
        ? request.body.tenantId.trim()
        : undefined);
    if (
      targetTenantId &&
      targetTenantId.length > 0 &&
      targetTenantId !== principal.tenantId
    ) {
      throw new ForbiddenException(
        makeErrorEnvelope(
          'TENANT_MISMATCH',
          'Cross-tenant access denied for authenticated principal',
        ),
      );
    }

    if (principal.roles.length === 0) {
      throw new ForbiddenException(
        makeErrorEnvelope(
          'FORBIDDEN_ROLE',
          'Principal has no assigned workspace roles',
        ),
      );
    }

    if (options?.requiredRole) {
      const minWeight = ROLE_WEIGHT[options.requiredRole];
      const maxRoleWeight = Math.max(
        ...principal.roles.map((role) => ROLE_WEIGHT[role]),
      );
      if (maxRoleWeight < minWeight) {
        throw new ForbiddenException(
          makeErrorEnvelope(
            'FORBIDDEN_ROLE',
            `Role "${options.requiredRole}" or higher is required`,
          ),
        );
      }
    }

    return principal;
  }

  private async resolveApiKeyPrincipal(
    rawApiKey: string,
    nowMs: number,
  ): Promise<R26AuthenticatedPrincipal | null> {
    if (!this.apiKeyLookup) {
      return null;
    }
    const keyHash = hashApiKeySha256(rawApiKey);
    const record = await this.apiKeyLookup.findActiveByHash(keyHash);
    if (!record) {
      return null;
    }
    if (record.revokedAt) {
      return null;
    }
    if (record.expiresAt.getTime() <= nowMs) {
      return null;
    }
    return {
      tenantId: record.workspaceId,
      actorId: `api_key:${record.id}`,
      roles: record.roles,
      authMethod: 'api_key',
      apiKeyId: record.id,
    };
  }

  private async resolveSignedTokenPrincipal(
    token: string,
    method: 'bearer_token' | 'session_cookie',
    config: ValidatedR26ProdEnv,
    nowMs: number,
  ): Promise<R26AuthenticatedPrincipal | null> {
    const claims = verifyR26Token(token, config, nowMs);
    if (!claims) {
      return null;
    }

    if (!this.membershipLookup) {
      return null;
    }

    const membership = await this.membershipLookup.findActiveMembership(
      claims.sub,
      claims.workspaceId,
    );
    if (!membership || !membership.active) {
      return null;
    }

    return {
      tenantId: membership.workspaceId,
      actorId: membership.userId,
      roles: membership.roles,
      authMethod: method,
    };
  }
}
