// Edit a deal's details. Sends only the changed fields plus the version (goal 14).
import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { CURRENCIES, DEAL_SOURCES, updateDealSchema } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { SELECT, TextArea, apiFieldErrors, zodFieldErrors } from '../customers/common.jsx';
import { changedFields } from './words.js';

const FIELDS = [
  'title',
  'contactId',
  'value',
  'currency',
  'expectedCloseDate',
  'probability',
  'source',
  'notes',
];

/** @param {any} deal */
function startValues(deal) {
  return {
    title: deal.title ?? '',
    contactId: deal.contactId ?? '',
    value: deal.value ?? '',
    currency: deal.currency ?? 'PKR',
    expectedCloseDate: deal.expectedCloseDate ?? '',
    probability:
      deal.probability === null || deal.probability === undefined ? '' : String(deal.probability),
    source: deal.source ?? '',
    notes: deal.notes ?? '',
  };
}

/**
 * @param {{
 *   deal: any,
 *   dealWord: string,
 *   onSaved: (deal: any) => void,
 *   onCancel: () => void,
 *   onConflict: () => void,
 * }} props
 */
export function DealForm({ deal, dealWord, onSaved, onCancel, onConflict }) {
  const { api } = useAuth();
  const sourcesId = useId();
  const [form, setForm] = useState(() => startValues(deal));
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  // The customer's contact people. If the list cannot be loaded, only the current contact is offered.
  const contacts = useQuery({
    queryKey: ['customer', deal.customerId],
    queryFn: () => api.getCustomer(deal.customerId).then((/** @type {any} */ r) => r.data),
    enabled: Boolean(deal.customerId),
    retry: false,
    select: (/** @type {any} */ c) =>
      /** @type {{ id: string, fullName: string }[]} */ (c?.contacts ?? []),
  });
  const contactChoices = contacts.data
    ? contacts.data.map((p) => ({ id: p.id, name: p.fullName }))
    : deal.contactId
      ? [{ id: deal.contactId, name: deal.contactName ?? 'Current contact' }]
      : [];

  const set = (/** @type {keyof ReturnType<typeof startValues>} */ k) => (/** @type {any} */ e) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [k]: value }));
  };

  async function save() {
    setProblem('');
    const prob = form.probability.trim();
    const raw = {
      version: deal.version,
      title: form.title,
      contactId: form.contactId,
      value: form.value.trim(),
      currency: form.currency,
      expectedCloseDate: form.expectedCloseDate,
      probability: prob === '' ? undefined : Number(prob),
      source: form.source,
      notes: form.notes,
    };
    const result = updateDealSchema.safeParse(raw);
    if (!result.success) {
      const found = zodFieldErrors(result);
      if (found.probability) found.probability = 'Enter a whole number from 0 to 100.';
      setErrors(found);
      setProblem('Please fix the fields marked below.');
      return;
    }
    setErrors({});
    const body = changedFields(deal, /** @type {any} */ (result.data), FIELDS);
    if (Object.keys(body).length === 1) {
      onSaved(deal);
      return;
    }
    setBusy(true);
    try {
      const r = /** @type {any} */ (await api.updateDeal(deal.id, body));
      onSaved(r.data);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        onConflict();
        return;
      }
      const fieldErrors = apiFieldErrors(err);
      setErrors(fieldErrors);
      setProblem(
        Object.keys(fieldErrors).length ? 'Please fix the fields marked below.' : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      noValidate
      className="mb-6 flex flex-col gap-4 border border-line p-4"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <h2 className="text-lg font-bold">Edit {dealWord.toLowerCase()}</h2>
      {problem && <MessageBar kind="error">{problem}</MessageBar>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField
          label="Title"
          required
          value={form.title}
          onChange={set('title')}
          error={errors.title}
          className="sm:col-span-2"
        />

        <div className="flex flex-col gap-1">
          <label htmlFor="deal-contact" className="font-bold">
            Contact person
          </label>
          <select
            id="deal-contact"
            className={SELECT}
            value={form.contactId}
            onChange={set('contactId')}
            aria-invalid={errors.contactId ? true : undefined}
          >
            <option value="">No contact person</option>
            {contactChoices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {contacts.isPending && deal.customerId && (
            <p className="text-sm text-ink-secondary">Loading contact people…</p>
          )}
          {errors.contactId && <p className="text-sm font-bold text-error">{errors.contactId}</p>}
        </div>

        <TextField
          label="Expected close date"
          type="date"
          value={form.expectedCloseDate}
          onChange={set('expectedCloseDate')}
          error={errors.expectedCloseDate}
        />

        <TextField
          label="Value"
          inputMode="decimal"
          value={form.value}
          onChange={set('value')}
          error={errors.value}
          helper="For example 150000 or 150000.50. Leave empty if not known yet."
        />

        <div className="flex flex-col gap-1">
          <label htmlFor="deal-currency" className="font-bold">
            Currency
          </label>
          <select
            id="deal-currency"
            className={SELECT}
            value={form.currency}
            onChange={set('currency')}
          >
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          {errors.currency && <p className="text-sm font-bold text-error">{errors.currency}</p>}
        </div>

        <TextField
          label="Chance of winning (%)"
          type="number"
          min={0}
          max={100}
          step={1}
          inputMode="numeric"
          value={form.probability}
          onChange={set('probability')}
          error={errors.probability}
          helper="Changes to the stage's usual chance when the stage changes."
        />

        <div>
          <TextField
            label="Source"
            list={sourcesId}
            value={form.source}
            onChange={set('source')}
            error={errors.source}
            helper="Where this came from. Pick one or type your own."
          />
          <datalist id={sourcesId}>
            {DEAL_SOURCES.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </div>

        <TextArea
          label="Notes"
          value={form.notes}
          onChange={set('notes')}
          error={errors.notes}
          rows={4}
          className="sm:col-span-2"
        />
      </div>

      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Saving…">
          Save changes
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
