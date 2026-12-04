import { DOCUMENT_TYPE_LABELS } from '@salesnergy/shared';
import { formatAmount } from '../lib/money.js';
import { formatDate } from '../lib/dates.js';
import { QuotationSections } from './QuotationSections.jsx';

/**
 * One printable business document (quotation, invoice, ...). Everything a company typed is shown as
 * plain text (React escapes it); line breaks in terms and bank details are kept.
 * Used now for the template preview and later by the real documents (goals 15 to 19).
 * @param {{
 *   docType: string,
 *   template: any,
 *   company: any,
 *   doc: { number: string, date: string, party: { name: string, address?: string },
 *          lines: { description: string, quantity: number, unitPrice: string, amount: string }[],
 *          subtotal: string, taxRate: string, tax: string, total: string }
 *        | import('./QuotationSections.jsx').QuotationDoc,
 *   logoUrl?: string | null,
 *   signatureUrl?: string | null,
 * }} props
 *
 * A quotation (goal 15) passes `doc.sections` instead of `doc.lines`: one table per section, optional
 * sections marked as not counted, then the grand total. Without `sections` the flat layout is unchanged.
 */
export function DocumentLayout({
  docType,
  template,
  company,
  doc,
  logoUrl = null,
  signatureUrl = null,
}) {
  const q = /** @type {any} */ (doc);
  const currency = q.currency ?? company.currency ?? 'PKR';
  const showPrices = docType !== 'delivery_note';
  const terms = q.terms || template.terms;
  return (
    <article className="sn-document mx-auto w-full max-w-[210mm] border border-line bg-page p-4 text-ink sm:p-8 print:border-0 print:p-0">
      <header className="flex flex-wrap items-start justify-between gap-6 border-b-2 border-line pb-4">
        <div className="flex items-start gap-4">
          {template.showLogo && logoUrl && (
            <img src={logoUrl} alt="" className="h-16 w-auto max-w-40 object-contain" />
          )}
          <div>
            <p className="font-heading text-xl font-bold">{company.name}</p>
            {company.legalName !== company.name && <p>{company.legalName}</p>}
            <p className="text-sm">{[company.address, company.city].filter(Boolean).join(', ')}</p>
            <p className="text-sm">{[company.phone, company.email].filter(Boolean).join(' · ')}</p>
            {(company.ntn || company.strn) && (
              <p className="text-sm">
                {company.ntn && <>NTN: {company.ntn}</>}
                {company.ntn && company.strn && ' · '}
                {company.strn && <>STRN: {company.strn}</>}
              </p>
            )}
          </div>
        </div>
        <div className="text-end">
          <h1 className="font-heading text-2xl font-bold tracking-wide">{template.headerTitle}</h1>
          <p>
            <span className="text-ink-secondary">
              {DOCUMENT_TYPE_LABELS[docType] ?? 'Number'} no.{' '}
            </span>
            <strong>{doc.number}</strong>
          </p>
          <p>
            <span className="text-ink-secondary">Date </span>
            {formatDate(doc.date, company.dateFormat)}
          </p>
          {q.dueDate && (
            <p>
              <span className="text-ink-secondary">Due date </span>
              {formatDate(q.dueDate, company.dateFormat)}
            </p>
          )}
          {q.validUntil && (
            <p>
              <span className="text-ink-secondary">Valid until </span>
              {formatDate(q.validUntil, company.dateFormat)}
            </p>
          )}
        </div>
      </header>

      <section className="mt-4">
        <p className="text-sm font-bold uppercase text-ink-secondary">
          {docType === 'purchase_order' ? 'Supplier' : 'Customer'}
        </p>
        <p className="font-bold">{doc.party.name}</p>
        {doc.party.address && <p>{doc.party.address}</p>}
      </section>

      {template.introNote && <p className="mt-4 whitespace-pre-line">{template.introNote}</p>}

      {q.sections ? (
        <QuotationSections doc={q} currency={currency} />
      ) : (
        /* On a phone the lines scroll sideways inside the document instead of breaking the page. */
        <div className="mt-4 overflow-x-auto print:overflow-visible">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-table-header">
                <th className="border border-line p-2 text-start">#</th>
                <th className="border border-line p-2 text-start">Description</th>
                <th className="border border-line p-2 text-end">Qty</th>
                {showPrices && (
                  <th className="border border-line p-2 text-end">Unit price ({currency})</th>
                )}
                {showPrices && (
                  <th className="border border-line p-2 text-end">Amount ({currency})</th>
                )}
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((line, i) => (
                <tr key={i}>
                  <td className="border border-line p-2">{i + 1}</td>
                  <td className="border border-line p-2">{line.description}</td>
                  <td className="border border-line p-2 text-end">{line.quantity}</td>
                  {showPrices && (
                    <td className="border border-line p-2 text-end">
                      {formatAmount(line.unitPrice)}
                    </td>
                  )}
                  {showPrices && (
                    <td className="border border-line p-2 text-end">{formatAmount(line.amount)}</td>
                  )}
                </tr>
              ))}
            </tbody>
            {showPrices && (
              <tfoot>
                <tr>
                  <td colSpan={4} className="border border-line p-2 text-end">
                    Subtotal
                  </td>
                  <td className="border border-line p-2 text-end">{formatAmount(doc.subtotal)}</td>
                </tr>
                <tr>
                  <td colSpan={4} className="border border-line p-2 text-end">
                    Sales tax{doc.taxRate ? ` (${doc.taxRate}%)` : ''}
                  </td>
                  <td className="border border-line p-2 text-end">{formatAmount(doc.tax)}</td>
                </tr>
                <tr className="font-bold">
                  <td colSpan={4} className="border border-line p-2 text-end">
                    Total ({currency})
                  </td>
                  <td className="border border-line p-2 text-end">{formatAmount(doc.total)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}

      {q.notes && <p className="mt-4 whitespace-pre-line">{q.notes}</p>}

      <div className="mt-6 grid gap-6 sm:grid-cols-2 print:grid-cols-2">
        {terms && (
          <section>
            <h2 className="font-bold">Terms</h2>
            <p className="whitespace-pre-line text-sm">{terms}</p>
          </section>
        )}
        {template.bankDetails && (
          <section>
            <h2 className="font-bold">Bank details</h2>
            <p className="whitespace-pre-line text-sm">{template.bankDetails}</p>
          </section>
        )}
      </div>

      {(template.signatoryName || signatureUrl) && (
        <section className="mt-10 flex justify-end">
          <div className="min-w-56 text-center">
            {signatureUrl && (
              <img src={signatureUrl} alt="" className="mx-auto h-14 w-auto object-contain" />
            )}
            <div className="mt-2 border-t border-line pt-1">
              <p className="font-bold">{template.signatoryName}</p>
              {template.signatoryTitle && <p className="text-sm">{template.signatoryTitle}</p>}
            </div>
          </div>
        </section>
      )}

      {template.footerNote && (
        <footer className="mt-8 border-t border-separator pt-2 text-center text-sm text-ink-secondary">
          {template.footerNote}
        </footer>
      )}
    </article>
  );
}
