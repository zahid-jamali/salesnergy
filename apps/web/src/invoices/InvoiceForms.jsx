import { useState } from 'react';
import { Button, TextField } from '@salesnergy/ui';
import { formatAmount } from '../lib/money.js';
import {
  cleanRate,
  creditNoteDraft,
  creditableQuantity,
  docTotals,
  formFromInvoice,
  invoiceChanges,
  needsBaseRate,
} from './helpers.js';

const FORM = 'mb-6 flex flex-col gap-4 border border-line p-4';

/**
 * Change a draft invoice's dates and notes.
 * @param {{ invoice: any, busy: boolean, serverErrors: Record<string, string>, onSave: (data: any) => void, onCancel: () => void }} p
 */
export function InvoiceEditForm({ invoice, busy, serverErrors, onSave, onCancel }) {
  const [form, setForm] = useState(() => formFromInvoice(invoice));
  const [error, setError] = useState('');
  return (
    <form
      className={FORM}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const change = /** @type {any} */ (invoiceChanges(invoice, form));
        if (!change) return setError('Nothing has changed.');
        if (change.error) return setError(change.error);
        setError('');
        onSave(change);
      }}
    >
      <h2 className="text-lg font-bold">Change invoice {invoice.number}</h2>
      <TextField
        label="Invoice date"
        type="date"
        required
        value={form.invoiceDate}
        onChange={(e) => setForm({ ...form, invoiceDate: e.target.value })}
        error={serverErrors.invoiceDate}
      />
      <TextField
        label="Due date"
        type="date"
        value={form.dueDate}
        onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
        error={serverErrors.dueDate}
      />
      <div className="flex flex-col gap-1">
        <label htmlFor="invoice-notes" className="font-bold">
          Notes for the customer
        </label>
        <textarea
          id="invoice-notes"
          rows={3}
          className="border border-line bg-page p-2 text-base"
          value={form.notes}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
        />
      </div>
      {error && <p className="text-sm font-bold text-error">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Saving…">
          Save
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
          Back
        </Button>
      </div>
    </form>
  );
}

/**
 * Post a draft invoice: asks for the rate to the base currency when the invoice is in another one.
 * @param {{ invoice: any, busy: boolean, serverError?: string, onPost: (data: { version: number, baseRate?: string }) => void, onCancel: () => void }} p
 */
export function PostInvoiceForm({ invoice, busy, serverError, onPost, onCancel }) {
  const askRate = needsBaseRate(invoice);
  const [rate, setRate] = useState(invoice.baseRate ?? '');
  const [error, setError] = useState('');
  return (
    <form
      className={FORM}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        /** @type {{ version: number, baseRate?: string }} */
        const data = { version: invoice.version };
        if (askRate) {
          const clean = cleanRate(rate);
          if (!clean) return setError('Enter the exchange rate, for example 280.50.');
          data.baseRate = clean;
        }
        setError('');
        onPost(data);
      }}
    >
      <h2 className="text-lg font-bold">Post invoice {invoice.number}?</h2>
      <p>
        Posting records the invoice in the accounts and locks it. It cannot be changed afterwards; a
        mistake is fixed with a credit note.
      </p>
      <p>
        Total:{' '}
        <strong>
          {invoice.currency} {formatAmount(docTotals(invoice).total)}
        </strong>
      </p>
      {askRate && (
        <TextField
          label={`1 ${invoice.currency} = how many ${invoice.baseCurrency}?`}
          required
          inputMode="decimal"
          autoComplete="off"
          helper={`Your accounts are kept in ${invoice.baseCurrency}.`}
          value={rate}
          onChange={(e) => setRate(e.target.value)}
          error={error || serverError}
        />
      )}
      {!askRate && (error || serverError) && (
        <p className="text-sm font-bold text-error">{error || serverError}</p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Posting…">
          Post invoice
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
          Back
        </Button>
      </div>
    </form>
  );
}

/**
 * Make a credit note for some lines of a posted invoice.
 * @param {{ invoice: any, busy: boolean, onSave: (data: { invoiceId: string, lines: { invoiceLineId: string, quantity: string }[], reason: string }) => void, onCancel: () => void }} p
 */
export function CreditNoteForm({ invoice, busy, onSave, onCancel }) {
  const lines = /** @type {any[]} */ (invoice.lines ?? []);
  const [quantities, setQuantities] = useState(/** @type {Record<string, string>} */ ({}));
  const [reason, setReason] = useState('');
  const [error, setError] = useState({ text: '', lineId: '' });
  return (
    <form
      className={FORM}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const r = creditNoteDraft(lines, quantities, reason);
        if (!r.ok) return setError({ text: r.error, lineId: r.lineId ?? '' });
        setError({ text: '', lineId: '' });
        onSave({ invoiceId: invoice.id, lines: r.lines, reason: r.reason });
      }}
    >
      <h2 className="text-lg font-bold">Credit note for invoice {invoice.number}</h2>
      <p className="text-ink-secondary">
        Enter how much of each line is returned or taken off. Leave a line empty to skip it.
      </p>
      <ul className="flex flex-col gap-3">
        {lines.map((l) => {
          const max = creditableQuantity(l);
          return (
            <li key={l.id} className="border-b border-separator pb-3">
              <TextField
                label={l.description}
                inputMode="decimal"
                autoComplete="off"
                disabled={max === '0'}
                helper={max === '0' ? 'Already fully credited.' : `Up to ${max}.`}
                value={quantities[l.id] ?? ''}
                onChange={(e) => setQuantities({ ...quantities, [l.id]: e.target.value })}
                error={error.lineId === l.id ? error.text : undefined}
              />
            </li>
          );
        })}
      </ul>
      <TextField
        label="Why is it given?"
        required
        helper="For example: one laptop returned faulty."
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      {error.text && !error.lineId && <p className="text-sm font-bold text-error">{error.text}</p>}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Making…">
          Make credit note
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
          Back
        </Button>
      </div>
    </form>
  );
}
