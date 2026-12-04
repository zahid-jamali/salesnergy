import { Button } from '@salesnergy/ui';
import { AccountSelect } from '../finance/common.jsx';
import { formatAmount } from '../lib/money.js';
import { AMOUNT_INPUT, INPUT } from './common.jsx';

/**
 * Editable lines of a bill (description, account, quantity, price, tax) or an expense (account,
 * description, amount, tax). Stacked on phones, one row on wider screens.
 * @param {{
 *   kind: 'bill' | 'expense', lines: any[], accounts: any[],
 *   onChange: (lines: any[]) => void, makeLine: () => any,
 * }} p
 */
export function LineEditor({ kind, lines, accounts, onChange, makeLine }) {
  /** @param {number} i @param {object} change */
  const setLine = (i, change) => onChange(lines.map((l, n) => (n === i ? { ...l, ...change } : l)));
  const bill = kind === 'bill';
  return (
    <fieldset className="border border-separator p-3">
      <legend className="px-1 font-bold">Lines</legend>
      <ol className="flex flex-col gap-3">
        {lines.map((l, i) => (
          <li
            key={l.key}
            className={`grid grid-cols-2 gap-2 border-b border-separator pb-3 ${
              bill ? 'sm:grid-cols-[3fr_1fr_1fr_1fr_auto]' : 'sm:grid-cols-[3fr_1fr_1fr_auto]'
            }`}
          >
            <div className="col-span-2 flex flex-col gap-2 sm:col-span-1">
              <AccountSelect
                ariaLabel={`Account, line ${i + 1}`}
                value={l.accountId}
                accounts={accounts}
                onChange={(id) => setLine(i, { accountId: id })}
              />
              <input
                aria-label={`Description, line ${i + 1}`}
                placeholder={bill ? 'What is it for?' : 'Description (optional)'}
                className={INPUT}
                value={l.description}
                onChange={(e) => setLine(i, { description: e.target.value })}
              />
            </div>
            {bill ? (
              <>
                <label className="block">
                  <span className="block text-sm sm:sr-only">Quantity</span>
                  <input
                    aria-label={`Quantity, line ${i + 1}`}
                    placeholder="Qty"
                    inputMode="decimal"
                    autoComplete="off"
                    className={AMOUNT_INPUT}
                    value={l.quantity}
                    onChange={(e) => setLine(i, { quantity: e.target.value })}
                  />
                </label>
                <label className="block">
                  <span className="block text-sm sm:sr-only">Unit price</span>
                  <input
                    aria-label={`Unit price, line ${i + 1}`}
                    placeholder="Price"
                    inputMode="decimal"
                    autoComplete="off"
                    className={AMOUNT_INPUT}
                    value={l.unitPrice}
                    onChange={(e) => setLine(i, { unitPrice: e.target.value })}
                  />
                </label>
              </>
            ) : (
              <label className="block">
                <span className="block text-sm sm:sr-only">Amount before tax</span>
                <input
                  aria-label={`Amount before tax, line ${i + 1}`}
                  placeholder="Amount"
                  inputMode="decimal"
                  autoComplete="off"
                  className={AMOUNT_INPUT}
                  value={l.amount}
                  onChange={(e) => setLine(i, { amount: e.target.value })}
                />
              </label>
            )}
            <label className="block">
              <span className="block text-sm sm:sr-only">Input tax %</span>
              <input
                aria-label={`Input tax percent, line ${i + 1}`}
                placeholder="Tax %"
                inputMode="decimal"
                autoComplete="off"
                className={AMOUNT_INPUT}
                value={l.taxRate}
                onChange={(e) => setLine(i, { taxRate: e.target.value })}
              />
            </label>
            <Button
              type="button"
              variant="link"
              disabled={lines.length <= 1}
              onClick={() => onChange(lines.filter((_, n) => n !== i))}
            >
              Remove
            </Button>
          </li>
        ))}
      </ol>
      <Button
        type="button"
        variant="secondary"
        className="mt-3"
        onClick={() => onChange([...lines, makeLine()])}
      >
        Add line
      </Button>
    </fieldset>
  );
}

/**
 * Read-only lines of a bill or expense, with the account on each line.
 * @param {{ lines: any[], currency?: string }} p
 */
export function LineList({ lines, currency = '' }) {
  if (lines.length === 0) return <p className="mb-4 text-ink-secondary">There are no lines.</p>;
  return (
    <ul className="mb-4 flex flex-col border-t border-line">
      {lines.map((l, i) => {
        const account = [l.accountCode, l.accountName].filter(Boolean).join(' · ');
        const qty = (l.quantity ?? null) !== null && (l.unitPrice ?? null) !== null;
        return (
          <li key={l.id ?? i} className="flex flex-wrap gap-x-4 border-b border-line py-2">
            <span className="min-w-0 flex-1">
              <span className="block whitespace-pre-line font-bold">
                {l.description || account || 'Line'}
              </span>
              <span className="block text-sm text-ink-secondary">
                {[
                  l.description && account,
                  qty && `${l.quantity} × ${formatAmount(l.unitPrice)}`,
                  (l.taxRate ?? null) !== null &&
                    !/^0*(\.0*)?$/.test(String(l.taxRate)) &&
                    `tax ${l.taxRate}%`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            <span className="text-end">
              {currency} {formatAmount(l.totalAmount ?? l.lineTotal ?? l.amount ?? l.netAmount)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
