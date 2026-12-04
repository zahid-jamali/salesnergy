import { formatAmount } from '../lib/money.js';
import { isNonZero } from '../quotation-view/status.js';
import { docLineAmounts, docTotals } from './helpers.js';

const CELL = 'border border-line p-2';

/**
 * Read-only lines and totals of an invoice or credit note (a table on wider screens, stacked cards
 * on phones).
 * @param {{ doc: any }} props
 */
export function DocLines({ doc }) {
  const currency = doc.currency ?? '';
  const lines = /** @type {any[]} */ (doc.lines ?? []);
  const totals = docTotals(doc);
  return (
    <>
      {lines.length === 0 && <p className="mb-4 text-ink-secondary">There are no lines.</p>}
      {lines.length > 0 && (
        <>
          <table className="mb-4 hidden w-full border-collapse text-sm sm:table">
            <thead>
              <tr className="bg-table-header">
                <th className={`${CELL} text-start`}>Description</th>
                <th className={`${CELL} text-end`}>Qty</th>
                <th className={`${CELL} text-end`}>Unit price</th>
                <th className={`${CELL} text-end`}>Tax</th>
                <th className={`${CELL} text-end`}>Total ({currency})</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.id ?? i}>
                  <td className={`${CELL} whitespace-pre-line`}>{l.description}</td>
                  <td className={`${CELL} text-end`}>
                    {l.quantity}
                    {l.unit ? ` ${l.unit}` : ''}
                  </td>
                  <td className={`${CELL} text-end`}>{formatAmount(l.unitPrice)}</td>
                  <td className={`${CELL} text-end`}>
                    {isNonZero(l.taxRate) ? `${l.taxRate}%` : '–'}
                  </td>
                  <td className={`${CELL} text-end`}>{formatAmount(docLineAmounts(l).total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="mb-4 flex flex-col gap-2 sm:hidden">
            {lines.map((l, i) => (
              <li key={l.id ?? i} className="border border-line p-3">
                <p className="whitespace-pre-line font-bold">{l.description}</p>
                <dl className="mt-1 grid grid-cols-2 gap-x-3 text-sm">
                  <dt className="text-ink-secondary">Qty</dt>
                  <dd className="text-end">
                    {l.quantity}
                    {l.unit ? ` ${l.unit}` : ''}
                  </dd>
                  <dt className="text-ink-secondary">Unit price</dt>
                  <dd className="text-end">{formatAmount(l.unitPrice)}</dd>
                  {isNonZero(l.taxRate) && (
                    <>
                      <dt className="text-ink-secondary">Tax</dt>
                      <dd className="text-end">{l.taxRate}%</dd>
                    </>
                  )}
                  <dt className="font-bold">Total</dt>
                  <dd className="text-end font-bold">
                    {currency} {formatAmount(docLineAmounts(l).total)}
                  </dd>
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
      <dl className="mb-6 ms-auto grid max-w-sm grid-cols-2 gap-x-4 gap-y-1 border border-line p-3">
        <dt>Before tax</dt>
        <dd className="text-end">{formatAmount(totals.net)}</dd>
        <dt>Tax</dt>
        <dd className="text-end">{formatAmount(totals.tax)}</dd>
        <dt className="font-bold">Total</dt>
        <dd className="text-end font-bold">
          {currency} {formatAmount(totals.total)}
        </dd>
      </dl>
    </>
  );
}
