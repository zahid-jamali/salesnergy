import { formatAmount } from '../lib/money.js';
import { isNonZero } from '../quotation-view/status.js';

/**
 * The printed quotation body (goal 15): one table per section with its own total, then the grand
 * total. Optional sections are marked and never counted. Cost and margin are never part of `doc`.
 * @typedef {{ number: string, date: string, validUntil?: string | null, currency?: string,
 *   party: { name: string, address?: string },
 *   sections: { title: string, modeLabel: string, counted: boolean,
 *     lines: { description: string, quantity: string, unit?: string, unitPrice: string,
 *              currency?: string, discountPercent?: string, amount: string }[],
 *     totals: { subtotal: string, discount: string, tax: string, total: string } }[],
 *   rates?: string[], notes?: string, terms?: string,
 *   totals: { subtotal: string, discount: string, tax: string, grandTotal: string } }} QuotationDoc
 */

const CELL = 'border border-line p-2';

/** @param {{ doc: QuotationDoc, currency: string }} props */
export function QuotationSections({ doc, currency }) {
  const hasOptional = doc.sections.some((s) => !s.counted);
  let n = 0;
  return (
    <>
      {doc.sections.map((section, si) => {
        const showDiscount = section.lines.some((l) => l.discountPercent);
        const cols = showDiscount ? 5 : 4;
        return (
          <section key={si} className="mt-6 break-inside-avoid-page">
            <h2 className="font-bold">
              {section.title || `Section ${si + 1}`}
              {section.modeLabel && (
                <span className="ms-2 border border-line px-1 text-sm font-normal">
                  {section.modeLabel}
                </span>
              )}
            </h2>
            {/* On a phone the lines scroll sideways inside the document instead of breaking the page. */}
            <div className="mt-2 overflow-x-auto print:overflow-visible">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="bg-table-header">
                    <th className={`${CELL} text-start`}>#</th>
                    <th className={`${CELL} text-start`}>Description</th>
                    <th className={`${CELL} text-end`}>Qty</th>
                    <th className={`${CELL} text-end`}>Unit price</th>
                    {showDiscount && <th className={`${CELL} text-end`}>Discount</th>}
                    <th className={`${CELL} text-end`}>Amount ({currency})</th>
                  </tr>
                </thead>
                <tbody>
                  {section.lines.map((line, li) => {
                    n += 1;
                    return (
                      <tr key={li}>
                        <td className={CELL}>{n}</td>
                        <td className={`${CELL} whitespace-pre-line`}>{line.description}</td>
                        <td className={`${CELL} text-end`}>
                          {line.quantity}
                          {line.unit ? ` ${line.unit}` : ''}
                        </td>
                        <td className={`${CELL} text-end`}>
                          {line.currency ? `${line.currency} ` : ''}
                          {formatAmount(line.unitPrice)}
                        </td>
                        {showDiscount && (
                          <td className={`${CELL} text-end`}>
                            {line.discountPercent ? `${line.discountPercent}%` : ''}
                          </td>
                        )}
                        <td className={`${CELL} text-end`}>{formatAmount(line.amount)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  {isNonZero(section.totals.discount) && (
                    <tr>
                      <td colSpan={cols} className={`${CELL} text-end`}>
                        Discount
                      </td>
                      <td className={`${CELL} text-end`}>
                        -{formatAmount(section.totals.discount)}
                      </td>
                    </tr>
                  )}
                  <tr>
                    <td colSpan={cols} className={`${CELL} text-end`}>
                      Tax
                    </td>
                    <td className={`${CELL} text-end`}>{formatAmount(section.totals.tax)}</td>
                  </tr>
                  <tr className="font-bold">
                    <td colSpan={cols} className={`${CELL} text-end`}>
                      {section.counted ? 'Section total' : 'Section total (not included)'}
                    </td>
                    <td className={`${CELL} text-end`}>{formatAmount(section.totals.total)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        );
      })}

      <table className="ms-auto mt-6 w-full max-w-sm border-collapse text-sm">
        <tbody>
          <tr>
            <td className={CELL}>Subtotal</td>
            <td className={`${CELL} text-end`}>{formatAmount(doc.totals.subtotal)}</td>
          </tr>
          {isNonZero(doc.totals.discount) && (
            <tr>
              <td className={CELL}>Discount</td>
              <td className={`${CELL} text-end`}>-{formatAmount(doc.totals.discount)}</td>
            </tr>
          )}
          <tr>
            <td className={CELL}>Tax</td>
            <td className={`${CELL} text-end`}>{formatAmount(doc.totals.tax)}</td>
          </tr>
          <tr className="font-bold">
            <td className={CELL}>Grand total ({currency})</td>
            <td className={`${CELL} text-end`}>{formatAmount(doc.totals.grandTotal)}</td>
          </tr>
        </tbody>
      </table>
      {hasOptional && (
        <p className="mt-2 text-end text-sm">
          Optional sections are not included in the grand total.
        </p>
      )}
      {doc.rates && doc.rates.length > 0 && (
        <p className="mt-2 text-end text-sm">Exchange rates used: {doc.rates.join('; ')}</p>
      )}
    </>
  );
}
