import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { HttpException, HttpStatus } from '@nestjs/common';

export interface R26CloudEvent<TData = Record<string, unknown>> {
  specversion: '1.0';
  id: string;
  source: string;
  type: string;
  subject: string;
  time: string;
  datacontenttype: 'application/json';
  data: TData;
}

export interface R26Ses2FallbackEnvelope {
  code: 'OWN16_PROVIDER_UNAVAILABLE';
  retryable: true;
  degraded_fallback_used: true;
  correlation_id: string;
  reason: string;
  latency_ms: number;
}

export interface R26EncryptedEnvelope {
  algorithm: 'aes-256-gcm';
  ivHex: string;
  authTagHex: string;
  ciphertextHex: string;
}

/**
 * Canonical JSON serialization with recursively sorted keys for deterministic SHA-256 checksums.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

/**
 * Cryptographic SHA-256 audit checksum over canonical JSON + optional previous chain digest.
 */
export function computeSha256AuditChecksum(
  payload: unknown,
  previousChecksum = 'GENESIS',
): string {
  return createHash('sha256')
    .update(`${previousChecksum}|${canonicalJson(payload)}`)
    .digest('hex');
}

/**
 * Compute HMAC-SHA256 hex digest using a server secret.
 */
export function computeHmacSha256(secret: string, message: string): string {
  return createHmac('sha256', secret).update(message).digest('hex');
}

/**
 * Constant-time HMAC-SHA256 verification.
 */
export function verifyHmacSha256(
  secret: string,
  message: string,
  expectedHex: string,
): boolean {
  if (!/^[a-f0-9]{64}$/i.test(expectedHex)) {
    return false;
  }
  const actual = Buffer.from(computeHmacSha256(secret, message), 'hex');
  const expected = Buffer.from(expectedHex.toLowerCase(), 'hex');
  if (actual.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(actual, expected);
}

/**
 * Derive a 32-byte AES-256 key from a server secret using SHA-256.
 */
function deriveAes256Key(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

/**
 * Authenticated AES-256-GCM encryption for sensitive payload fields.
 */
export function encryptAes256Gcm(
  secret: string,
  plaintext: string,
): R26EncryptedEnvelope {
  const key = deriveAes256Key(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return {
    algorithm: 'aes-256-gcm',
    ivHex: iv.toString('hex'),
    authTagHex: authTag.toString('hex'),
    ciphertextHex: encrypted.toString('hex'),
  };
}

/**
 * Authenticated AES-256-GCM decryption. Throws on tampered ciphertext/authTag.
 */
export function decryptAes256Gcm(
  secret: string,
  envelope: R26EncryptedEnvelope,
): string {
  const key = deriveAes256Key(secret);
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(envelope.ivHex, 'hex'),
  );
  decipher.setAuthTag(Buffer.from(envelope.authTagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertextHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

/**
 * Kahn's algorithm topological sort & cycle detector for DAG policies/rules.
 */
export function validateDagAcyclic(
  nodes: readonly string[],
  edges: readonly { from: string; to: string }[],
):
  | { valid: true; topologicalOrder: string[] }
  | { valid: false; cycleNodes: string[] } {
  const nodeSet = new Set(nodes);
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const node of nodeSet) {
    inDegree.set(node, 0);
    adjacency.set(node, []);
  }

  for (const edge of edges) {
    if (!nodeSet.has(edge.from)) {
      nodeSet.add(edge.from);
      inDegree.set(edge.from, 0);
      adjacency.set(edge.from, []);
    }
    if (!nodeSet.has(edge.to)) {
      nodeSet.add(edge.to);
      inDegree.set(edge.to, 0);
      adjacency.set(edge.to, []);
    }
    adjacency.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const [node, deg] of inDegree.entries()) {
    if (deg === 0) {
      queue.push(node);
    }
  }
  queue.sort();

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    order.push(current);
    for (const neighbor of adjacency.get(current) ?? []) {
      const nextDeg = (inDegree.get(neighbor) ?? 1) - 1;
      inDegree.set(neighbor, nextDeg);
      if (nextDeg === 0) {
        queue.push(neighbor);
      }
    }
  }

  if (order.length !== nodeSet.size) {
    const cycleNodes = Array.from(nodeSet)
      .filter((n) => !order.includes(n))
      .sort();
    return { valid: false, cycleNodes };
  }

  return { valid: true, topologicalOrder: order };
}

/**
 * Build a CloudEvents 1.0 envelope.
 */
export function buildCloudEvent<TData = Record<string, unknown>>(params: {
  eventType: string;
  source: string;
  subject: string;
  data: TData;
}): R26CloudEvent<TData> {
  return {
    specversion: '1.0',
    id: randomUUID(),
    source: params.source,
    type: params.eventType,
    subject: params.subject,
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    data: params.data,
  };
}

/**
 * Format an array of Server-Sent Events frames (`text/event-stream`).
 */
export function formatSseStream(
  frames: readonly { id: string; event: string; data: unknown }[],
): string {
  return frames
    .map(
      (frame) =>
        `id: ${frame.id}\nevent: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`,
    )
    .join('');
}

/**
 * Build a [SES-2] deterministic degraded-fallback error envelope.
 */
export function buildSes2FallbackEnvelope(
  reason: string,
  startedAtMs: number,
  correlationId?: string,
): R26Ses2FallbackEnvelope {
  return {
    code: 'OWN16_PROVIDER_UNAVAILABLE',
    retryable: true,
    degraded_fallback_used: true,
    correlation_id: correlationId ?? randomUUID(),
    reason,
    latency_ms: Math.max(
      0.01,
      Number((performance.now() - startedAtMs).toFixed(3)),
    ),
  };
}

interface TenantCircuitState {
  consecutiveFailures: number;
  openedAtMs: number | null;
}

interface TenantBucketState {
  tokens: number;
  lastRefillMs: number;
}

/**
 * Per-tenant resilience controller:
 * - Isolated per-tenant degraded-mode set
 * - [SES-2] Circuit breaker (5 failures -> OPEN for 30s)
 * - Adaptive token-bucket rate limiter (429 Too Many Requests)
 * Note: This holds strictly transient per-pod circuit/rate-limit telemetry, never domain records.
 */
export class R26TenantResilienceGuard {
  private readonly degradedTenants = new Set<string>();
  private readonly circuits = new Map<string, TenantCircuitState>();
  private readonly buckets = new Map<string, TenantBucketState>();

  constructor(
    private readonly failureThreshold = 5,
    private readonly openWindowMs = 30_000,
    private readonly bucketCapacity = 120,
    private readonly refillPerSecond = 20,
  ) {}

  public setTenantDegraded(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  public isTenantDegraded(tenantId: string, nowMs = Date.now()): boolean {
    if (this.degradedTenants.has(tenantId)) {
      return true;
    }
    const circuit = this.circuits.get(tenantId);
    if (!circuit || circuit.openedAtMs === null) {
      return false;
    }
    if (nowMs - circuit.openedAtMs >= this.openWindowMs) {
      circuit.openedAtMs = null;
      circuit.consecutiveFailures = 0;
      return false;
    }
    return true;
  }

  public recordFailure(tenantId: string, nowMs = Date.now()): boolean {
    const state = this.circuits.get(tenantId) ?? {
      consecutiveFailures: 0,
      openedAtMs: null,
    };
    state.consecutiveFailures += 1;
    if (state.consecutiveFailures >= this.failureThreshold) {
      state.openedAtMs = nowMs;
    }
    this.circuits.set(tenantId, state);
    return state.openedAtMs !== null;
  }

  public recordSuccess(tenantId: string): void {
    this.circuits.set(tenantId, {
      consecutiveFailures: 0,
      openedAtMs: null,
    });
  }

  public assertRateLimit(tenantId: string, cost = 1, nowMs = Date.now()): void {
    const existing = this.buckets.get(tenantId) ?? {
      tokens: this.bucketCapacity,
      lastRefillMs: nowMs,
    };
    const elapsedSec = Math.max(0, (nowMs - existing.lastRefillMs) / 1000);
    const refilled = Math.min(
      this.bucketCapacity,
      existing.tokens + elapsedSec * this.refillPerSecond,
    );
    if (refilled < cost) {
      this.buckets.set(tenantId, { tokens: refilled, lastRefillMs: nowMs });
      throw new HttpException(
        {
          code: 'RATE_LIMITED',
          message: 'Per-tenant adaptive token bucket exhausted',
          retryAfterSec: Math.ceil((cost - refilled) / this.refillPerSecond),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.buckets.set(tenantId, {
      tokens: refilled - cost,
      lastRefillMs: nowMs,
    });
  }
}

const VOLATILE_IDEMPOTENCY_KEYS = new Set<string>([
  'measuredLatencyMs',
  'latencyMs',
  'durationMs',
  'computedAt',
  'ingestedAt',
  'createdAt',
  'updatedAt',
  'timestamp',
  'issuedAt',
  'mintedAt',
  'rotatedAt',
  'syncedAt',
  'evaluatedAt',
  'recordedAt',
  'lastSyncedAt',
  'capturedAt',
  'executedAt',
  'expiresAt',
  'cloudEvent',
  'eventId',
  'ivHex',
  'iv',
  'authTagHex',
  'authTag',
  'ciphertextHex',
  'ciphertext',
  'encryptedPayload',
  'encryptedSecret',
  'encryptedBlob',
  'encryptedTokens',
  'sealedEnvelope',
  'encryptedEnvelope',
  'cipherEnvelope',
  'secretHash',
  'apiKeyHash',
  'keyHashSha256',
  'sessionTokenHash',
  'csrfTokenHash',
  'tokenHash',
  'nonce',
  'correlationId',
  'traceId',
  'sessionId',
  'tokenId',
  'grantId',
  'keyId',
  'benchmarkId',
  'snapshotId',
  'outboxId',
  'nextPollAtIso',
  'outboxSequence',
  'expiresAtIso',
  'keyPrefix',
  'apiKeyHashSha256',
  'serverLatencyMs',
  'latencySamples',
  'p95LatencyMs',
  'prefsSealed',
  'sessionFingerprintSha256',
  'bootstrapAttestationHmac',
]);

export function normalizeForIdempotencyChecksum(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeForIdempotencyChecksum(item));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const normalized: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (VOLATILE_IDEMPOTENCY_KEYS.has(key)) {
        continue;
      }
      normalized[key] = normalizeForIdempotencyChecksum(record[key]);
    }
    return normalized;
  }
  return value;
}
