import { R26CompanyTree } from './R26CompanyTree';
import { R26FormulaEditor } from './R26FormulaEditor';
import { R26QuotaActions } from './R26QuotaActions';
import { R26FxPicker } from './R26FxPicker';
import { R26QuoteGrid } from './R26QuoteGrid';
import { downloadApprovedQuote, type R26ClientOptions } from '../api/r26Client';
import { t } from '@lingui/core/macro';
import { doNotTranslate } from 'twenty-shared/i18n';
import { useMemo, useState, type CSSProperties, type FormEvent } from 'react';

import {
  R26CandidateEditor,
  R26MergeSummary,
} from '@/r26-prod/components/R26CandidateEditor';

export type R26FormFieldType = 'text' | 'number' | 'boolean' | 'select';

export interface R26FormFieldOption {
  readonly label: string;
  readonly value: string;
}

export interface R26FormFieldDefinition {
  readonly name: string;
  readonly label: string;
  readonly type: R26FormFieldType;
  readonly required?: boolean;
  readonly sensitive?: boolean;
  readonly placeholder?: string;
  readonly options?: readonly R26FormFieldOption[];
  readonly defaultValue?: string | number | boolean;
  readonly min?: number;
  readonly max?: number;
  readonly description?: string;
}

export interface R26ControlPanelRecord {
  readonly id: string;
  readonly name?: string;
  readonly status: string;
  readonly version: number;
  readonly auditChecksum?: string;
  readonly payload: Record<string, unknown>;
  readonly degradedMode?: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface R26CheckpointEvent {
  readonly id?: string;
  readonly event?: string;
  readonly data: string;
  readonly receivedAt?: string;
}

export type R26StatusFilterValue =
  | 'ALL'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'DEGRADED'
  | 'FAILED';

export interface R26FeatureControlPanelProps {
  readonly rateOptions?: R26ClientOptions;
  readonly featureKey: string;
  readonly featureLabel?: string;
  readonly featureDescription?: string;
  readonly fields: readonly R26FormFieldDefinition[];
  readonly records: readonly R26ControlPanelRecord[];
  readonly loading?: boolean;
  readonly mutating?: boolean;
  readonly degradedMode?: boolean;
  readonly conflictMessage?: string | null;
  readonly errorMessage?: string | null;
  readonly successMessage?: string | null;
  readonly idempotencyKey?: string;
  readonly onIdempotencyKeyChange?: (value: string) => void;
  readonly defaultTemplate?: Record<string, unknown>;
  readonly onCreate?: (
    payload: Record<string, unknown>,
    idempotencyKey: string,
  ) => void | Promise<void>;
  readonly onUpdate?: (
    recordId: string,
    payload: Record<string, unknown>,
    expectedVersion: number,
  ) => void | Promise<void>;
  readonly onDelete?: (recordId: string) => void | Promise<void>;
  readonly onReload?: () => void | Promise<void>;
  readonly onStreamCheckpoints?: (
    recordId: string,
  ) => Promise<readonly R26CheckpointEvent[]> | void;
  readonly catalogOptions?: R26ClientOptions;
  readonly streamEndpointBase?: string;
  readonly authToken?: string;
  readonly apiKey?: string;
  readonly recordTestIdPrefix?: string;
  readonly emptyStateTestId?: string;
}

type FormValue = string | number | boolean;
type FormState = Record<string, FormValue>;

const STATUS_FILTER_OPTIONS: readonly R26StatusFilterValue[] = [
  doNotTranslate('ALL'),
  'ACTIVE',
  'COMPLETED',
  'DEGRADED',
  'FAILED',
];

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const getInitialFieldValue = (
  field: R26FormFieldDefinition,
  source?: Record<string, unknown>,
): FormValue => {
  const raw = source?.[field.name];

  if (field.type === 'boolean') {
    if (typeof raw === 'boolean') {
      return raw;
    }
    if (typeof field.defaultValue === 'boolean') {
      return field.defaultValue;
    }
    return false;
  }

  if (field.type === 'number') {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw;
    }
    if (
      typeof raw === 'string' &&
      raw.trim() !== '' &&
      Number.isFinite(Number(raw))
    ) {
      return Number(raw);
    }
    if (typeof field.defaultValue === 'number') {
      return field.defaultValue;
    }
    return '';
  }

  if (typeof raw === 'string') {
    return raw;
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return String(raw);
  }
  if (typeof field.defaultValue === 'string') {
    return field.defaultValue;
  }
  if (field.type === 'select' && field.options && field.options.length > 0) {
    return field.options[0].value;
  }
  return '';
};

const buildFormState = (
  fields: readonly R26FormFieldDefinition[],
  source?: Record<string, unknown>,
): FormState => {
  const next: FormState = {};
  for (const field of fields) {
    next[field.name] = getInitialFieldValue(field, source);
  }
  return next;
};

const buildPayloadFromForm = (
  fields: readonly R26FormFieldDefinition[],
  formState: FormState,
  basePayload?: Record<string, unknown>,
): Record<string, unknown> => {
  const payload: Record<string, unknown> = basePayload
    ? { ...basePayload }
    : {};

  for (const field of fields) {
    const value = formState[field.name];
    if (field.type === 'boolean') {
      payload[field.name] = Boolean(value);
    } else if (field.type === 'number') {
      if (value === '' || value === undefined) {
        delete payload[field.name];
      } else {
        payload[field.name] = Number(value);
      }
    } else {
      payload[field.name] =
        typeof value === 'string' ? value : String(value ?? '');
    }
  }

  return payload;
};

const validateFormState = (
  fields: readonly R26FormFieldDefinition[],
  formState: FormState,
): string | null => {
  for (const field of fields) {
    const value = formState[field.name];

    if (field.required) {
      if (field.type === 'text' || field.type === 'select') {
        if (typeof value !== 'string' || value.trim().length === 0) {
          return t`${field.label} is required.`;
        }
      } else if (field.type === 'number') {
        if (value === '' || !Number.isFinite(Number(value))) {
          return t`${field.label} must be a valid number.`;
        }
      }
    }

    if (field.type === 'number' && value !== '' && value !== undefined) {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) {
        return t`${field.label} must be a valid number.`;
      }
      if (field.min !== undefined && numeric < field.min) {
        return t`${field.label} must be at least ${field.min}.`;
      }
      if (field.max !== undefined && numeric > field.max) {
        return t`${field.label} must be at most ${field.max}.`;
      }
    }
  }

  return null;
};

const parseSsePayload = (raw: string): readonly R26CheckpointEvent[] => {
  const blocks = raw
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);

  const events: R26CheckpointEvent[] = [];
  const receivedAt = new Date().toISOString();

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
      events.push({
        id,
        event: eventName,
        data: dataLines.join('\n'),
        receivedAt,
      });
    }
  }

  return events;
};

const panelStyles: Record<string, CSSProperties> = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  bannerDegraded: {
    backgroundColor: 'var(--t-background-transparent-orange, Canvas)',
    border: '1px solid var(--t-color-orange, ButtonBorder)',
    color: 'var(--t-font-color-primary, CanvasText)',
    borderRadius: '8px',
    padding: '12px 16px',
    fontSize: '13px',
    fontWeight: 600,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
  },
  bannerConflict: {
    backgroundColor: 'var(--t-background-transparent-orange, Canvas)',
    border: '1px solid var(--t-color-orange, ButtonBorder)',
    color: 'var(--t-font-color-primary, CanvasText)',
    borderRadius: '8px',
    padding: '12px 16px',
    fontSize: '13px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: '12px',
  },
  bannerError: {
    backgroundColor: 'var(--t-background-danger, Canvas)',
    border: '1px solid var(--t-color-red, ButtonBorder)',
    color: 'var(--t-font-color-danger, CanvasText)',
    borderRadius: '8px',
    padding: '10px 14px',
    fontSize: '13px',
  },
  bannerSuccess: {
    backgroundColor: 'var(--t-background-transparent-success, Canvas)',
    border: '1px solid var(--t-color-green, ButtonBorder)',
    color: 'var(--t-color-green, CanvasText)',
    borderRadius: '8px',
    padding: '10px 14px',
    fontSize: '13px',
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'minmax(300px, 1fr) minmax(420px, 1.6fr)',
    gap: '16px',
    alignItems: 'start',
  },
  card: {
    backgroundColor: 'var(--t-background-primary, Canvas)',
    border: '1px solid var(--t-border-color-medium, ButtonBorder)',
    borderRadius: '10px',
    padding: '16px',
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  cardHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '8px',
  },
  sectionTitle: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 700,
    color: 'var(--t-font-color-primary, CanvasText)',
  },
  subtitle: {
    margin: 0,
    fontSize: '12px',
    color: 'var(--t-font-color-secondary, CanvasText)',
  },
  fieldGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    marginBottom: '10px',
  },
  checkboxRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    marginBottom: '10px',
    fontSize: '13px',
    color: 'var(--t-font-color-primary, CanvasText)',
    fontWeight: 500,
  },
  label: {
    display: 'block',
    fontSize: '12px',
    fontWeight: 600,
    color: 'var(--t-font-color-primary, CanvasText)',
  },
  input: {
    width: '100%',
    padding: '8px 10px',
    borderRadius: '6px',
    border: '1px solid var(--t-border-color-strong, ButtonBorder)',
    fontSize: '13px',
    boxSizing: 'border-box',
    backgroundColor: 'var(--t-background-primary, Canvas)',
    color: 'var(--t-font-color-primary, CanvasText)',
  },
  monoInput: {
    width: '100%',
    padding: '8px 10px',
    borderRadius: '6px',
    border: '1px solid var(--t-border-color-strong, ButtonBorder)',
    fontSize: '13px',
    boxSizing: 'border-box',
    fontFamily: 'monospace',
    backgroundColor: 'var(--t-background-primary, Canvas)',
    color: 'var(--t-font-color-primary, CanvasText)',
  },
  textarea: {
    width: '100%',
    minHeight: '160px',
    padding: '10px',
    borderRadius: '6px',
    border: '1px solid var(--t-border-color-strong, ButtonBorder)',
    fontSize: '12px',
    fontFamily: 'monospace',
    boxSizing: 'border-box',
    resize: 'vertical',
  },
  toolbar: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
    alignItems: 'center',
  },
  filterBar: {
    display: 'grid',
    gridTemplateColumns: '1fr 160px',
    gap: '8px',
    alignItems: 'center',
  },
  buttonPrimary: {
    padding: '8px 14px',
    borderRadius: '6px',
    border: 'none',
    backgroundColor: 'var(--t-color-blue, Highlight)',
    color: 'var(--t-font-color-on-accent, HighlightText)',
    cursor: 'pointer',
    fontSize: '13px',
    fontWeight: 600,
  },
  buttonSecondary: {
    padding: '7px 12px',
    borderRadius: '6px',
    border: '1px solid var(--t-border-color-strong, ButtonBorder)',
    backgroundColor: 'var(--t-background-primary, Canvas)',
    color: 'var(--t-font-color-primary, CanvasText)',
    cursor: 'pointer',
    fontSize: '12px',
    fontWeight: 600,
  },
  buttonDanger: {
    padding: '6px 10px',
    borderRadius: '6px',
    border: '1px solid var(--t-border-color-danger, ButtonBorder)',
    backgroundColor: 'var(--t-background-danger, Canvas)',
    color: 'var(--t-font-color-danger, CanvasText)',
    cursor: 'pointer',
    fontSize: '12px',
    fontWeight: 600,
  },
  recordItem: {
    border: '1px solid var(--t-border-color-medium, ButtonBorder)',
    borderRadius: '8px',
    padding: '12px',
    backgroundColor: 'var(--t-background-secondary, Canvas)',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  recordMeta: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
    fontSize: '12px',
    color: 'var(--t-font-color-primary, CanvasText)',
    alignItems: 'center',
  },
  badgeStatus: {
    display: 'inline-block',
    padding: '2px 8px',
    borderRadius: '999px',
    backgroundColor: 'var(--t-background-transparent-blue, Canvas)',
    color: 'var(--t-color-blue, CanvasText)',
    fontWeight: 600,
    fontSize: '11px',
  },
  badgeVersion: {
    display: 'inline-block',
    padding: '2px 8px',
    borderRadius: '999px',
    backgroundColor: 'var(--t-background-tertiary, Canvas)',
    border: '1px solid var(--t-border-color-strong, ButtonBorder)',
    color: 'var(--t-font-color-primary, CanvasText)',
    fontWeight: 700,
    fontSize: '11px',
    fontFamily: 'monospace',
  },
  codeBlock: {
    margin: 0,
    padding: '10px',
    backgroundColor: 'var(--t-background-inverted-primary, Highlight)',
    color: 'var(--t-font-color-inverted, HighlightText)',
    borderRadius: '6px',
    fontSize: '12px',
    fontFamily: 'monospace',
    overflowX: 'auto',
    whiteSpace: 'pre-wrap',
  },
  emptyState: {
    padding: '24px 16px',
    textAlign: 'center',
    color: 'var(--t-font-color-secondary, CanvasText)',
    border: '1px dashed var(--t-border-color-strong, ButtonBorder)',
    borderRadius: '8px',
    fontSize: '13px',
  },
};

export const R26FeatureControlPanel = ({
  featureKey,
  featureLabel,
  featureDescription,
  fields,
  records,
  loading = false,
  mutating = false,
  degradedMode = false,
  conflictMessage = null,
  errorMessage = null,
  successMessage = null,
  idempotencyKey = '',
  onIdempotencyKeyChange,
  defaultTemplate,
  onCreate,
  onUpdate,
  onDelete,
  onReload,
  onStreamCheckpoints,
  catalogOptions,
  streamEndpointBase,
  authToken,
  rateOptions,
  apiKey,
  recordTestIdPrefix = 'r26-record',
  emptyStateTestId = 'r26-empty-state',
}: R26FeatureControlPanelProps) => {
  const [jsonMode, setJsonMode] = useState<boolean>(featureKey === 'R26-F12');
  const [createBase, setCreateBase] = useState(defaultTemplate);
  const [formState, setFormState] = useState<FormState>(() =>
    buildFormState(fields, defaultTemplate),
  );
  const [jsonDraft, setJsonDraft] = useState<string>(() =>
    JSON.stringify(
      buildPayloadFromForm(
        fields,
        buildFormState(fields, defaultTemplate),
        defaultTemplate,
      ),
      null,
      2,
    ),
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const [localIdempotencyKey, setLocalIdempotencyKey] = useState<string>(
    () => idempotencyKey || `${featureKey.toLowerCase()}-req-${Date.now()}`,
  );

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<R26StatusFilterValue>(
    doNotTranslate('ALL'),
  );

  const [editingRecordId, setEditingRecordId] = useState<string | null>(null);
  const [editFormState, setEditFormState] = useState<FormState>({});
  const [editJsonDraft, setEditJsonDraft] = useState<string>('');
  const [editExpectedVersion, setEditExpectedVersion] = useState<string>('1');
  const [editBasePayload, setEditBasePayload] = useState<
    Record<string, unknown>
  >({});

  const [streaming, setStreaming] = useState<boolean>(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [activeStreamRecordId, setActiveStreamRecordId] = useState<
    string | null
  >(null);
  const [checkpointEvents, setCheckpointEvents] = useState<
    readonly R26CheckpointEvent[]
  >([]);

  const effectiveIdempotencyKey =
    onIdempotencyKeyChange !== undefined ? idempotencyKey : localIdempotencyKey;

  const setEffectiveIdempotencyKey = (nextValue: string) => {
    if (onIdempotencyKeyChange) {
      onIdempotencyKeyChange(nextValue);
    } else {
      setLocalIdempotencyKey(nextValue);
    }
  };

  const filteredRecords = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();

    return records.filter((record) => {
      if (
        statusFilter !== 'ALL' &&
        record.status.toUpperCase() !== statusFilter
      ) {
        return false;
      }

      if (!normalizedQuery) {
        return true;
      }

      const haystack = [
        record.id,
        record.name ?? '',
        record.status,
        JSON.stringify(record.payload),
      ]
        .join(' ')
        .toLowerCase();

      return haystack.includes(normalizedQuery);
    });
  }, [records, searchQuery, statusFilter]);

  const importAttributionEvents = async (file: File) => {
    try {
      if (file.size > 2 * 1024 * 1024) {
        throw new Error();
      }
      const batch: unknown = JSON.parse(await file.text());
      if (
        !isPlainObject(batch) ||
        typeof batch.consentReceiptId !== 'string' ||
        !/^v1\.\d{10}\.[0-9a-f]{64}$/.test(batch.consentReceiptId) ||
        typeof batch.dealId !== 'string' ||
        typeof batch.accountId !== 'string' ||
        !Array.isArray(batch.touchpoints) ||
        !batch.touchpoints.length ||
        batch.touchpoints.length > 200 ||
        !batch.touchpoints.every(
          (item) =>
            isPlainObject(item) &&
            typeof item.touchId === 'string' &&
            typeof item.source === 'string' &&
            typeof item.occurredAtIso === 'string',
        )
      ) {
        throw new Error();
      }
      const imported = {
        ...createBase,
        consentReceiptId: batch.consentReceiptId,
        dealId: batch.dealId,
        accountId: batch.accountId,
        touchpoints: batch.touchpoints,
      };
      setCreateBase(imported);
      setFormState((current) => ({
        ...current,
        ...buildFormState(fields, {
          ...current,
          consentReceiptId: imported.consentReceiptId,
          accountId: imported.accountId,
          dealId: imported.dealId,
        }),
      }));
      setLocalError(null);
    } catch {
      setLocalError(
        t`Select a signed attribution JSON file with up to 200 events and a size of 2 MB or less.`,
      );
    }
  };

  const handleToggleJsonMode = () => {
    setLocalError(null);

    if (!jsonMode) {
      const merged = buildPayloadFromForm(fields, formState, createBase);
      setJsonDraft(JSON.stringify(merged, null, 2));
      if (editingRecordId) {
        setEditJsonDraft(
          JSON.stringify(
            buildPayloadFromForm(fields, editFormState, editBasePayload),
            null,
            2,
          ),
        );
      }
      setJsonMode(true);
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonDraft) as unknown;
    } catch {
      setLocalError(t`Advanced JSON must be valid JSON before switching back.`);
      return;
    }

    if (!isPlainObject(parsed)) {
      setLocalError(t`Advanced JSON must be a JSON object.`);
      return;
    }

    if (editingRecordId) {
      let editPayload: unknown;
      try {
        editPayload = JSON.parse(editJsonDraft);
      } catch {
        setLocalError(t`Edit payload must be valid JSON.`);
        return;
      }
      if (!isPlainObject(editPayload)) {
        setLocalError(t`Edit payload must be a JSON object.`);
        return;
      }
      setEditBasePayload(editPayload);
      setEditFormState(buildFormState(fields, editPayload));
    }
    setCreateBase(parsed);
    setFormState(buildFormState(fields, parsed));
    setJsonMode(false);
  };

  const handleResetTemplate = () => {
    const resetState = buildFormState(fields, defaultTemplate);
    setCreateBase(defaultTemplate);
    setFormState(resetState);
    setJsonDraft(
      JSON.stringify(
        buildPayloadFromForm(fields, resetState, defaultTemplate),
        null,
        2,
      ),
    );
    setLocalError(null);
  };

  const handleCreateSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLocalError(null);

    if (!effectiveIdempotencyKey.trim()) {
      setLocalError(t`Idempotency-Key is required.`);
      return;
    }

    let payload: Record<string, unknown>;
    if (jsonMode) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonDraft) as unknown;
      } catch {
        setLocalError(t`Create payload must be valid JSON.`);
        return;
      }
      if (!isPlainObject(parsed)) {
        setLocalError(t`Create payload must be a JSON object.`);
        return;
      }
      payload = parsed;
    } else {
      const validationError = validateFormState(fields, formState);
      if (validationError) {
        setLocalError(validationError);
        return;
      }
      payload = buildPayloadFromForm(fields, formState, createBase);
    }

    if (
      featureKey === 'R26-F12' &&
      (!isPlainObject(payload.capabilityToken) ||
        typeof payload.capabilityToken.signatureHex !== 'string' ||
        !payload.capabilityToken.signatureHex.trim())
    ) {
      setLocalError(t`Supply a signed capability token in Advanced JSON.`);
      return;
    }
    if (onCreate) {
      await onCreate(payload, effectiveIdempotencyKey.trim());
    }
  };

  const handleStartEdit = (record: R26ControlPanelRecord) => {
    const editable =
      featureKey === 'R26-F68'
        ? Object.fromEntries(
            Object.entries(record.payload).filter(([key]) =>
              [
                'entityType',
                'candidates',
                'relationships',
                'duplicateThreshold',
                'domainMatchBoost',
                'survivorshipStrategy',
              ].includes(key),
            ),
          )
        : record.payload;
    setEditingRecordId(record.id);
    setEditBasePayload(editable);
    setEditFormState(buildFormState(fields, editable));
    setEditJsonDraft(JSON.stringify(editable, null, 2));
    setEditExpectedVersion(String(record.version));
    setLocalError(null);
  };

  const handleCancelEdit = () => {
    setEditingRecordId(null);
    setEditFormState({});
    setEditJsonDraft('');
    setEditBasePayload({});
  };

  const handleSaveEdit = async (recordId: string) => {
    setLocalError(null);
    const parsedVersion = Number(editExpectedVersion);
    if (!Number.isInteger(parsedVersion) || parsedVersion < 0) {
      setLocalError(t`expectedVersion must be a non-negative integer.`);
      return;
    }

    let payload: Record<string, unknown>;
    if (jsonMode) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(editJsonDraft) as unknown;
      } catch {
        setLocalError(t`Update payload must be valid JSON.`);
        return;
      }
      if (!isPlainObject(parsed)) {
        setLocalError(t`Update payload must be a JSON object.`);
        return;
      }
      payload = parsed;
    } else {
      const validationError = validateFormState(fields, editFormState);
      if (validationError) {
        setLocalError(validationError);
        return;
      }
      payload = buildPayloadFromForm(fields, editFormState, editBasePayload);
    }

    if (onUpdate) {
      await onUpdate(recordId, payload, parsedVersion);
      setEditingRecordId(null);
    }
  };

  const handleStreamCheckpoints = async (targetRecordId?: string) => {
    const resolvedId =
      targetRecordId ??
      (records.some((record) => record.id === activeStreamRecordId)
        ? activeStreamRecordId
        : undefined) ??
      filteredRecords[0]?.id ??
      records[0]?.id;
    if (!resolvedId || !records.some((record) => record.id === resolvedId)) {
      setStreamError(t`Select a saved record to stream checkpoints.`);
      return;
    }

    setActiveStreamRecordId(resolvedId);
    setStreaming(true);
    setStreamError(null);

    try {
      if (onStreamCheckpoints) {
        const received = await onStreamCheckpoints(resolvedId);
        if (Array.isArray(received)) {
          setCheckpointEvents(received);
        }
        return;
      }

      if (!streamEndpointBase) {
        setStreamError(t`No checkpoint stream endpoint is configured.`);
        return;
      }

      const normalizedBase = streamEndpointBase.endsWith('/')
        ? streamEndpointBase.slice(0, -1)
        : streamEndpointBase;
      const url = `${normalizedBase}/${encodeURIComponent(resolvedId)}/stream`;

      const headers: Record<string, string> = {
        Accept: 'text/event-stream',
        'Cache-Control': 'no-store',
      };
      if (authToken?.trim()) {
        headers['Authorization'] = `Bearer ${authToken.trim()}`;
      }
      if (apiKey?.trim()) {
        headers['x-api-key'] = apiKey.trim();
      }

      const response = await fetch(url, {
        method: 'GET',
        credentials: 'include',
        headers,
      });

      const rawText =
        typeof response.text === 'function' ? await response.text() : '';

      if (!response.ok) {
        setStreamError(
          t`Checkpoint stream failed with HTTP ${response.status}${rawText ? `: ${rawText}` : ''}`,
        );
        return;
      }

      setCheckpointEvents(parseSsePayload(rawText));
    } catch (err: unknown) {
      setStreamError(
        err instanceof Error ? err.message : t`Checkpoint stream failed.`,
      );
    } finally {
      setStreaming(false);
    }
  };

  const renderFieldInput = (
    field: R26FormFieldDefinition,
    state: FormState,
    onChange: (name: string, value: FormValue) => void,
    idPrefix: string,
  ) => {
    const inputId = `${idPrefix}-${field.name}`;
    const value = state[field.name];

    if (field.type === 'boolean') {
      return (
        <label
          key={field.name}
          htmlFor={inputId}
          style={panelStyles.checkboxRow}
        >
          <input
            id={inputId}
            type="checkbox"
            checked={Boolean(value)}
            onChange={(event) => onChange(field.name, event.target.checked)}
          />
          <span>{field.label}</span>
        </label>
      );
    }

    if (field.type === 'select') {
      return (
        <div key={field.name} style={panelStyles.fieldGroup}>
          <label htmlFor={inputId} style={panelStyles.label}>
            {field.label}
          </label>
          <select
            id={inputId}
            value={typeof value === 'string' ? value : ''}
            onChange={(event) => onChange(field.name, event.target.value)}
            required={field.required}
            style={panelStyles.input}
          >
            {(field.options ?? []).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      );
    }

    if (field.type === 'number') {
      return (
        <div key={field.name} style={panelStyles.fieldGroup}>
          <label htmlFor={inputId} style={panelStyles.label}>
            {field.label}
          </label>
          <input
            id={inputId}
            type="number"
            value={value === '' || value === undefined ? '' : String(value)}
            min={field.min}
            max={field.max}
            placeholder={field.placeholder}
            required={field.required}
            onChange={(event) =>
              onChange(
                field.name,
                event.target.value === '' ? '' : Number(event.target.value),
              )
            }
            style={panelStyles.input}
          />
        </div>
      );
    }

    return (
      <div key={field.name} style={panelStyles.fieldGroup}>
        <label htmlFor={inputId} style={panelStyles.label}>
          {field.label}
        </label>
        <input
          id={inputId}
          type={field.sensitive ? 'password' : 'text'}
          autoComplete={field.sensitive ? 'new-password' : undefined}
          value={typeof value === 'string' ? value : ''}
          placeholder={field.placeholder}
          required={field.required}
          onChange={(event) => onChange(field.name, event.target.value)}
          style={panelStyles.input}
        />
      </div>
    );
  };

  return (
    <div style={panelStyles.root}>
      {degradedMode && (
        <div
          role="status"
          data-testid="r26-degraded-banner"
          style={panelStyles.bannerDegraded}
        >
          <span>
            {t`Degraded mode is active for ${featureKey}. Fallback execution path is engaged and non-critical writes may be queued.`}{' '}
          </span>
        </div>
      )}

      {conflictMessage && (
        <div
          role="alert"
          data-testid="r26-conflict-banner"
          style={panelStyles.bannerConflict}
        >
          <span>
            <strong>{t`409 Conflict:`}</strong> {conflictMessage}{' '}
            {t`Please reload the latest version before retrying your update.`}{' '}
          </span>
          {onReload && (
            <button
              type="button"
              style={panelStyles.buttonSecondary}
              onClick={() => void onReload()}
              disabled={loading || mutating}
            >
              {t`Reload Latest`}{' '}
            </button>
          )}
        </div>
      )}

      {(localError || errorMessage) && (
        <div role="alert" style={panelStyles.bannerError}>
          {localError ?? errorMessage}
        </div>
      )}

      {successMessage && (
        <div role="status" style={panelStyles.bannerSuccess}>
          {successMessage}
        </div>
      )}

      <div style={panelStyles.grid}>
        <section
          style={panelStyles.card}
          aria-label={t`Create ${featureKey} Record`}
        >
          <div style={panelStyles.cardHeader}>
            <div>
              <h2 style={panelStyles.sectionTitle}>
                {t`Create ${featureKey} Record`}{' '}
              </h2>
              {featureLabel && (
                <p style={panelStyles.subtitle}>{featureLabel}</p>
              )}
            </div>
            <button
              type="button"
              data-testid="r26-toggle-json-mode"
              style={panelStyles.buttonSecondary}
              onClick={handleToggleJsonMode}
            >
              {jsonMode ? t`Structured Form` : t`Advanced JSON`}
            </button>
          </div>

          <p
            style={panelStyles.subtitle}
          >{t`Review the example values before submitting. Use Advanced JSON to edit nested fields.`}</p>
          {featureKey === 'R26-F12' && (
            <p>{t`Supply your signed capability token in Advanced JSON.`}</p>
          )}
          {featureDescription && (
            <p style={panelStyles.subtitle}>{featureDescription}</p>
          )}

          <form onSubmit={(event) => void handleCreateSubmit(event)}>
            <div style={panelStyles.fieldGroup}>
              <label
                htmlFor={`r26-idempotency-key-${featureKey}`}
                style={panelStyles.label}
              >
                {t`Idempotency-Key`}{' '}
              </label>
              <input
                id={`r26-idempotency-key-${featureKey}`}
                type="text"
                value={effectiveIdempotencyKey}
                onChange={(event) =>
                  setEffectiveIdempotencyKey(event.target.value)
                }
                style={panelStyles.monoInput}
                required
              />
            </div>

            {jsonMode ? (
              <div style={panelStyles.fieldGroup}>
                <label
                  htmlFor={`r26-json-editor-${featureKey}`}
                  style={panelStyles.label}
                >
                  {t`JSON Payload`}{' '}
                </label>
                <textarea
                  id={`r26-json-editor-${featureKey}`}
                  data-testid="r26-json-editor"
                  value={jsonDraft}
                  onChange={(event) => setJsonDraft(event.target.value)}
                  style={panelStyles.textarea}
                />
              </div>
            ) : (
              <div>
                {featureKey === 'R26-F42' && (
                  <R26FormulaEditor
                    value={createBase?.fields}
                    disabled={mutating}
                    onChange={(fields) =>
                      setCreateBase((current) => ({ ...current, fields }))
                    }
                  />
                )}
                {featureKey === 'R26-F55' && (
                  <R26QuoteGrid
                    key={JSON.stringify([
                      formState.pricebookVersion,
                      formState.currency,
                    ])}
                    revision={String(formState.pricebookVersion ?? '')}
                    currency={String(formState.currency ?? '')}
                    options={catalogOptions ?? {}}
                    disabled={mutating}
                    value={createBase?.lineItems}
                    onChange={(lineItems) =>
                      setCreateBase((current) => ({ ...current, lineItems }))
                    }
                  />
                )}
                {featureKey === 'R26-F61' && (
                  <label>
                    {t`Import signed social, web and product events. The server verifies consent when you save.`}
                    <input
                      type="file"
                      accept=".json,application/json"
                      data-testid="attribution-import"
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = '';
                        if (file) {
                          void importAttributionEvents(file);
                        }
                      }}
                    />
                  </label>
                )}
                {featureKey === 'R26-F68' && (
                  <R26CandidateEditor
                    value={createBase?.candidates}
                    disabled={mutating}
                    onChange={(candidates) =>
                      setCreateBase((current) => ({ ...current, candidates }))
                    }
                  />
                )}
                {featureKey === 'R26-F47' && (
                  <R26FxPicker
                    fields={formState}
                    setFields={setFormState}
                    options={rateOptions}
                    disabled={mutating}
                  />
                )}
                {fields.map((field) =>
                  renderFieldInput(
                    field,
                    formState,
                    (name, value) =>
                      setFormState((prev) => ({ ...prev, [name]: value })),
                    `r26-create-${featureKey}`,
                  ),
                )}
              </div>
            )}

            <div style={panelStyles.toolbar}>
              <button
                type="submit"
                style={panelStyles.buttonPrimary}
                disabled={mutating}
              >
                {t`Create Record`}{' '}
              </button>
              <button
                type="button"
                style={panelStyles.buttonSecondary}
                onClick={handleResetTemplate}
                disabled={mutating}
              >
                {t`Reset Template`}{' '}
              </button>
            </div>
          </form>
        </section>

        <section style={panelStyles.card} aria-label={t`Live Records`}>
          <div style={panelStyles.cardHeader}>
            <h2 style={panelStyles.sectionTitle}>
              {t`Live Records (`}
              {filteredRecords.length}
              {filteredRecords.length !== records.length
                ? ` / ${records.length}`
                : ''}
              )
            </h2>
            <button
              type="button"
              data-testid="r26-sse-stream-btn"
              style={panelStyles.buttonSecondary}
              onClick={() => void handleStreamCheckpoints()}
              disabled={streaming}
            >
              {streaming ? t`Streaming...` : t`Stream Checkpoints`}
            </button>
          </div>

          <div style={panelStyles.filterBar}>
            <input
              type="search"
              aria-label={t`Search records`}
              data-testid="r26-record-search"
              placeholder={t`Search by ID, name, or payload...`}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              style={panelStyles.input}
            />
            <select
              aria-label={t`Filter by status`}
              data-testid="r26-status-filter"
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(event.target.value as R26StatusFilterValue)
              }
              style={panelStyles.input}
            >
              {STATUS_FILTER_OPTIONS.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
          </div>

          {!loading && filteredRecords.length === 0 ? (
            <div data-testid={emptyStateTestId} style={panelStyles.emptyState}>
              {records.length === 0
                ? t`No records found for ${featureKey}. Use the Create form to insert a new record.`
                : t`No records match the current search or status filter.`}
            </div>
          ) : (
            <div
              style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
            >
              {filteredRecords.map((record) => {
                const isEditing = editingRecordId === record.id;
                return (
                  <article
                    key={record.id}
                    data-testid={`${recordTestIdPrefix}-${record.id}`}
                    style={panelStyles.recordItem}
                  >
                    <div style={panelStyles.recordMeta}>
                      <span>
                        <strong>{t`ID:`}</strong> <code>{record.id}</code>
                      </span>
                      {record.name && (
                        <span>
                          <strong>{t`Name:`}</strong> {record.name}
                        </span>
                      )}
                      <span style={panelStyles.badgeStatus}>
                        {record.status}
                      </span>
                      <span
                        data-testid={`r26-version-badge-${record.id}`}
                        style={panelStyles.badgeVersion}
                      >
                        {doNotTranslate('v')}
                        {record.version}
                      </span>
                      {record.auditChecksum && (
                        <span>
                          <strong>{t`SHA-256:`}</strong>{' '}
                          <code>{record.auditChecksum}</code>
                        </span>
                      )}
                    </div>

                    {isEditing ? (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '8px',
                        }}
                      >
                        <div style={panelStyles.fieldGroup}>
                          <label
                            htmlFor={`r26-expected-version-${record.id}`}
                            style={panelStyles.label}
                          >
                            {t`Expected Version (Optimistic Lock)`}{' '}
                          </label>
                          <input
                            id={`r26-expected-version-${record.id}`}
                            type="number"
                            min={0}
                            value={editExpectedVersion}
                            onChange={(event) =>
                              setEditExpectedVersion(event.target.value)
                            }
                            style={panelStyles.monoInput}
                          />
                        </div>

                        {jsonMode ? (
                          <textarea
                            aria-label={t`Edit payload JSON for ${record.id}`}
                            value={editJsonDraft}
                            onChange={(event) =>
                              setEditJsonDraft(event.target.value)
                            }
                            style={panelStyles.textarea}
                          />
                        ) : (
                          <div>
                            {featureKey === 'R26-F42' && (
                              <R26FormulaEditor
                                value={editBasePayload?.fields}
                                disabled={mutating}
                                onChange={(fields) =>
                                  setEditBasePayload((current) => ({
                                    ...current,
                                    fields,
                                  }))
                                }
                              />
                            )}
                            {featureKey === 'R26-F55' && (
                              <R26QuoteGrid
                                key={JSON.stringify([
                                  editFormState.pricebookVersion,
                                  editFormState.currency,
                                ])}
                                revision={String(
                                  editFormState.pricebookVersion ?? '',
                                )}
                                currency={String(editFormState.currency ?? '')}
                                options={catalogOptions ?? {}}
                                disabled={mutating}
                                value={editBasePayload?.lineItems}
                                onChange={(lineItems) =>
                                  setEditBasePayload((current) => ({
                                    ...current,
                                    lineItems,
                                  }))
                                }
                              />
                            )}
                            {featureKey === 'R26-F68' && (
                              <R26CandidateEditor
                                value={editBasePayload.candidates}
                                disabled={mutating}
                                onChange={(candidates) =>
                                  setEditBasePayload((current) => ({
                                    ...current,
                                    candidates,
                                  }))
                                }
                              />
                            )}
                            {featureKey === 'R26-F47' && (
                              <R26FxPicker
                                fields={editFormState}
                                setFields={setEditFormState}
                                options={rateOptions}
                                disabled={mutating}
                              />
                            )}
                            {fields.map((field) =>
                              renderFieldInput(
                                field,
                                editFormState,
                                (name, value) =>
                                  setEditFormState((prev) => ({
                                    ...prev,
                                    [name]: value,
                                  })),
                                `r26-edit-${record.id}`,
                              ),
                            )}
                          </div>
                        )}

                        <div style={panelStyles.toolbar}>
                          <button
                            type="button"
                            style={panelStyles.buttonPrimary}
                            onClick={() => void handleSaveEdit(record.id)}
                            disabled={mutating}
                          >
                            {t`Save Update`}{' '}
                          </button>
                          <button
                            type="button"
                            style={panelStyles.buttonSecondary}
                            onClick={handleCancelEdit}
                            disabled={mutating}
                          >
                            {t`Cancel`}{' '}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {featureKey === 'R26-F46' &&
                          onUpdate &&
                          record.status !== 'COMPLETED' && (
                            <R26QuotaActions
                              record={record}
                              onUpdate={onUpdate}
                              disabled={mutating}
                            />
                          )}
                        {featureKey === 'R26-F64' ? (
                          <R26CompanyTree payload={record.payload} />
                        ) : featureKey === 'R26-F68' ? (
                          <>
                            <R26MergeSummary payload={record.payload} />
                            <details>
                              <summary>{t`Merge data`}</summary>
                              <pre style={panelStyles.codeBlock}>
                                {JSON.stringify(record.payload, null, 2)}
                              </pre>
                            </details>
                          </>
                        ) : (
                          <pre style={panelStyles.codeBlock}>
                            {JSON.stringify(record.payload, null, 2)}
                          </pre>
                        )}
                        <div style={panelStyles.toolbar}>
                          <button
                            type="button"
                            style={panelStyles.buttonSecondary}
                            onClick={() => handleStartEdit(record)}
                            disabled={mutating}
                          >
                            {t`Edit`}{' '}
                          </button>
                          <button
                            type="button"
                            data-testid={`r26-sse-stream-btn-${record.id}`}
                            style={panelStyles.buttonSecondary}
                            onClick={() =>
                              void handleStreamCheckpoints(record.id)
                            }
                            disabled={streaming}
                          >
                            {t`Stream Checkpoints`}{' '}
                          </button>
                          {featureKey === 'R26-F47' && onUpdate && (
                            <button
                              type="button"
                              data-testid="fx-close"
                              disabled={mutating}
                              style={panelStyles.buttonSecondary}
                              onClick={() =>
                                void onUpdate(
                                  record.id,
                                  record.status === 'COMPLETED'
                                    ? { status: 'ACTIVE', reopen: true }
                                    : { status: 'COMPLETED' },
                                  record.version,
                                )
                              }
                            >
                              {record.status === 'COMPLETED'
                                ? t`Reopen allocation`
                                : t`Lock closing allocation`}
                            </button>
                          )}
                          {featureKey === 'R26-F55' &&
                            record.status === 'COMPLETED' && (
                              <button
                                type="button"
                                data-testid="cpq-download"
                                style={panelStyles.buttonSecondary}
                                onClick={() =>
                                  void downloadApprovedQuote(
                                    record.id,
                                    catalogOptions,
                                  ).catch(() =>
                                    setLocalError(
                                      t`Could not download the approved quote.`,
                                    ),
                                  )
                                }
                              >
                                {t`Download approved quote`}
                              </button>
                            )}
                          {featureKey === 'R26-F55' &&
                            onUpdate &&
                            record.status !== 'COMPLETED' &&
                            typeof record.payload.manifest === 'object' &&
                            record.payload.manifest !== null &&
                            'quoteDigestSha256' in record.payload.manifest &&
                            typeof record.payload.manifest.quoteDigestSha256 ===
                              'string' && (
                              <button
                                type="button"
                                disabled={mutating}
                                data-testid="cpq-approve"
                                onClick={() =>
                                  void onUpdate(
                                    record.id,
                                    {
                                      status: 'COMPLETED',
                                      approvalDigest: (
                                        record.payload.manifest as {
                                          quoteDigestSha256: string;
                                        }
                                      ).quoteDigestSha256,
                                    },
                                    record.version,
                                  )
                                }
                              >
                                {t`Approve this quote revision`}
                              </button>
                            )}
                          {featureKey === 'R26-F68' &&
                            onUpdate &&
                            record.payload.unmerged !== true &&
                            typeof record.payload.dedupe === 'object' &&
                            record.payload.dedupe !== null &&
                            'reversible' in record.payload.dedupe &&
                            record.payload.dedupe.reversible === true && (
                              <button
                                type="button"
                                style={panelStyles.buttonSecondary}
                                data-testid={`r26-undo-merge-${record.id}`}
                                disabled={mutating}
                                onClick={() =>
                                  void onUpdate(
                                    record.id,
                                    { revertMerge: true },
                                    record.version,
                                  )
                                }
                              >
                                {t`Undo merge`}
                              </button>
                            )}
                          {onDelete && (
                            <button
                              type="button"
                              style={panelStyles.buttonDanger}
                              onClick={() => void onDelete(record.id)}
                              disabled={mutating}
                            >
                              {t`Delete`}{' '}
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <section
        style={panelStyles.card}
        data-testid="r26-sse-log"
        aria-label={t`Live SSE Checkpoint Log`}
      >
        <div style={panelStyles.cardHeader}>
          <h3 style={panelStyles.sectionTitle}>
            {t`SSE Checkpoint Log`}{' '}
            {activeStreamRecordId ? ` (${activeStreamRecordId})` : ''}
          </h3>
          <span style={panelStyles.subtitle}>
            {checkpointEvents.length === 1
              ? t`1 event`
              : t`${checkpointEvents.length} events`}
          </span>
        </div>

        {streamError && (
          <div role="alert" style={panelStyles.bannerError}>
            {streamError}
          </div>
        )}

        {checkpointEvents.length === 0 ? (
          <p style={panelStyles.subtitle}>
            {t`Click “Stream Checkpoints” to inspect live SSE events.`}{' '}
          </p>
        ) : (
          <pre style={panelStyles.codeBlock}>
            {checkpointEvents
              .map((evt, index) => {
                const prefix = [
                  evt.id ? `#${evt.id}` : `#${index + 1}`,
                  evt.event ? `[${evt.event}]` : '[checkpoint]',
                ].join(' ');
                return `${prefix} ${evt.data}`;
              })
              .join('\n')}
          </pre>
        )}
      </section>
    </div>
  );
};

export default R26FeatureControlPanel;
