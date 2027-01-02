import { t } from '@lingui/core/macro';
import { useState } from 'react';
import { fetchQuoteProducts, type R26ClientOptions } from '../api/r26Client';

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export function R26QuoteGrid({
  value,
  revision,
  currency,
  options,
  onChange,
  disabled,
}: {
  value: unknown;
  revision: string;
  currency: string;
  options: R26ClientOptions;
  onChange: (rows: Row[]) => void;
  disabled: boolean;
}) {
  const [catalog, setCatalog] = useState<Row[]>([]);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const rows: Row[] = Array.isArray(value) && value.every(isRow) ? value : [];
  const available = catalog.filter(
    (item) => !rows.some((row) => row.sku === item.sku),
  );
  const load = async () => {
    setLoading(true);
    setError(undefined);
    try {
      const products = await fetchQuoteProducts(revision, currency, options);
      setCatalog(products);
      onChange(
        rows.flatMap((row) => {
          const product = products.find((item) => item.sku === row.sku);
          return product ? [{ ...row, ...product }] : [];
        }),
      );
    } catch {
      setCatalog([]);
      setError(t`Pricebook unavailable. Check the version and currency.`);
    } finally {
      setLoading(false);
    }
  };
  const change = (index: number, field: string, next: string) =>
    onChange(
      rows.map((row, i) =>
        i !== index
          ? row
          : { ...row, [field]: next === '' ? '' : Number(next) },
      ),
    );
  return (
    <fieldset disabled={loading || disabled}>
      <legend>{t`Quote items`}</legend>
      <button type="button" data-testid="load-pricebook" onClick={load}>
        {loading ? t`Loading pricebook` : t`Load pricebook`}
      </button>
      {error && <p role="alert">{error}</p>}
      {available.length > 0 && rows.length < 50 && (
        <label>
          {t`Add a product`}
          <select
            data-testid="add-product"
            value=""
            onChange={(e) => {
              const selected = available.find(
                (item) => item.sku === e.target.value,
              );
              if (selected) {
                onChange([
                  ...rows,
                  { ...selected, quantity: 1, termMonths: 12, discountPct: 0 },
                ]);
              }
            }}
          >
            <option value="">{t`Choose a product`}</option>
            {available.map((item) => (
              <option key={String(item.sku)} value={String(item.sku)}>
                {String(item.productName)}
              </option>
            ))}
          </select>
        </label>
      )}
      {rows.length === 0 && (
        <p>{t`Load a pricebook and add at least one product.`}</p>
      )}
      <table>
        <thead>
          <tr>
            <th>{t`Product`}</th>
            <th>{t`Quantity`}</th>
            <th>{t`Months`}</th>
            <th>{t`Discount %`}</th>
            <th>{t`Actions`}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={String(row.sku) + index}>
              <th scope="row">
                {String(row.productName)} <code>{String(row.sku)}</code>
              </th>
              {(['quantity', 'termMonths', 'discountPct'] as const).map(
                (field) => (
                  <td key={field}>
                    <input
                      type="number"
                      required
                      aria-label={String(row.sku) + ' ' + field}
                      data-testid={'quote-' + field + '-' + index}
                      min={field === 'discountPct' ? 0 : 1}
                      max={
                        field === 'discountPct'
                          ? 50
                          : field === 'quantity'
                            ? 1000000
                            : 60
                      }
                      step={field === 'discountPct' ? 0.01 : 1}
                      value={String(row[field] ?? '')}
                      onChange={(event) =>
                        change(index, field, event.target.value)
                      }
                    />
                  </td>
                ),
              )}
              <td>
                <button
                  data-testid={'remove-product-' + index}
                  type="button"
                  onClick={() => onChange(rows.filter((_, i) => i !== index))}
                >{t`Remove product`}</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.some((row) => Number(row.discountPct) > 20) && (
        <p role="status">{t`Deal desk approval required.`}</p>
      )}
    </fieldset>
  );
}
