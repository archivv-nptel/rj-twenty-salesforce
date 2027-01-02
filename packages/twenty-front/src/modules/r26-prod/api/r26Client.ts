import { t } from '@lingui/core/macro';
import R26_ENDPOINTS from './r26Endpoints.json';
export { R26_ENDPOINTS };
export type R26FeatureKey = keyof typeof R26_ENDPOINTS;
export interface R26StateRecord {
  readonly id: string;
  readonly featureKey?: R26FeatureKey;
  readonly status: string;
  readonly version: number;
  readonly auditChecksum: string;
  readonly payload: Record<string, unknown>;
  readonly degradedMode?: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface R26ClientOptions {
  readonly baseUrl?: string;
  readonly authToken?: string;
  readonly apiKey?: string;
  readonly useAlias?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
}

export interface R26ListResponse {
  readonly items: readonly R26StateRecord[];
  readonly degradedMode: boolean;
  readonly total: number;
}

export interface R26DeleteResponse {
  readonly id: string;
  readonly deleted: boolean;
}

export interface R26DegradedModeResponse {
  readonly degradedMode: boolean;
  readonly reason?: string;
  readonly updatedAt?: string;
}

interface R26SseEventFrame {
  readonly event?: string;
  readonly id?: string;
  readonly data: string;
}

export interface R26SseSnapshot {
  readonly status: number;
  readonly fetchedAt: string;
  readonly raw: string;
  readonly events: readonly R26SseEventFrame[];
}

export class R26ApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly details?: unknown;

  public constructor(
    message: string,
    status: number,
    code?: string,
    details?: unknown,
  ) {
    super(message);
    this.name = 'R26ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const resolveEndpointPath = (
  featureKey: R26FeatureKey,
  useAlias?: boolean,
): string =>
  useAlias
    ? R26_ENDPOINTS[featureKey].alias
    : R26_ENDPOINTS[featureKey].primary;

const resolveUrl = (path: string, baseUrl?: string): string => {
  if (!baseUrl) {
    return path;
  }
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  return `${normalizedBase}${path}`;
};

const resolveFetch = (options?: R26ClientOptions): typeof fetch => {
  if (options?.fetchImpl) {
    return options.fetchImpl;
  }
  return globalThis.fetch.bind(globalThis);
};

/**
 * Builds request headers strictly without spoofable identity/RBAC headers
 * (`x-tenant-id`, `x-actor-id`, `x-actor-roles`, `x-actor-permissions`).
 */
const buildSafeHeaders = (params: {
  readonly authToken?: string;
  readonly apiKey?: string;
  readonly includeJsonContentType?: boolean;
  readonly idempotencyKey?: string;
  readonly accept?: string;
}): Record<string, string> => {
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store',
    'X-R26-Request': '1',
  };

  if (params.includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }

  if (params.accept) {
    headers['Accept'] = params.accept;
  }

  const trimmedToken = params.authToken?.trim();
  if (trimmedToken) {
    headers['Authorization'] = `Bearer ${trimmedToken}`;
  }

  const trimmedApiKey = params.apiKey?.trim();
  if (trimmedApiKey) {
    headers['x-api-key'] = trimmedApiKey;
  }

  const trimmedIdempotencyKey = params.idempotencyKey?.trim();
  if (trimmedIdempotencyKey) {
    headers['Idempotency-Key'] = trimmedIdempotencyKey;
  }

  return headers;
};

const parseResponseBody = async (response: Response): Promise<unknown> => {
  if (response.status === 204) {
    return undefined;
  }

  if (typeof response.text === 'function') {
    const rawText = await response.text();
    if (!rawText || rawText.trim().length === 0) {
      return undefined;
    }
    try {
      return JSON.parse(rawText) as unknown;
    } catch {
      return { message: rawText };
    }
  }

  if (typeof response.json === 'function') {
    return (await response.json()) as unknown;
  }

  return undefined;
};

const extractErrorMessage = (
  body: unknown,
  fallbackStatus: number,
  statusText?: string,
): { readonly message: string; readonly code?: string } => {
  if (isRecord(body)) {
    const messageCandidate =
      typeof body.message === 'string'
        ? body.message
        : typeof body.error === 'string'
          ? body.error
          : undefined;
    const codeCandidate = typeof body.code === 'string' ? body.code : undefined;

    if (messageCandidate) {
      return { message: messageCandidate, code: codeCandidate };
    }
  }

  const suffix = statusText ? ` ${statusText}` : '';
  return { message: t`Request failed with HTTP ${fallbackStatus}${suffix}` };
};

const normalizeRecord = (
  raw: unknown,
  featureKey: R26FeatureKey,
): R26StateRecord => {
  if (!isRecord(raw)) {
    throw new R26ApiError(t`Malformed record returned by server`, 500);
  }

  if (
    typeof raw.id !== 'string' ||
    !raw.id ||
    typeof raw.status !== 'string' ||
    typeof raw.version !== 'number' ||
    !Number.isSafeInteger(raw.version) ||
    raw.version < 1 ||
    typeof raw.auditChecksum !== 'string' ||
    (!isRecord(raw.payload) && !isRecord(raw.payloadJson)) ||
    (raw.featureKey !== undefined && raw.featureKey !== featureKey)
  ) {
    throw new R26ApiError(t`Invalid state record`, 502);
  }
  const id = typeof raw.id === 'string' ? raw.id : String(raw.id ?? '');
  const status = typeof raw.status === 'string' ? raw.status : 'UNKNOWN';
  const version =
    typeof raw.version === 'number' && Number.isFinite(raw.version)
      ? raw.version
      : 1;
  const auditChecksum =
    typeof raw.auditChecksum === 'string' ? raw.auditChecksum : '';
  const payload = isRecord(raw.payload)
    ? raw.payload
    : isRecord(raw.payloadJson)
      ? raw.payloadJson
      : {};

  return {
    id,
    featureKey:
      typeof raw.featureKey === 'string'
        ? (raw.featureKey as R26FeatureKey)
        : featureKey,
    status,
    version,
    auditChecksum,
    payload,
    degradedMode:
      typeof raw.degradedMode === 'boolean' ? raw.degradedMode : undefined,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
  };
};

const unwrapRecordEnvelope = (
  body: unknown,
  featureKey: R26FeatureKey,
): R26StateRecord => {
  if (isRecord(body)) {
    if (isRecord(body.record)) {
      return normalizeRecord(body.record, featureKey);
    }
    if (isRecord(body.item)) {
      return normalizeRecord(body.item, featureKey);
    }
    if (isRecord(body.data)) {
      return normalizeRecord(body.data, featureKey);
    }
  }
  return normalizeRecord(body, featureKey);
};

const parseSseFrames = (raw: string): readonly R26SseEventFrame[] => {
  const blocks = raw
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);

  const frames: R26SseEventFrame[] = [];

  for (const block of blocks) {
    let eventName: string | undefined;
    let id: string | undefined;
    const dataLines: string[] = [];

    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(':')) {
        continue;
      }
      if (line.startsWith('event:')) {
        eventName = line.slice('event:'.length).trim();
      } else if (line.startsWith('id:')) {
        id = line.slice('id:'.length).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trim());
      }
    }

    if (dataLines.length > 0 || eventName !== undefined || id !== undefined) {
      frames.push({
        event: eventName,
        id,
        data: dataLines.join('\n'),
      });
    }
  }

  return frames;
};

export const listR26Records = async (
  featureKey: R26FeatureKey,
  options?: R26ClientOptions,
): Promise<R26ListResponse> => {
  const fetchFn = resolveFetch(options);
  const url = resolveUrl(
    resolveEndpointPath(featureKey, options?.useAlias),
    options?.baseUrl,
  );

  const response = await fetchFn(url, {
    method: 'GET',
    signal: options?.signal,
    credentials: 'include',
    headers: buildSafeHeaders({
      authToken: options?.authToken,
      apiKey: options?.apiKey,
      includeJsonContentType: true,
    }),
  });

  const body = await parseResponseBody(response);
  if (!response.ok) {
    const { message, code } = extractErrorMessage(
      body,
      response.status,
      response.statusText,
    );
    throw new R26ApiError(message, response.status, code, body);
  }

  if (Array.isArray(body)) {
    const items = body.map((entry) => normalizeRecord(entry, featureKey));
    return {
      items,
      degradedMode: items.some((item) => item.degradedMode === true),
      total: items.length,
    };
  }

  if (isRecord(body)) {
    const rawItems = Array.isArray(body.items)
      ? body.items
      : Array.isArray(body.records)
        ? body.records
        : Array.isArray(body.data)
          ? body.data
          : undefined;
    if (!rawItems) {
      throw new R26ApiError(t`Invalid list response`, 502);
    }
    const items = rawItems.map((entry) => normalizeRecord(entry, featureKey));
    const degradedMode =
      typeof body.degradedMode === 'boolean'
        ? body.degradedMode
        : items.some((item) => item.degradedMode === true);
    const total =
      typeof body.total === 'number' && Number.isFinite(body.total)
        ? body.total
        : items.length;

    return { items, degradedMode, total };
  }

  throw new R26ApiError(t`Invalid list response`, 502);
};

const submitR26Record = async (
  featureKey: R26FeatureKey,
  payload: Record<string, unknown>,
  idempotencyKey: string,
  options?: R26ClientOptions,
  suffix: string = '',
): Promise<R26StateRecord> => {
  const trimmedKey = idempotencyKey.trim();
  if (!trimmedKey) {
    throw new R26ApiError(
      t`Idempotency-Key is required for POST requests`,
      400,
    );
  }

  const fetchFn = resolveFetch(options);
  const url = resolveUrl(
    resolveEndpointPath(featureKey, options?.useAlias) + suffix,
    options?.baseUrl,
  );

  const response = await fetchFn(url, {
    method: 'POST',
    credentials: 'include',
    headers: buildSafeHeaders({
      authToken: options?.authToken,
      apiKey: options?.apiKey,
      includeJsonContentType: true,
      idempotencyKey: trimmedKey,
    }),
    body: JSON.stringify(payload),
  });

  const body = await parseResponseBody(response);
  if (!response.ok) {
    const { message, code } = extractErrorMessage(
      body,
      response.status,
      response.statusText,
    );
    throw new R26ApiError(message, response.status, code, body);
  }

  return unwrapRecordEnvelope(body, featureKey);
};

export const createR26Record = (
  featureKey: R26FeatureKey,
  payload: Record<string, unknown>,
  idempotencyKey: string,
  options?: R26ClientOptions,
) => submitR26Record(featureKey, payload, idempotencyKey, options);

export const importIntentEntry = (
  entryId: string,
  options?: R26ClientOptions,
) =>
  submitR26Record(
    'R26-F62',
    { entryId },
    'stream-' + entryId,
    options,
    '/stream/import',
  );

export const updateR26Record = async (
  featureKey: R26FeatureKey,
  recordId: string,
  payload: Record<string, unknown>,
  expectedVersion: number,
  options?: R26ClientOptions,
): Promise<R26StateRecord> => {
  const fetchFn = resolveFetch(options);
  const url = resolveUrl(
    `${resolveEndpointPath(featureKey, options?.useAlias)}/${encodeURIComponent(recordId)}`,
    options?.baseUrl,
  );

  const response = await fetchFn(url, {
    method: 'PATCH',
    credentials: 'include',
    headers: buildSafeHeaders({
      authToken: options?.authToken,
      apiKey: options?.apiKey,
      includeJsonContentType: true,
    }),
    body: JSON.stringify({
      ...payload,
      expectedVersion,
    }),
  });

  const body = await parseResponseBody(response);
  if (!response.ok) {
    const { message, code } = extractErrorMessage(
      body,
      response.status,
      response.statusText,
    );
    throw new R26ApiError(message, response.status, code, body);
  }

  return unwrapRecordEnvelope(body, featureKey);
};

export const deleteR26Record = async (
  featureKey: R26FeatureKey,
  recordId: string,
  options?: R26ClientOptions,
): Promise<R26DeleteResponse> => {
  const fetchFn = resolveFetch(options);
  const url = resolveUrl(
    `${resolveEndpointPath(featureKey, options?.useAlias)}/${encodeURIComponent(recordId)}`,
    options?.baseUrl,
  );

  const response = await fetchFn(url, {
    method: 'DELETE',
    credentials: 'include',
    headers: buildSafeHeaders({
      authToken: options?.authToken,
      apiKey: options?.apiKey,
      includeJsonContentType: true,
    }),
  });

  const body = await parseResponseBody(response);
  if (!response.ok) {
    const { message, code } = extractErrorMessage(
      body,
      response.status,
      response.statusText,
    );
    throw new R26ApiError(message, response.status, code, body);
  }

  if (
    isRecord(body) &&
    body.deleted === true &&
    (body.id === undefined || body.id === recordId)
  ) {
    return {
      id: typeof body.id === 'string' ? body.id : recordId,
      deleted: body.deleted,
    };
  }

  if (response.status === 204) {
    return { id: recordId, deleted: true };
  }
  throw new R26ApiError(t`Invalid delete response`, 502);
};

export const toggleR26DegradedMode = async (
  featureKey: R26FeatureKey,
  enabled: boolean,
  options?: R26ClientOptions & { readonly idempotencyKey?: string },
): Promise<R26DegradedModeResponse> => {
  const fetchFn = resolveFetch(options);
  const url = resolveUrl(
    `${resolveEndpointPath(featureKey, options?.useAlias)}/${['R26-F71', 'R26-F75', 'R26-F76', 'R26-F77', 'R26-F78', 'R26-F79', 'R26-F80'].includes(featureKey) ? 'degraded' : 'degraded-mode'}`,
    options?.baseUrl,
  );
  const idempotencyKey =
    options?.idempotencyKey?.trim() ||
    `degraded-${featureKey.toLowerCase()}-${enabled ? 'on' : 'off'}-${Date.now()}`;

  const response = await fetchFn(url, {
    method: 'POST',
    credentials: 'include',
    headers: buildSafeHeaders({
      authToken: options?.authToken,
      apiKey: options?.apiKey,
      includeJsonContentType: true,
      idempotencyKey,
    }),
    body: JSON.stringify({ degraded: enabled, enabled, degradedMode: enabled }),
  });

  const body = await parseResponseBody(response);
  if (!response.ok) {
    const { message, code } = extractErrorMessage(
      body,
      response.status,
      response.statusText,
    );
    throw new R26ApiError(message, response.status, code, body);
  }

  if (isRecord(body)) {
    const value = body.degradedMode ?? body.degraded ?? body.enabled;
    if (typeof value === 'boolean') {
      return { degradedMode: value };
    }
  }
  throw new R26ApiError(t`Invalid degradation response`, 502);
};

export const fetchR26SseSnapshot = async (
  featureKey: R26FeatureKey,
  recordId: string,
  options?: R26ClientOptions,
): Promise<R26SseSnapshot> => {
  if (!recordId.trim()) {
    throw new R26ApiError(t`Select a record before streaming`, 400);
  }
  const fetchFn = resolveFetch(options);
  const url = resolveUrl(
    `${resolveEndpointPath(featureKey, options?.useAlias)}/${encodeURIComponent(recordId)}/stream`,
    options?.baseUrl,
  );

  const response = await fetchFn(url, {
    method: 'GET',
    credentials: 'include',
    headers: buildSafeHeaders({
      authToken: options?.authToken,
      apiKey: options?.apiKey,
      accept: 'text/event-stream',
    }),
  });

  const rawText =
    typeof response.text === 'function' ? await response.text() : '';

  if (!response.ok) {
    let parsedBody: unknown = rawText ? { message: rawText } : undefined;
    if (rawText) {
      try {
        parsedBody = JSON.parse(rawText) as unknown;
      } catch {
        parsedBody = { message: rawText };
      }
    }
    const { message, code } = extractErrorMessage(
      parsedBody,
      response.status,
      response.statusText,
    );
    throw new R26ApiError(message, response.status, code, parsedBody);
  }

  return {
    status: response.status,
    fetchedAt: new Date().toISOString(),
    raw: rawText,
    events: parseSseFrames(rawText),
  };
};

export async function getDatedFxRate(
  key: {
    sourceCurrency: string;
    baseCurrency: string;
    fxRateDate: string;
    fxRateSource: 'ECB' | 'FED';
  },
  options: R26ClientOptions = {},
) {
  const path =
    resolveEndpointPath('R26-F47', options.useAlias) +
    '/rates?' +
    new URLSearchParams(key);
  const response = await resolveFetch(options)(
    resolveUrl(path, options.baseUrl),
    {
      credentials: 'include',
      headers: buildSafeHeaders(options),
      signal: options.signal,
      cache: 'no-store',
    },
  );
  const data = await parseResponseBody(response);
  if (
    !response.ok ||
    !data ||
    typeof data !== 'object' ||
    Object.entries(key).some(
      ([field, expected]) =>
        (data as Record<string, unknown>)[field] !== expected,
    ) ||
    !('lockedFxRate' in data) ||
    typeof data.lockedFxRate !== 'number' ||
    !Number.isFinite(data.lockedFxRate) ||
    data.lockedFxRate <= 0 ||
    data.lockedFxRate >= 1e12
  ) {
    throw new Error(t`Invalid dated FX quote`);
  }
  return data.lockedFxRate;
}

export async function fetchQuoteProducts(
  pricebookVersion: string,
  currency: string,
  options: R26ClientOptions,
) {
  const path =
    resolveEndpointPath('R26-F55', options.useAlias) +
    '/catalog?' +
    new URLSearchParams({ pricebookVersion, currency });
  const response = await resolveFetch(options)(
    resolveUrl(path, options.baseUrl),
    {
      method: 'GET',
      signal: options.signal,
      credentials: 'include',
      headers: buildSafeHeaders(options),
    },
  );
  const body = await parseResponseBody(response);
  if (!response.ok) {
    const error = extractErrorMessage(body, response.status);
    throw new R26ApiError(error.message, response.status, error.code, body);
  }
  if (
    !isRecord(body) ||
    body.pricebookVersion !== pricebookVersion ||
    body.currency !== currency ||
    !Array.isArray(body.products) ||
    !body.products.every(
      (entry: unknown) =>
        isRecord(entry) &&
        typeof entry.sku === 'string' &&
        typeof entry.productName === 'string' &&
        Array.isArray(entry.tiers),
    )
  ) {
    throw new R26ApiError(t`Invalid pricebook`, 502);
  }
  return body.products as Record<string, unknown>[];
}

export async function downloadApprovedQuote(
  id: string,
  options: R26ClientOptions = {},
) {
  const path =
    resolveEndpointPath('R26-F55', options.useAlias) +
    '/' +
    encodeURIComponent(id) +
    '/pdf';
  const response = await resolveFetch(options)(
    resolveUrl(path, options.baseUrl),
    {
      credentials: 'include',
      headers: buildSafeHeaders(options),
      cache: 'no-store',
      signal: options.signal,
    },
  );
  if (
    !response.ok ||
    response.headers.get('content-type')?.split(';')[0] !== 'application/pdf'
  ) {
    throw new Error(t`Approved quote download failed.`);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'quote-' + id + '.pdf';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
