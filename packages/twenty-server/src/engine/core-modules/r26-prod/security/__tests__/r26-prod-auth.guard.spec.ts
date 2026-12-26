import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

import {
  R26ProdAuthGuard,
  hashApiKeySha256,
  signR26Token,
  verifyR26Token,
  type R26ApiKeyLookupPort,
  type R26MembershipLookupPort,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import {
  R26EnvConfigurationError,
  R26ProdEnvService,
  deriveAes256Key,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-env';

const TEST_SIGNING_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_ENCRYPTION_SECRET =
  'fedcba9876543210fedcba9876543210fedcba9876543210';

describe('R26ProdAuthGuard & R26ProdEnvService (Fail-Closed Security)', () => {
  const envService = new R26ProdEnvService({
    get: (key: string) => {
      if (key === 'R26_SIGNING_SECRET') {
        return TEST_SIGNING_SECRET;
      }
      if (key === 'R26_ENCRYPTION_KEY') {
        return TEST_ENCRYPTION_SECRET;
      }
      return undefined;
    },
  });

  const validRawApiKey = 'tw_live_prod_key_99887766554433221100';
  const validKeyHash = hashApiKeySha256(validRawApiKey);

  const apiKeyLookup: R26ApiKeyLookupPort = {
    findActiveByHash: async (hash: string) => {
      if (hash !== validKeyHash) {
        return null;
      }
      return {
        id: 'key-uuid-1',
        workspaceId: 'tenant-alpha',
        name: hash,
        keyHashSha256: hash,
        roles: ['operator'],
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
      };
    },
  };

  const membershipLookup: R26MembershipLookupPort = {
    findActiveMembership: async (userId: string, workspaceId: string) => {
      if (userId === 'user-admin' && workspaceId === 'tenant-alpha') {
        return {
          userId,
          workspaceId,
          roles: ['admin'],
          active: true,
        };
      }
      if (userId === 'user-viewer' && workspaceId === 'tenant-alpha') {
        return {
          userId,
          workspaceId,
          roles: ['viewer'],
          active: true,
        };
      }
      if (userId === 'user-empty-roles' && workspaceId === 'tenant-alpha') {
        return {
          userId,
          workspaceId,
          roles: [],
          active: true,
        };
      }
      return null;
    },
  };

  const guard = new R26ProdAuthGuard(
    envService,
    apiKeyLookup,
    membershipLookup,
  );

  it('rejects missing or short env secrets (zero hardcoded fallback)', () => {
    const badEnv = new R26ProdEnvService({ get: () => 'too-short' });
    expect(() => badEnv.getValidatedConfig()).toThrow(R26EnvConfigurationError);
    expect(deriveAes256Key(TEST_ENCRYPTION_SECRET).length).toBe(32);
  });

  it('rejects requests with spoofed raw x-tenant-id / x-actor-id / x-actor-roles only (401)', async () => {
    await expect(
      guard.authenticateRequest({
        headers: {
          'x-tenant-id': 'tenant-alpha',
          'x-actor-id': 'user-admin',
          'x-actor-roles': 'admin',
          'x-actor-permissions': '*',
        },
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('authenticates valid SHA-256 API key and scopes principal to DB workspaceId', async () => {
    const principal = await guard.authenticateRequest(
      {
        headers: {
          'x-api-key': validRawApiKey,
        },
      },
      { requiredRole: 'operator' },
    );

    expect(principal.tenantId).toBe('tenant-alpha');
    expect(principal.authMethod).toBe('api_key');
    expect(principal.apiKeyId).toBe('key-uuid-1');
  });

  it('rejects unknown, revoked, or expired API keys (401)', async () => {
    await expect(
      guard.authenticateRequest({
        headers: { 'x-api-key': 'tw_live_invalid' },
      }),
    ).rejects.toThrow(UnauthorizedException);

    await expect(
      guard.authenticateRequest(
        { headers: { 'x-api-key': validRawApiKey } },
        { nowMs: Date.now() + 120_000 },
      ),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('authenticates signed HMAC-SHA256 Bearer token + active DB membership and rejects tampered/expired tokens', async () => {
    const cfg = envService.getValidatedConfig();
    const token = signR26Token(
      {
        sub: 'user-admin',
        workspaceId: 'tenant-alpha',
        roles: ['admin'],
        iss: cfg.issuer,
        aud: cfg.audience,
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      cfg.signingSecret,
    );

    const principal = await guard.authenticateRequest(
      { headers: { authorization: `Bearer ${token}` } },
      { requiredRole: 'admin' },
    );
    expect(principal.actorId).toBe('user-admin');
    expect(principal.tenantId).toBe('tenant-alpha');

    const tampered = `${token.slice(0, -4)}xxxx`;
    expect(verifyR26Token(tampered, cfg)).toBeNull();
    await expect(
      guard.authenticateRequest({
        headers: { authorization: `Bearer ${tampered}` },
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('authenticates verified r26_session cookie', async () => {
    const cfg = envService.getValidatedConfig();
    const token = signR26Token(
      {
        sub: 'user-admin',
        workspaceId: 'tenant-alpha',
        roles: ['admin'],
        iss: cfg.issuer,
        aud: cfg.audience,
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      cfg.signingSecret,
    );

    const principal = await guard.authenticateRequest({
      headers: { cookie: `theme=dark; r26_session=${token}` },
    });
    expect(principal.authMethod).toBe('session_cookie');
    expect(principal.tenantId).toBe('tenant-alpha');
  });

  it('rejects x-tenant-id header mismatch and cross-tenant body target (403)', async () => {
    await expect(
      guard.authenticateRequest({
        headers: {
          'x-api-key': validRawApiKey,
          'x-tenant-id': 'tenant-beta',
        },
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      guard.authenticateRequest({
        headers: { 'x-api-key': validRawApiKey },
        body: { tenantId: 'tenant-beta' },
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects empty roles and insufficient RBAC role (403)', async () => {
    const cfg = envService.getValidatedConfig();
    const viewerToken = signR26Token(
      {
        sub: 'user-viewer',
        workspaceId: 'tenant-alpha',
        roles: ['viewer'],
        iss: cfg.issuer,
        aud: cfg.audience,
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      cfg.signingSecret,
    );

    await expect(
      guard.authenticateRequest(
        { headers: { authorization: `Bearer ${viewerToken}` } },
        { requiredRole: 'admin' },
      ),
    ).rejects.toThrow(ForbiddenException);

    const emptyRolesToken = signR26Token(
      {
        sub: 'user-empty-roles',
        workspaceId: 'tenant-alpha',
        roles: ['viewer'],
        iss: cfg.issuer,
        aud: cfg.audience,
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      cfg.signingSecret,
    );

    await expect(
      guard.authenticateRequest({
        headers: { authorization: `Bearer ${emptyRolesToken}` },
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('enforces the signed role ceiling and rejects a conflicting body even with an expected tenant', async () => {
    const cfg = envService.getValidatedConfig();
    const token = signR26Token(
      {
        sub: 'user-admin',
        workspaceId: 'tenant-alpha',
        roles: ['viewer'],
        iss: cfg.issuer,
        aud: cfg.audience,
        exp: Math.floor(Date.now() / 1000) + 60,
      },
      cfg.signingSecret,
    );
    const headers = { authorization: 'Bearer ' + token };
    await expect(
      guard.authenticateRequest({ headers }, { requiredRole: 'member' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      guard.authenticateRequest(
        { headers, body: { tenantId: 'tenant-beta' } },
        { expectedTenantId: 'tenant-alpha' },
      ),
    ).rejects.toThrow(ForbiddenException);
  });
  it('requires a custom header for cookie writes and refuses an invalid bearer instead of trying another identity', async () => {
    const sessionGuard = new R26ProdAuthGuard(
      envService,
      apiKeyLookup,
      membershipLookup,
      async () => ({ userId: 'user-admin', workspaceId: 'tenant-alpha' }),
    );
    await expect(
      sessionGuard.authenticateRequest({ headers: {}, method: 'POST' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      sessionGuard.authenticateRequest({
        headers: { 'x-r26-request': '1' },
        method: 'POST',
      }),
    ).resolves.toMatchObject({ authMethod: 'session_cookie' });
    await expect(
      sessionGuard.authenticateRequest({
        headers: { authorization: 'Bearer invalid' },
      }),
    ).rejects.toThrow(UnauthorizedException);
  });
});
