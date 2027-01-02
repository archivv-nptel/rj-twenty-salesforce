import { t } from '@lingui/core/macro';
import { doNotTranslate } from 'twenty-shared/i18n';

type Field = Record<string, unknown>;
const isField = (v: unknown): v is Field =>
  !!v && typeof v === 'object' && !Array.isArray(v);
export function R26FormulaEditor({
  value,
  onChange,
  disabled,
}: {
  value: unknown;
  onChange: (fields: Field[]) => void;
  disabled: boolean;
}) {
  if (!Array.isArray(value) || !value.every(isField)) {
    return (
      <p role="alert">{t`Supply formula definitions in Advanced JSON.`}</p>
    );
  }
  const fields: Field[] = value;
  const update = (index: number, patch: Field) =>
    onChange(
      fields.map((field, i) => (i === index ? { ...field, ...patch } : field)),
    );
  return (
    <fieldset disabled={disabled}>
      <legend>{t`Formula fields`}</legend>
      {fields.map((field, index) => (
        <fieldset key={index}>
          <label>
            {t`Field name`}
            <input
              required
              maxLength={128}
              value={String(field.fieldName ?? '')}
              onChange={(e) => update(index, { fieldName: e.target.value })}
            />
          </label>
          <label>
            {t`Expression`}
            <input
              required
              maxLength={2048}
              data-testid={'formula-expression-' + index}
              value={String(field.expression ?? '')}
              onChange={(e) => update(index, { expression: e.target.value })}
            />
          </label>
          <label>
            {t`Result type`}
            <select
              value={String(field.returnType ?? '')}
              onChange={(e) => update(index, { returnType: e.target.value })}
            >
              {['NUMBER', 'CURRENCY', 'BOOLEAN', 'TEXT'].map((name) => (
                <option key={name} value={name}>
                  {doNotTranslate(name)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t`Dependencies, separated by commas`}
            <input
              value={
                Array.isArray(field.dependencies)
                  ? field.dependencies.join(',')
                  : ''
              }
              onChange={(e) =>
                update(index, {
                  dependencies:
                    e.target.value === '' ? [] : e.target.value.split(','),
                })
              }
            />
          </label>
          {fields.length > 1 && (
            <button
              type="button"
              data-testid={'formula-remove-' + index}
              onClick={() => onChange(fields.filter((_, i) => i !== index))}
            >{t`Remove field`}</button>
          )}
        </fieldset>
      ))}
      {fields.length < 50 && (
        <button
          type="button"
          data-testid="formula-add"
          onClick={() =>
            onChange([
              ...fields,
              {
                fieldName: '',
                expression: '',
                dependencies: [],
                returnType: 'NUMBER',
              },
            ])
          }
        >{t`Add formula`}</button>
      )}
    </fieldset>
  );
}
