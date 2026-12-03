import { formatAmount } from '../lib/money.js';
import { isNonZero, sectionModeLabel } from './status.js';

const CELL = 'border border-line p-2';

/** @param {any} v */
const has = (v) => v !== undefined && v !== null && v !== '';

/**
 * Read-only sections of one quotation version: lines (a table on wider screens, stacked cards on
 * phones), section totals and the grand total. Cost and margin appear only when the API sent them
 * (it leaves them out for people without `sales.quotation.cost`).
 * @param {{ version: any }} props
 */
export function SectionsView({ version }) {
  const currency = version.currency;
  const sections = version.sections ?? [];
  const totals = version.totals ?? {};
  const showCost = sections.some((/** @type {any} */ s) =>
    (s.lines ?? []).some((/** @type {any} */ l) => has(l.costPrice)),
  );

  return (
    <>
      {sections.length === 0 && (
        <p className="mb-4 text-ink-secondary">This version has no sections yet.</p>
      )}
      {sections.map((/** @type {any} */ s, si) => {
        const counted = s.mode !== 'optional' && s.mode !== 'declined';
        const lines = s.lines ?? [];
        return (
          <section key={s.id ?? si} className="mb-6" aria-labelledby={`section-${si}`}>
            <div className="mb-2 flex flex-wrap items-baseline gap-2">
              <h3 id={`section-${si}`} className="text-lg font-bold">
                {s.title || `Section ${si + 1}`}
              </h3>
              {s.brandName && <span className="text-ink-secondary">Brand: {s.brandName}</span>}
              <span
                className={`border px-2 py-0.5 text-sm font-bold ${counted ? 'border-ink' : 'border-separator text-ink-secondary'}`}
              >
                {sectionModeLabel(s.mode)}
              </span>
            </div>

            {lines.length === 0 ? (
              <p className="text-ink-secondary">No lines in this section.</p>
            ) : (
              <>
                <table className="hidden w-full border-collapse text-sm sm:table">
                  <thead>
                    <tr className="bg-table-header">
                      <th className={`${CELL} text-start`}>Description</th>
                      <th className={`${CELL} text-end`}>Qty</th>
                      <th className={`${CELL} text-end`}>Unit price</th>
                      <th className={`${CELL} text-end`}>Discount</th>
                      <th className={`${CELL} text-end`}>Tax</th>
                      {showCost && <th className={`${CELL} text-end`}>Cost price</th>}
                      <th className={`${CELL} text-end`}>Total ({currency})</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((/** @type {any} */ l, li) => (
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
                            {has(l.costPrice)
                              ? `${l.currency ?? currency} ${formatAmount(l.costPrice)}`
                              : 'Not set'}
                          </td>
                        )}
                        <td className={`${CELL} text-end`}>{formatAmount(l.amounts?.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <ul className="flex flex-col gap-2 sm:hidden">
                  {lines.map((/** @type {any} */ l, li) => (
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
                        {showCost && has(l.costPrice) && (
                          <>
                            <dt className="text-ink-secondary">Cost price</dt>
                            <dd className="text-end">
                              {l.currency ?? currency} {formatAmount(l.costPrice)}
                            </dd>
                          </>
                        )}
                        <dt className="font-bold">Total</dt>
                        <dd className="text-end font-bold">
                          {currency} {formatAmount(l.amounts?.total)}
                        </dd>
                      </dl>
                    </li>
                  ))}
                </ul>
              </>
            )}

            <p className="mt-2 text-end">
              {isNonZero(s.totals?.discount) && (
                <span className="me-4 text-ink-secondary">
                  Discount: {formatAmount(s.totals.discount)}
                </span>
              )}
              <span className="me-4 text-ink-secondary">Tax: {formatAmount(s.totals?.tax)}</span>
              <strong>
                Section total: {currency} {formatAmount(s.totals?.total)}
              </strong>
              {!counted && <span className="block text-sm">Not added to the grand total.</span>}
            </p>
          </section>
        );
      })}

      <dl className="mb-6 ms-auto grid max-w-sm grid-cols-2 gap-x-4 gap-y-1 border border-line p-3">
        <dt>Subtotal</dt>
        <dd className="text-end">{formatAmount(totals.subtotal)}</dd>
        <dt>Discount</dt>
        <dd className="text-end">{formatAmount(totals.discount)}</dd>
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
