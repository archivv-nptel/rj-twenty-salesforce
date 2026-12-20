import { HttpException, HttpStatus } from '@nestjs/common';

import {
  buildCloudEvent,
  computeHmacSha256,
  computeSha256AuditChecksum,
  decryptAes256Gcm,
  encryptAes256Gcm,
  formatSseStream,
  R26TenantResilienceGuard,
  validateDagAcyclic,
  verifyHmacSha256,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';

describe('R26 Layer 2 Crypto, DAG & Per-Tenant Resilience Primitives', () => {
  it('computes deterministic canonical SHA-256 checksums regardless of key order', () => {
    const a = computeSha256AuditChecksum({ b: 2, a: 1 });
    const b = computeSha256AuditChecksum({ a: 1, b: 2 });
    expect(a).toBe(b);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
  });

  it('signs and verifies HMAC-SHA256 in constant time and rejects tampered digests', () => {
    const secret = 'super-strong-test-secret-key-0123456789';
    const sig = computeHmacSha256(secret, 'payload-body');
    expect(verifyHmacSha256(secret, 'payload-body', sig)).toBe(true);
    expect(verifyHmacSha256(secret, 'tampered-body', sig)).toBe(false);
    expect(verifyHmacSha256(secret, 'payload-body', 'not-hex')).toBe(false);
  });

  it('encrypts and decrypts AES-256-GCM payloads and rejects tampered authTag', () => {
    const secret = 'aes-test-secret-0123456789abcdef0123456789';
    const env = encryptAes256Gcm(secret, 'confidential-email-body');
    expect(env.ciphertextHex).not.toContain('confidential');
    expect(decryptAes256Gcm(secret, env)).toBe('confidential-email-body');
    expect(() =>
      decryptAes256Gcm(secret, {
        ...env,
        authTagHex: '00'.repeat(16),
      }),
    ).toThrow();
  });

  it('validates acyclic DAGs via Kahn algorithm and detects cycles', () => {
    const ok = validateDagAcyclic(
      ['a', 'b', 'c'],
      [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' },
      ],
    );
    expect(ok).toEqual({ valid: true, topologicalOrder: ['a', 'b', 'c'] });

    const cyc = validateDagAcyclic(
      ['x', 'y'],
      [
        { from: 'x', to: 'y' },
        { from: 'y', to: 'x' },
      ],
    );
    expect(cyc).toEqual({ valid: false, cycleNodes: ['x', 'y'] });
  });

  it('enforces per-tenant circuit breaker (5 fails / 30s) and token-bucket rate limit (429)', () => {
    const guard = new R26TenantResilienceGuard(5, 30_000, 2, 1);
    const t0 = 1_000_000;
    for (let i = 0; i < 4; i += 1) {
      expect(guard.recordFailure('t1', t0)).toBe(false);
    }
    expect(guard.recordFailure('t1', t0)).toBe(true);
    expect(guard.isTenantDegraded('t1', t0 + 10_000)).toBe(true);
    expect(guard.isTenantDegraded('t2', t0 + 10_000)).toBe(false);
    expect(guard.isTenantDegraded('t1', t0 + 30_001)).toBe(false);

    guard.assertRateLimit('t2', 1, t0);
    guard.assertRateLimit('t2', 1, t0);
    try {
      guard.assertRateLimit('t2', 1, t0);
      throw new Error('Expected 429');
    } catch (err) {
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  });

  it('formats CloudEvents 1.0 and SSE text/event-stream frames', () => {
    const evt = buildCloudEvent({
      eventType: 'com.meridian.r26.test.v1',
      source: '/api/test',
      subject: 't1/1',
      data: { ok: true },
    });
    expect(evt.specversion).toBe('1.0');
    const sse = formatSseStream([
      { id: '1', event: 'state', data: { ok: true } },
    ]);
    expect(sse).toContain('id: 1\nevent: state\ndata: {"ok":true}\n\n');
  });
});
