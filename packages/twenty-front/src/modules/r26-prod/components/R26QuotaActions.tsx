import { t } from '@lingui/core/macro';
import { doNotTranslate } from 'twenty-shared/i18n';
import { useState } from 'react';
import {
  type R26ControlPanelRecord,
  type R26FeatureControlPanelProps,
} from './R26FeatureControlPanel';

export function R26QuotaActions({
  record,
  onUpdate,
  disabled,
}: {
  record: R26ControlPanelRecord;
  onUpdate: NonNullable<R26FeatureControlPanelProps['onUpdate']>;
  disabled: boolean;
}) {
  const [action, setAction] = useState('lead');
  const [source, setSource] = useState('');
  const [revision, setRevision] = useState('1');
  const [geo, setGeo] = useState(String(record.payload.sampleLeadGeo ?? ''));
  const [segment, setSegment] = useState(
    String(record.payload.sampleLeadSegment ?? ''),
  );
  return (
    <details>
      <summary data-testid="quota-actions">{t`Route a lead or reconcile a deal`}</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const route = { leadGeo: geo, leadSegment: segment };
          const entryId = crypto.randomUUID();
          const payload =
            action === 'lead'
              ? { lead: { leadId: source, ...route } }
              : action === 'credit'
                ? {
                    closedDeal: {
                      allocationId: source,
                      allocationVersion: Number(revision),
                      entryId,
                      ...route,
                    },
                  }
                : { posting: { kind: 'REVERSE', entryId, reverses: source } };
          void onUpdate(record.id, payload, record.version);
        }}
      >
        <fieldset disabled={disabled}>
          <label>
            {t`Action`}
            <select
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setSource('');
              }}
            >
              <option value="lead">{t`Assign lead`}</option>
              <option value="credit">{t`Credit closed allocation`}</option>
              <option value="reverse">{t`Reverse entry`}</option>
            </select>
          </label>
          <label>
            {action === 'lead'
              ? t`Lead ID`
              : action === 'credit'
                ? t`Closed allocation ID`
                : t`Original entry ID`}
            <input
              required
              maxLength={100}
              data-testid="quota-source"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
          </label>
          {action === 'credit' && (
            <label>
              {t`Allocation version`}
              <input
                type="number"
                min={1}
                required
                value={revision}
                onChange={(e) => setRevision(e.target.value)}
              />
            </label>
          )}
          {action !== 'reverse' && (
            <>
              <label>
                {t`Geography`}
                <input
                  required
                  minLength={2}
                  maxLength={32}
                  value={geo}
                  onChange={(e) => setGeo(e.target.value)}
                />
              </label>
              <label>
                {t`Segment`}
                <select
                  value={segment}
                  onChange={(e) => setSegment(e.target.value)}
                >
                  <option
                    value={doNotTranslate('SMB')}
                  >{t`Small business`}</option>
                  <option
                    value={doNotTranslate('MID_MARKET')}
                  >{t`Mid-market`}</option>
                  <option
                    value={doNotTranslate('ENTERPRISE')}
                  >{t`Enterprise`}</option>
                  <option
                    value={doNotTranslate('STRATEGIC')}
                  >{t`Strategic`}</option>
                </select>
              </label>
            </>
          )}
          <button
            type="submit"
            data-testid="quota-submit"
          >{t`Apply action`}</button>
        </fieldset>
      </form>
    </details>
  );
}
