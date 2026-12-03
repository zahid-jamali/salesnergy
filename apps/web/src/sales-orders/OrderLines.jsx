import { formatAmount } from '../lib/money.js';
import { isNonZero } from '../quotation-view/status.js';
import { groupLines, has, lineAmounts } from './helpers.js';

const CELL = 'border border-line p-2';

/**
 * Read-only lines of a sales order, grouped by section title with the brand (a table on wider
 * screens, stacked cards on phones), then the totals. Cost and margin appear only when the API sent
 * them (it leaves them out for people without `sales.quotation.cost`).
 * @param {{ order: any }} props
 */
export function OrderLines({ order }) {
  const currency = order.currency;
  const groups = groupLines(order.lines);
  const totals = order.totals ?? {};
  const showCost = (order.lines ?? []).some((/** @type {any} */ l) => has(lineAmounts(l).cost));

  return (
    <>
      {groups.length === 0 && <p className="mb-4 text-ink-secondary">This order has no lines.</p>}
      {groups.map((g, gi) => (
        <section key={g.key} className="mb-6" aria-labelledby={`order-group-${gi}`}>
          <div className="mb-2 flex flex-wrap items-baseline gap-2">
            <h3 id={`order-group-${gi}`} className="text-lg font-bold">
              {g.title || `Section ${gi + 1}`}
            </h3>
            {g.brandName && <span className="text-ink-secondary">Brand: {g.brandName}</span>}
          </div>

          <table className="hidden w-full border-collapse text-sm sm:table">
            <thead>
              <tr className="bg-table-header">
                <th className={`${CELL} text-start`}>Description</th>
                <th className={`${CELL} text-end`}>Qty</th>
                <th className={`${CELL} text-end`}>Unit price</th>
                <th className={`${CELL} text-end`}>Discount</th>
                <th className={`${CELL} text-end`}>Tax</th>
                {showCost && <th className={`${CELL} text-end`}>Cost</th>}
                <th className={`${CELL} text-end`}>Total ({currency})</th>
              </tr>
            </thead>
            <tbody>
              {g.lines.map((/** @type {any} */ l, li) => {
                const a = lineAmounts(l);
                return (
                  <tr key={l.id ?? li}>
                    <td className={`${CELL} whitespace-pre-line`}>{l.description}</td>
                    <td className={`${CELL} text-end`}>
                      {l.quantity}
                      {l.unit ? ` ${l.unit}` : ''}
                    </td>
                    <td className={`${CELL} text-end`}>
                      {l.currency ?? currency} {formatAmount(l.unitPrice)}
                    </td>
                    <td className={`${CELL} text-end`}>
                      {isNonZero(l.discountPercent) ? `${l.discountPercent}%` : '–'}
                    </td>
                    <td className={`${CELL} text-end`}>
                      {isNonZero(l.taxRate) ? `${l.taxRate}%` : '–'}
                    </td>
                    {showCost && (
                      <td className={`${CELL} text-end`}>
                        {has(a.cost) ? formatAmount(a.cost) : 'Not set'}
                      </td>
                    )}
                    <td className={`${CELL} text-end`}>{formatAmount(a.total)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <ul className="flex flex-col gap-2 sm:hidden">
            {g.lines.map((/** @type {any} */ l, li) => {
              const a = lineAmounts(l);
              return (
                <li key={l.id ?? li} className="border border-line p-3">
                  <p className="whitespace-pre-line font-bold">{l.description}</p>
                  <dl className="mt-1 grid grid-cols-2 gap-x-3 text-sm">
                    <dt className="text-ink-secondary">Qty</dt>
                    <dd className="text-end">
                      {l.quantity}
                      {l.unit ? ` ${l.unit}` : ''}
                    </dd>
                    <dt className="text-ink-secondary">Unit price</dt>
                    <dd className="text-end">
                      {l.currency ?? currency} {formatAmount(l.unitPrice)}
                    </dd>
                    {isNonZero(l.discountPercent) && (
                      <>
                        <dt className="text-ink-secondary">Discount</dt>
                        <dd className="text-end">{l.discountPercent}%</dd>
                      </>
                    )}
                    {isNonZero(l.taxRate) && (
                      <>
                        <dt className="text-ink-secondary">Tax</dt>
                        <dd className="text-end">{l.taxRate}%</dd>
                      </>
                    )}
                    {showCost && has(a.cost) && (
                      <>
                        <dt className="text-ink-secondary">Cost</dt>
                        <dd className="text-end">{formatAmount(a.cost)}</dd>
                      </>
                    )}
                    <dt className="font-bold">Total</dt>
                    <dd className="text-end font-bold">
                      {currency} {formatAmount(a.total)}
                    </dd>
                  </dl>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <dl className="mb-6 ms-auto grid max-w-sm grid-cols-2 gap-x-4 gap-y-1 border border-line p-3">
        <dt>Subtotal</dt>
        <dd className="text-end">{formatAmount(totals.subtotal)}</dd>
        <dt>Discount</dt>
        <dd className="text-end">{formatAmount(totals.discount)}</dd>
        <dt>Net (before tax)</dt>
        <dd className="text-end">{formatAmount(totals.net)}</dd>
        <dt>Tax</dt>
        <dd className="text-end">{formatAmount(totals.tax)}</dd>
        <dt className="font-bold">Grand total</dt>
        <dd className="text-end font-bold">
          {currency} {formatAmount(totals.grandTotal)}
        </dd>
        {has(totals.cost) && (
          <>
            <dt className="text-ink-secondary">Cost</dt>
            <dd className="text-end text-ink-secondary">{formatAmount(totals.cost)}</dd>
          </>
        )}
        {totals.margin !== undefined && (
          <>
            <dt className="text-ink-secondary">Margin</dt>
            <dd className="text-end text-ink-secondary">
              {has(totals.margin) ? `${totals.margin}%` : 'No cost prices'}
            </dd>
          </>
        )}
      </dl>
    </>
  );
}
