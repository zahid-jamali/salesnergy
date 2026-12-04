import { formatDate } from '../lib/dates.js';
import { formatAmount } from '../lib/money.js';
import { AMOUNT_INPUT } from './common.jsx';
import { needsRate } from './helpers.js';

/**
 * Open invoices or bills with a tick box, the amount to settle and the withholding tax deducted.
 * Ticking a row fills in the whole open amount.
 * @param {{
 *   docs: any[], rows: Record<string, import('./helpers.js').AllocationRow>,
 *   onChange: (id: string, change: Partial<import('./helpers.js').AllocationRow>) => void,
 *   word: string, withRate?: boolean,
 * }} p
 */
export function AllocationList({ docs, rows, onChange, word, withRate = false }) {
  return (
    <ul className="flex flex-col border-t border-line">
      {docs.map((d) => {
        const row = rows[d.id];
        if (!row) return null;
        const name = d.number || `Draft ${word}`;
        const foreign = withRate && needsRate(d);
        return (
          <li key={d.id} className="border-b border-line py-3">
            <label className="flex min-h-[44px] items-start gap-3">
              <input
                type="checkbox"
                className="mt-1 h-5 w-5 shrink-0"
                checked={row.selected}
                onChange={(e) => onChange(d.id, { selected: e.target.checked })}
              />
              <span className="min-w-0 flex-1">
                <span className="block font-bold">{name}</span>
                <span className="block text-sm text-ink-secondary">
                  {[
                    d.vendorBillNumber && `Vendor bill ${d.vendorBillNumber}`,
                    (d.invoiceDate || d.billDate) && formatDate(d.invoiceDate || d.billDate),
                    d.dueDate && `due ${formatDate(d.dueDate)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <span className="text-end">
                <span className="block text-sm text-ink-secondary">Still open</span>
                <span className="block font-bold">
                  {d.currency} {formatAmount(d.openAmount)}
                </span>
              </span>
            </label>
            {row.selected && (
              <div className="mt-2 grid grid-cols-1 gap-2 ps-8 sm:grid-cols-3">
                <label className="block">
                  <span className="mb-1 block text-sm font-bold">
                    Amount{d.currency ? ` (${d.currency})` : ''}
                  </span>
                  <input
                    className={AMOUNT_INPUT}
                    inputMode="decimal"
                    autoComplete="off"
                    value={row.amount}
                    onChange={(e) => onChange(d.id, { amount: e.target.value })}
                  />
                </label>
                {foreign && (
                  <label className="block">
                    <span className="mb-1 block text-sm font-bold">Exchange rate today</span>
                    <input
                      className={AMOUNT_INPUT}
                      inputMode="decimal"
                      autoComplete="off"
                      value={row.rate}
                      onChange={(e) => onChange(d.id, { rate: e.target.value })}
                    />
                  </label>
                )}
                <label className="block">
                  <span className="mb-1 block text-sm font-bold">Withholding tax deducted</span>
                  <input
                    className={AMOUNT_INPUT}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="0"
                    value={row.withholding}
                    onChange={(e) => onChange(d.id, { withholding: e.target.value })}
                  />
                </label>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
