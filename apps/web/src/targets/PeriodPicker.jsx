// Period picker for the Targets page: kind (3, 6, 12 months or custom) and the start (and end).
import { TextField } from '@salesnergy/ui';
import { TARGET_PERIOD_KINDS, periodEnd } from '@salesnergy/shared';
import { SELECT } from '../customers/common.jsx';
import { formatDate } from '../lib/dates.js';
import { PERIOD_KIND_LABELS, changeKind } from './helpers.js';

/**
 * @param {{
 *   period: import('./helpers.js').Period,
 *   onChange: (p: import('./helpers.js').Period) => void,
 * }} props
 */
export function PeriodPicker({ period, onChange }) {
  const monthValue = period.start.slice(0, 7);
  return (
    <div className="mb-2 flex flex-wrap items-end gap-3">
      <div className="mb-4 min-w-0 basis-40">
        <label htmlFor="target-period-kind" className="mb-1 block font-bold">
          Period
        </label>
        <select
          id="target-period-kind"
          className={SELECT}
          value={period.kind}
          onChange={(e) =>
            onChange(
              changeKind(period, /** @type {import('./helpers.js').PeriodKind} */ (e.target.value)),
            )
          }
        >
          {TARGET_PERIOD_KINDS.map((k) => (
            <option key={k} value={k}>
              {PERIOD_KIND_LABELS[/** @type {keyof typeof PERIOD_KIND_LABELS} */ (k)]}
            </option>
          ))}
        </select>
      </div>
      {period.kind === 'custom' ? (
        <>
          <TextField
            label="From"
            type="date"
            className="mb-4 min-w-0 basis-40"
            value={period.start}
            onChange={(e) => e.target.value && onChange({ ...period, start: e.target.value })}
          />
          <TextField
            label="To"
            type="date"
            className="mb-4 min-w-0 basis-40"
            value={period.end}
            onChange={(e) => e.target.value && onChange({ ...period, end: e.target.value })}
          />
        </>
      ) : (
        <TextField
          label="Starting month"
          type="month"
          className="mb-4 min-w-0 basis-40"
          helper={`Ends on ${formatDate(period.end)}.`}
          value={monthValue}
          onChange={(e) => {
            const v = e.target.value;
            if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) return;
            const start = `${v}-01`;
            const kind = /** @type {'3m' | '6m' | '12m'} */ (period.kind);
            onChange({ kind, start, end: periodEnd(kind, start) });
          }}
        />
      )}
    </div>
  );
}
