// "Add deal" form: pick a customer (search as you type), then contact, title, value and the rest.
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { CURRENCIES, DEAL_SOURCES, createDealSchema } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import {
  SELECT,
  TextArea,
  apiFieldErrors,
  useWords,
  zodFieldErrors,
} from '../customers/common.jsx';
import { firstOpenStage } from './helpers.js';

const START = {
  title: '',
  contactId: '',
  value: '',
  currency: 'PKR',
  expectedCloseDate: '',
  source: '',
  stageId: '',
  ownerId: '',
  notes: '',
};

/**
 * @param {{
 *   stages: any[],
 *   owners: { id: string, name: string }[] | null,
 *   words: ReturnType<typeof import('./common.jsx').useDealWords>,
 *   onSaved: (deal: any) => void,
 *   onCancel: () => void,
 * }} props
 * `owners` is given only when the user may give the deal to someone else (crm.deal.assign).
 */
export function DealForm({ stages, owners, words, onSaved, onCancel }) {
  const { api } = useAuth();
  const cw = useWords();
  const [customer, setCustomer] = useState(
    /** @type {{ id: string, name: string } | null} */ (null),
  );
  const [form, setForm] = useState(START);
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const openStages = stages.filter((s) => s.kind === 'open');
  const stageId = form.stageId || firstOpenStage(stages)?.id || '';

  const contacts = useQuery({
    queryKey: ['customer', customer?.id],
    queryFn: () => api.getCustomer(customer?.id).then((/** @type {any} */ r) => r.data),
    enabled: Boolean(customer),
  });
  const contactList = /** @type {any[]} */ (contacts.data?.contacts ?? []);

  const set = (/** @type {keyof typeof START} */ k) => (/** @type {any} */ e) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [k]: value }));
  };

  /** @param {{ id: string, name: string } | null} c */
  function pickCustomer(c) {
    setCustomer(c);
    setForm((f) => ({ ...f, contactId: '' }));
    setErrors((e) => ({ ...e, customerId: '' }));
  }

  async function save() {
    setProblem('');
    /** @type {Record<string, any>} */
    const input = {
      ...form,
      customerId: customer?.id ?? '',
      stageId: stageId || undefined,
      ownerId: owners && form.ownerId ? form.ownerId : undefined,
    };
    const result = createDealSchema.safeParse(input);
    const found = result.success ? {} : zodFieldErrors(result);
    if (!customer) found.customerId = `Pick a ${cw.customerLc}.`;
    else if (found.customerId) found.customerId = `Pick the ${cw.customerLc} again.`;
    setErrors(found);
    if (!result.success || Object.keys(found).length) {
      setProblem('Please fix the fields marked below.');
      return;
    }
    setBusy(true);
    try {
      const r = /** @type {any} */ (await api.createDeal(result.data));
      onSaved(r.data);
    } catch (err) {
      setErrors((e) => ({ ...e, ...apiFieldErrors(err) }));
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="mb-6 flex flex-col gap-4 border border-line p-4"
    >
      <h2 className="text-lg font-bold">Add a {words.dealLc}</h2>
      {problem && <MessageBar kind="error">{problem}</MessageBar>}

      <CustomerPicker
        label={cw.customer}
        customer={customer}
        onPick={pickCustomer}
        error={errors.customerId}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField
          label="Title"
          required
          autoComplete="off"
          helper="For example: 20 laptops for head office."
          value={form.title}
          onChange={set('title')}
          error={errors.title}
          className="sm:col-span-2"
        />
        {customer && (
          <div>
            <label htmlFor="deal-contact" className="mb-1 block font-bold">
              {cw.contact}
            </label>
            <select
              id="deal-contact"
              className={SELECT}
              value={form.contactId}
              onChange={set('contactId')}
              disabled={contacts.isPending}
              aria-describedby={errors.contactId ? 'deal-contact-error' : undefined}
            >
              <option value="">
                {contacts.isPending
                  ? 'Loading…'
                  : contactList.length
                    ? 'Not chosen'
                    : `No ${cw.contactLc}s yet`}
              </option>
              {contactList.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.fullName}
                  {p.designation ? ` (${p.designation})` : ''}
                </option>
              ))}
            </select>
            {errors.contactId && (
              <p id="deal-contact-error" className="text-sm font-bold text-error">
                {errors.contactId}
              </p>
            )}
          </div>
        )}
        <div className="flex gap-2">
          <TextField
            label="Value"
            inputMode="decimal"
            autoComplete="off"
            helper="For example 150000 or 150000.50."
            value={form.value}
            onChange={set('value')}
            error={errors.value}
            className="min-w-0 flex-1"
          />
          <div className="w-28">
            <label htmlFor="deal-currency" className="mb-1 block font-bold">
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
          </div>
        </div>
        <TextField
          label="Expected close date"
          type="date"
          value={form.expectedCloseDate}
          onChange={set('expectedCloseDate')}
          error={errors.expectedCloseDate}
        />
        <TextField
          label="Source"
          list="deal-sources"
          autoComplete="off"
          helper="Where did this come from? Pick one or type your own."
          value={form.source}
          onChange={set('source')}
          error={errors.source}
        />
        <datalist id="deal-sources">
          {DEAL_SOURCES.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        {openStages.length > 0 && (
          <div>
            <label htmlFor="deal-stage" className="mb-1 block font-bold">
              Stage
            </label>
            <select id="deal-stage" className={SELECT} value={stageId} onChange={set('stageId')}>
              {openStages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            {errors.stageId && <p className="text-sm font-bold text-error">{errors.stageId}</p>}
          </div>
        )}
        {owners && (
          <div>
            <label htmlFor="deal-owner" className="mb-1 block font-bold">
              Owner (salesperson)
            </label>
            <select
              id="deal-owner"
              className={SELECT}
              value={form.ownerId}
              onChange={set('ownerId')}
            >
              <option value="">Me</option>
              {owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            {errors.ownerId && <p className="text-sm font-bold text-error">{errors.ownerId}</p>}
          </div>
        )}
      </div>
      <TextArea label="Notes" value={form.notes} onChange={set('notes')} error={errors.notes} />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Saving…">
          Save {words.dealLc}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * Search customers as you type and pick one.
 * @param {{
 *   label: string,
 *   customer: { id: string, name: string } | null,
 *   onPick: (c: { id: string, name: string } | null) => void,
 *   error?: string,
 * }} props
 */
function CustomerPicker({ label, customer, onPick, error }) {
  const { api } = useAuth();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const results = useQuery({
    queryKey: ['customers', { search, status: 'active', page: 1, pick: true }],
    queryFn: () => api.listCustomers({ search, status: 'active', page: 1, pageSize: 8 }),
    enabled: !customer && search.length >= 2,
  });
  const found = /** @type {any[]} */ (results.data?.data ?? []);

  if (customer) {
    return (
      <div>
        <p className="mb-1 font-bold">
          {label}
          <span aria-hidden="true" className="ms-1">
            *
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <span className="break-words">{customer.name}</span>
          <Button variant="link" onClick={() => onPick(null)}>
            Change
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <TextField
        label={label}
        required
        type="search"
        autoComplete="off"
        helper={`Type at least 2 letters of the ${label.toLowerCase()} name, then pick one.`}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        error={error}
      />
      {search.length >= 2 && (
        <div className="mt-2" aria-live="polite">
          {results.isPending && <p className="text-ink-secondary">Searching…</p>}
          {results.isError && <p className="text-error">{errorMessage(results.error)}</p>}
          {results.isSuccess && found.length === 0 && (
            <p className="text-ink-secondary">
              Nothing found for "{search}". Check the spelling, or add the {label.toLowerCase()}{' '}
              first.
            </p>
          )}
          {found.length > 0 && (
            <ul className="flex flex-col border-t border-line">
              {found.map((c) => (
                <li key={c.id} className="border-b border-line">
                  <button
                    type="button"
                    className="min-h-[44px] w-full px-2 py-2 text-start hover:bg-table-header"
                    onClick={() => onPick({ id: c.id, name: c.name })}
                  >
                    <span className="block break-words font-bold">{c.name}</span>
                    {(c.city || c.ownerName) && (
                      <span className="block break-words text-sm text-ink-secondary">
                        {[c.city, c.ownerName && `Owner: ${c.ownerName}`]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
