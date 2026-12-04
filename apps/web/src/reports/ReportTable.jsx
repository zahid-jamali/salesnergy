// Generic report table and statement sections (goal 21). Columns are data, so API shape tweaks are cheap.
import { Button } from '@salesnergy/ui';
import { formatDate } from '../lib/dates.js';
import { CELL } from '../finance/common.jsx';
import { sourceLabel } from '../finance/helpers.js';
import { cellValue, money, withholdingLabel } from './helpers.js';

/** @param {any} value @param {import('./helpers.js').Column} col */
function show(value, col) {
  if (value === undefined || value === null || value === '') return '';
  if (col.type === 'amount') return money(value);
  if (col.type === 'date') return formatDate(String(value).slice(0, 10));
  if (col.type === 'source') return sourceLabel(String(value));
  if (col.type === 'withholding') return withholdingLabel(value);
  return String(value);
}

/**
 * A bordered table that scrolls inside its own box on small screens.
 * @param {{ columns: import('./helpers.js').Column[], rows: any[], totals?: any, totalsLabel?: string, caption?: string, busy?: boolean }} p
 */
export function ReportTable({ columns, rows, totals, totalsLabel = 'Totals', caption, busy }) {
  const firstAmount = columns.findIndex((c) => c.type === 'amount');
  const hasTotals =
    totals &&
    typeof totals === 'object' &&
    columns.some((c) => c.type === 'amount' && cellValue(totals, c) !== undefined);
  return (
    <div className="overflow-x-auto print:overflow-visible" aria-busy={busy || undefined}>
      <table className="w-full border-collapse text-sm">
        {caption && <caption className="mb-2 text-start font-bold">{caption}</caption>}
        <thead>
          <tr className="bg-table-header">
            {columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                className={`${CELL} whitespace-nowrap ${c.type === 'amount' ? 'text-end' : 'text-start'}`}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r?.id ?? i}>
              {columns.map((c) => (
                <td
                  key={c.key}
                  className={`${CELL} ${c.type === 'amount' ? 'whitespace-nowrap text-end' : ''} ${c.type === 'date' ? 'whitespace-nowrap' : ''}`}
                >
                  {show(cellValue(r, c), c)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {hasTotals && (
          <tfoot>
            <tr className="font-bold">
              {firstAmount > 0 && (
                <td className={`${CELL} text-end`} colSpan={firstAmount}>
                  {totalsLabel}
                </td>
              )}
              {columns.slice(Math.max(firstAmount, 0)).map((c) => (
                <td key={c.key} className={`${CELL} whitespace-nowrap text-end`}>
                  {c.type === 'amount' ? show(cellValue(totals, c), c) : ''}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

/**
 * Profit and loss or balance sheet: one block per section with its accounts and total.
 * @param {{ sections: ReturnType<typeof import('./helpers.js').reportSections>, compare: boolean, busy?: boolean }} p
 */
export function ReportSections({ sections, compare, busy }) {
  return (
    <div className="overflow-x-auto print:overflow-visible" aria-busy={busy || undefined}>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="bg-table-header">
            <th scope="col" className={`${CELL} text-start`}>
              Account
            </th>
            <th scope="col" className={`${CELL} text-end`}>
              Amount
            </th>
            {compare && (
              <th scope="col" className={`${CELL} text-end`}>
                Compare
              </th>
            )}
          </tr>
        </thead>
        {sections.map((s) => (
          <tbody key={s.key}>
            <tr>
              <th scope="rowgroup" colSpan={compare ? 3 : 2} className={`${CELL} text-start`}>
                {s.title}
              </th>
            </tr>
            {s.rows.length === 0 ? (
              <tr>
                <td colSpan={compare ? 3 : 2} className={`${CELL} text-ink-secondary`}>
                  Nothing in this section.
                </td>
              </tr>
            ) : (
              s.rows.map((r, i) => (
                <tr key={r?.accountId ?? r?.id ?? i}>
                  <td className={`${CELL} ps-6`}>
                    {[r?.code ?? r?.accountCode, r?.name ?? r?.accountName ?? r?.label]
                      .filter(Boolean)
                      .join(' ')}
                  </td>
                  <td className={`${CELL} whitespace-nowrap text-end`}>
                    {money(r?.amount ?? r?.balance)}
                  </td>
                  {compare && (
                    <td className={`${CELL} whitespace-nowrap text-end`}>
                      {money(r?.compareAmount ?? r?.compare)}
                    </td>
                  )}
                </tr>
              ))
            )}
            <tr className="font-bold">
              <td className={`${CELL} text-end`}>Total {s.title.toLowerCase()}</td>
              <td className={`${CELL} whitespace-nowrap text-end`}>{money(s.total)}</td>
              {compare && (
                <td className={`${CELL} whitespace-nowrap text-end`}>{money(s.compareTotal)}</td>
              )}
            </tr>
          </tbody>
        ))}
      </table>
    </div>
  );
}

/**
 * Summary lines under a statement (net profit, totals).
 * @param {{ lines: ReturnType<typeof import('./helpers.js').summaryLines>, compare: boolean }} p
 */
export function SummaryList({ lines, compare }) {
  if (lines.length === 0) return null;
  return (
    <dl className="mt-4 grid max-w-xl grid-cols-[1fr_auto] gap-x-6 gap-y-1 border border-line p-3">
      {lines.map((l) => (
        <div key={l.key} className="contents">
          <dt className="font-bold">{l.label}</dt>
          <dd className="text-end">
            {money(l.value)}
            {compare && l.compare !== undefined && (
              <span className="block text-sm text-ink-secondary">Compare: {money(l.compare)}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * "Download CSV" and "Print" buttons (hidden when printing).
 * @param {{ onDownload: () => void, downloading: boolean, disabled?: boolean }} p
 */
export function ReportActions({ onDownload, downloading, disabled }) {
  return (
    <div className="flex flex-wrap gap-3 print:hidden">
      <Button
        variant="secondary"
        busy={downloading}
        busyText="Downloading…"
        disabled={disabled}
        onClick={onDownload}
      >
        Download CSV
      </Button>
      <Button variant="secondary" disabled={disabled} onClick={() => window.print()}>
        Print
      </Button>
    </div>
  );
}
