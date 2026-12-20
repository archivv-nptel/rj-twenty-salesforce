export type R26Batch14FeatureKey =
  | 'R26-F66'
  | 'R26-F67'
  | 'R26-F68'
  | 'R26-F69'
  | 'R26-F70';

export interface R26Batch14EndpointConfig {
  readonly primary: string;
  readonly alias: string;
}

export const R26_BATCH14_ENDPOINTS: Readonly<
  Record<R26Batch14FeatureKey, R26Batch14EndpointConfig>
> = {
  'R26-F66': {
    primary:
      '/api/v2/rj_twenty_salesforce/partner-channel-prm-deal-registration-portal',
    alias: '/api/v2/r26/f66/partner-prm-deal-reg',
  },
  'R26-F67': {
    primary:
      '/api/v2/rj_twenty_salesforce/customer-success-renewal-playbooks-health-timeline',
    alias: '/api/v2/r26/f67/cs-renewal-playbooks',
  },
  'R26-F68': {
    primary:
      '/api/v2/rj_twenty_salesforce/real-time-fuzzy-deduplication-golden-record-merge',
    alias: '/api/v2/r26/f68/fuzzy-dedupe-merge',
  },
  'R26-F69': {
    primary:
      '/api/v2/rj_twenty_salesforce/bidirectional-warehouse-reverse-etl-snowflake-bq-ch',
    alias: '/api/v2/r26/f69/warehouse-reverse-etl',
  },
  'R26-F70': {
    primary:
      '/api/v2/rj_twenty_salesforce/autonomous-web-filing-account-enrichment-worker',
    alias: '/api/v2/r26/f70/account-enrichment-worker',
  },
};

export interface R26Batch14StateRecord {
  readonly id: string;
  readonly featureKey?: R26Batch14FeatureKey;
  readonly status: string;
  readonly version: number;
  readonly auditChecksum: string;
  readonly payload: Record<string, unknown>;
  readonly degradedMode?: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface R26Batch14ClientOptions {
  readonly baseUrl?: string;
  readonly authToken?: string;
  readonly useAlias?: boolean;
  readonly fetchImpl?: typeof fetch;
}

export interface R26Batch14ListResponse {
  readonly items: readonly R26Batch14StateRecord[];
  readonly degradedMode: boolean;
  readonly total: number;
}

export interface R26Batch14DeleteResponse {
  readonly id: string;
  readonly deleted: boolean;
}

export interface R26Batch14DegradedModeResponse {
  readonly degradedMode: boolean;
  readonly reason?: string;
  readonly updatedAt?: string;
}

export interface R26Batch14SseEventFrame {
  readonly event?: string;
  readonly id?: string;
  readonly data: string;
}

export interface R26Batch14SseSnapshot {
  readonly status: number;
  readonly fetchedAt: string;
  readonly raw: string;
  readonly events: readonly R26Batch14SseEventFrame[];
}

export class R26Batch14ApiError extends Error {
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
    this.name = 'R26Batch14ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const resolveEndpointPath = (
  featureKey: R26Batch14FeatureKey,
  useAlias?: boolean,
): string =>
  useAlias
    ? R26_BATCH14_ENDPOINTS[featureKey].alias
    : R26_BATCH14_ENDPOINTS[featureKey].primary;

const resolveUrl = (path: string, baseUrl?: string): string => {
  if (!baseUrl) {
    return path;
  }
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  return `${normalizedBase}${path}`;
};

const resolveFetch = (options?: R26Batch14ClientOptions): typeof fetch => {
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
  readonly includeJsonContentType?: boolean;
  readonly idempotencyKey?: string;
  readonly accept?: string;
}): Record<string, string> => {
  const headers: Record<string, string> = {};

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
  return { message: `Request failed with HTTP ${fallbackStatus}${suffix}` };
};

const normalizeRecord = (
  raw: unknown,
  featureKey: R26Batch14FeatureKey,
): R26Batch14StateRecord => {
  if (!isRecord(raw)) {
    throw new R26Batch14ApiError('Malformed record returned by server', 500);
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
        ? (raw.featureKey as R26Batch14FeatureKey)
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
  featureKey: R26Batch14FeatureKey,
): R26Batch14StateRecord => {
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

const parseSseFrames = (raw: string): readonly R26Batch14SseEventFrame[] => {
  const blocks = raw
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);

  const frames: R26Batch14SseEventFrame[] = [];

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

export const listR26Batch14Records = async (
  featureKey: R26Batch14FeatureKey,
  options?: R26Batch14ClientOptions,
): Promise<R26Batch14ListResponse> => {
  const fetchFn = resolveFetch(options);
  const url = resolveUrl(
    resolveEndpointPath(featureKey, options?.useAlias),
    options?.baseUrl,
  );

  const response = await fetchFn(url, {
    method: 'GET',
    credentials: 'include',
    headers: buildSafeHeaders({
      authToken: options?.authToken,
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
    throw new R26Batch14ApiError(message, response.status, code, body);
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
          : [];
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

  return { items: [], degradedMode: false, total: 0 };
};

export const createR26Batch14Record = async (
  featureKey: R26Batch14FeatureKey,
  payload: Record<string, unknown>,
  idempotencyKey: string,
  options?: R26Batch14ClientOptions,
): Promise<R26Batch14StateRecord> => {
  const trimmedKey = idempotencyKey.trim();
  if (!trimmedKey) {
    throw new R26Batch14ApiError(
      'Idempotency-Key is required for POST requests',
      400,
    );
  }

  const fetchFn = resolveFetch(options);
  const url = resolveUrl(
    resolveEndpointPath(featureKey, options?.useAlias),
    options?.baseUrl,
  );

  const response = await fetchFn(url, {
    method: 'POST',
    credentials: 'include',
    headers: buildSafeHeaders({
      authToken: options?.authToken,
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
    throw new R26Batch14ApiError(message, response.status, code, body);
  }

  return unwrapRecordEnvelope(body, featureKey);
};

export const updateR26Batch14Record = async (
  featureKey: R26Batch14FeatureKey,
  recordId: string,
  payload: Record<string, unknown>,
  expectedVersion: number,
  options?: R26Batch14ClientOptions,
): Promise<R26Batch14StateRecord> => {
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
    throw new R26Batch14ApiError(message, response.status, code, body);
  }

  return unwrapRecordEnvelope(body, featureKey);
};

export const deleteR26Batch14Record = async (
  featureKey: R26Batch14FeatureKey,
  recordId: string,
  options?: R26Batch14ClientOptions,
): Promise<R26Batch14DeleteResponse> => {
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
    throw new R26Batch14ApiError(message, response.status, code, body);
  }

  if (isRecord(body) && typeof body.deleted === 'boolean') {
    return {
      id: typeof body.id === 'string' ? body.id : recordId,
      deleted: body.deleted,
    };
  }

  return { id: recordId, deleted: true };
};

export const toggleR26Batch14DegradedMode = async (
  featureKey: R26Batch14FeatureKey,
  enabled: boolean,
  options?: R26Batch14ClientOptions & { readonly idempotencyKey?: string },
): Promise<R26Batch14DegradedModeResponse> => {
  const fetchFn = resolveFetch(options);
  const url = resolveUrl(
    `${resolveEndpointPath(featureKey, options?.useAlias)}/degraded-mode`,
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
    throw new R26Batch14ApiError(message, response.status, code, body);
  }

  if (isRecord(body)) {
    return {
      degradedMode:
        typeof body.degradedMode === 'boolean'
          ? body.degradedMode
          : typeof body.enabled === 'boolean'
            ? body.enabled
            : enabled,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
      updatedAt:
        typeof body.updatedAt === 'string' ? body.updatedAt : undefined,
    };
  }

  return { degradedMode: enabled };
};

export const fetchR26Batch14SseSnapshot = async (
  featureKey: R26Batch14FeatureKey,
  options?: R26Batch14ClientOptions,
): Promise<R26Batch14SseSnapshot> => {
  const fetchFn = resolveFetch(options);
  const url = resolveUrl(
    `${resolveEndpointPath(featureKey, options?.useAlias)}/stream`,
    options?.baseUrl,
  );

  const response = await fetchFn(url, {
    method: 'GET',
    credentials: 'include',
    headers: buildSafeHeaders({
      authToken: options?.authToken,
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
    throw new R26Batch14ApiError(message, response.status, code, parsedBody);
  }

  return {
    status: response.status,
    fetchedAt: new Date().toISOString(),
    raw: rawText,
    events: parseSseFrames(rawText),
  };
};
