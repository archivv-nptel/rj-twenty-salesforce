import { BadRequestException, HttpException } from '@nestjs/common';
import { consumeR26Tokens } from 'src/engine/core-modules/r26-prod/security/r26-resilience.service';

import {
  buildCloudEvent,
  computeHmacSha256,
  computeSha256AuditChecksum,
  decryptAes256Gcm,
  encryptAes256Gcm,
  formatSseStream,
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

  it('caps refill, rejects invalid cost and reports exhaustion as 429', () => {
    expect(consumeR26Tokens({ tokens: 2, elapsed: -1 }, 1)).toBe(1);
    expect(consumeR26Tokens({ tokens: 0, elapsed: 0.5 }, 1)).toBe(9);
    expect(consumeR26Tokens({ tokens: 120, elapsed: 30 }, 120)).toBe(0);
    for (const cost of [-1, 0, NaN, 121]) {
      expect(() => consumeR26Tokens({ tokens: 2, elapsed: 0 }, cost)).toThrow(
        BadRequestException,
      );
    }
    expect(() => consumeR26Tokens({ tokens: 0, elapsed: 0 }, 1)).toThrow(
      HttpException,
    );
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
