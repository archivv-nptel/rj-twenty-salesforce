import { t } from '@lingui/core/macro';
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { getDatedFxRate, type R26ClientOptions } from '../api/r26Client';

type Fields = Record<string, string | number | boolean>;
export function R26FxPicker({
  fields,
  setFields,
  options,
  disabled,
}: {
  fields: Fields;
  setFields: Dispatch<SetStateAction<Fields>>;
  options?: R26ClientOptions;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [fields]);
  async function choose(fxRateSource: 'ECB' | 'FED') {
    setBusy(true);
    setFailed(false);
    try {
      const lockedFxRate = await getDatedFxRate(
        {
          fxRateSource,
          sourceCurrency: String(fields.sourceCurrency).toUpperCase(),
          baseCurrency: String(fields.baseCurrency).toUpperCase(),
          fxRateDate: String(fields.fxRateDate),
        },
        options,
      );
      setFields((current) =>
        current === fields
          ? { ...current, lockedFxRate, fxRateSource }
          : current,
      );
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={disabled || busy}>
      <legend>{t`Fetch the closing rate for this date and currency pair`}</legend>
      <button
        type="button"
        data-testid="fx-ecb"
        onClick={() => void choose('ECB')}
      >{t`Use ECB rate`}</button>
      <button
        type="button"
        onClick={() => void choose('FED')}
      >{t`Use Federal Reserve rate`}</button>
      {failed && (
        <p role="alert">{t`Quote unavailable. The existing rate is unchanged.`}</p>
      )}
    </fieldset>
  );
}
