import { t } from '@lingui/core/macro';

type Candidate = Record<string, unknown>;

const isRecord = (value: unknown): value is Candidate =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const cell = (value: unknown) => (typeof value === 'string' ? value : '');

export const R26CandidateEditor = ({
  value,
  onChange,
  disabled,
}: {
  value: unknown;
  onChange: (items: Candidate[]) => void;
  disabled: boolean;
}) => {
  if (!Array.isArray(value) || !value.every(isRecord)) {
    return (
      <p role="alert">{t`Use Advanced JSON to supply a candidates array.`}</p>
    );
  }
  const candidates: Candidate[] = value;
  const change = (index: number, key: string, next: string) => {
    const updated = candidates.map((row, i) => {
      if (i !== index) {
        return row;
      }
      const copy = { ...row };
      if (!next && (key === 'email' || key === 'domain')) {
        delete copy[key];
      } else {
        copy[key] = next;
      }
      return copy;
    });
    onChange(updated);
  };
  return (
    <fieldset disabled={disabled} style={{ minWidth: 0 }}>
      <legend>{t`Compare records`}</legend>
      <p>{t`Keep the original record IDs and update times. Review the field sources after merging.`}</p>
      {candidates.map((row, index) => (
        <div
          key={index}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            marginBottom: 12,
            alignItems: 'end',
          }}
        >
          {[
            { key: 'recordId', label: t`Record ID`, required: true },
            { key: 'name', label: t`Name`, required: true },
            { key: 'domain', label: t`Domain`, required: false },
            { key: 'email', label: t`Email`, required: false },
            {
              key: 'updatedAtIso',
              label: t`Last updated (ISO)`,
              required: true,
            },
          ].map(({ key, label, required }) => (
            <label key={key} style={{ display: 'grid', gap: 4 }}>
              {label}
              <input
                type={key === 'email' ? 'email' : 'text'}
                value={cell(row[key])}
                required={required}
                onChange={(event) => change(index, key, event.target.value)}
              />
            </label>
          ))}
          <button
            type="button"
            disabled={candidates.length <= 2}
            onClick={() => onChange(candidates.filter((_, i) => index !== i))}
          >{t`Remove candidate`}</button>
        </div>
      ))}
      <button
        type="button"
        disabled={candidates.length >= 200}
        onClick={() =>
          onChange([
            ...candidates,
            { recordId: '', name: '', updatedAtIso: new Date().toISOString() },
          ])
        }
      >{t`Add candidate`}</button>
    </fieldset>
  );
};

export const R26MergeSummary = ({ payload }: { payload: Candidate }) => {
  const result = payload.dedupe;
  if (!isRecord(result) || !Array.isArray(result.clusters)) {
    return null;
  }
  if (result.reverted === true) {
    return (
      <p role="status">{t`Original records and relationships restored.`}</p>
    );
  }
  const groups = result.clusters.filter(isRecord);
  return (
    <section aria-label={t`Merge results`}>
      <h4>{t`Golden records`}</h4>
      {typeof result.reviewPairCount === 'number' &&
        result.reviewPairCount > 0 && (
          <p role="status">{t`Conflicting email addresses or domains were kept separate. Review the flagged pairs in Merge data.`}</p>
        )}
      {groups.map((group) => {
        const fields = group.fieldProvenance;
        const record = group.goldenRecord;
        if (
          !isRecord(record) ||
          !isRecord(fields) ||
          !Array.isArray(group.mergedRecordIds)
        ) {
          return null;
        }
        return (
          <details key={cell(group.clusterId)}>
            <summary>
              {cell(record.name)} · {group.mergedRecordIds.map(cell).join(', ')}
            </summary>
            <table>
              <thead>
                <tr>
                  <th>{t`Field`}</th>
                  <th>{t`Value`}</th>
                  <th>{t`Source record`}</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(fields).map(([field, source]) => {
                  const value =
                    field.startsWith('customFields.') &&
                    isRecord(record.customFields)
                      ? record.customFields[field.slice('customFields.'.length)]
                      : record[field];
                  return (
                    <tr key={field}>
                      <th scope="row">{field}</th>
                      <td>{value === undefined ? null : String(value)}</td>
                      <td>{cell(source)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </details>
        );
      })}
    </section>
  );
};
