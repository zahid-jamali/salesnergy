// Add or edit a customer, with a live "possible duplicate" warning and the 409 answers from the API.
import { useEffect, useState } from 'react';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { createCustomerSchema, updateCustomerSchema } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import {
  REQUIRED_BY_COMPANY,
  SELECT,
  TextArea,
  apiFieldErrors,
  describeMatch,
  duplicateMatches,
  useFieldRules,
  useWords,
  zodFieldErrors,
} from './common.jsx';

const FIELDS = /** @type {const} */ ([
  'name',
  'phone',
  'email',
  'city',
  'ntn',
  'strn',
  'website',
  'industry',
  'address',
  'notes',
]);
/** Fields the company UI config may hide or make required. */
const OPTIONAL = ['ntn', 'strn', 'website', 'industry'];
const CHECKED = /** @type {const} */ (['name', 'phone', 'email', 'ntn']);

/** @param {any} [customer] */
function startValues(customer) {
  return /** @type {Record<(typeof FIELDS)[number], string>} */ (
    Object.fromEntries(FIELDS.map((f) => [f, customer?.[f] ?? '']))
  );
}

/**
 * @param {{
 *   customer?: any,
 *   owners?: { id: string, name: string }[] | null,
 *   onSaved: (customer: any) => void,
 *   onCancel: () => void,
 *   onConflict?: () => void,
 * }} props
 * `owners` is given only when the user may choose the owner (crm.customer.assign) on a new customer.
 */
export function CustomerForm({ customer, owners, onSaved, onCancel, onConflict }) {
  const { api } = useAuth();
  const words = useWords();
  const rules = useFieldRules('customer');
  const [form, setForm] = useState(() => startValues(customer));
  const [ownerId, setOwnerId] = useState('');
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [problem, setProblem] = useState('');
  const [matches, setMatches] = useState(/** @type {any[]} */ ([]));
  const [blocked, setBlocked] = useState(/** @type {any[] | null} */ (null));
  const [busy, setBusy] = useState(false);

  // Live duplicate hint while typing (debounced). Only fields that are filled in (and, when editing,
  // changed) are checked; the server checks again on save.
  const query = Object.fromEntries(
    CHECKED.map((k) => {
      const v = form[k].trim();
      const changed = !customer || v !== (customer[k] ?? '');
      const long = k === 'name' ? v.length >= 3 : v.length > 0;
      return [k, changed && long ? v : undefined];
    }).filter(([, v]) => v),
  );
  const queryKey = JSON.stringify(query);
  const hasQuery = Object.keys(query).length > 0;
  useEffect(() => {
    if (queryKey === '{}') return undefined;
    let stale = false;
    const timer = setTimeout(() => {
      api
        .checkCustomerDuplicates({ ...JSON.parse(queryKey), excludeId: customer?.id })
        .then((/** @type {any} */ r) => !stale && setMatches(r.data ?? []))
        .catch(() => !stale && setMatches([]));
    }, 400);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [api, customer?.id, queryKey]);
  const hints = hasQuery ? matches : [];

  const set = (/** @type {(typeof FIELDS)[number]} */ k) => (/** @type {any} */ e) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [k]: value }));
    setBlocked(null);
  };

  /** Validates with the shared schema and the company's required fields. Returns the body or null. */
  function buildBody() {
    const values = { ...form };
    const result = customer
      ? updateCustomerSchema.safeParse({ ...values, version: customer.version })
      : createCustomerSchema.safeParse(values);
    const found = result.success ? {} : zodFieldErrors(result);
    for (const k of OPTIONAL) {
      if (
        rules.shown(k) &&
        rules.required(k) &&
        !values[/** @type {keyof typeof values} */ (k)].trim()
      )
        found[k] ??= REQUIRED_BY_COMPANY;
    }
    setErrors(found);
    if (!result.success || Object.keys(found).length) return null;
    const data = /** @type {Record<string, any>} */ (result.data);
    delete data.allowDuplicate;
    if (!customer) {
      if (owners && ownerId) data.ownerId = ownerId;
      return data;
    }
    // Editing: send only what changed, plus the version we started from.
    /** @type {Record<string, any>} */
    const changes = { version: customer.version };
    for (const k of FIELDS) {
      if ((data[k] ?? null) !== (customer[k] ?? null)) changes[k] = data[k];
    }
    return changes;
  }

  /** @param {boolean} allowDuplicate */
  async function save(allowDuplicate) {
    setProblem('');
    const body = buildBody();
    if (!body) {
      setProblem('Please fix the fields marked below.');
      return;
    }
    if (customer && Object.keys(body).length === 1) {
      onSaved(customer);
      return;
    }
    setBusy(true);
    try {
      const payload = allowDuplicate ? { ...body, allowDuplicate: true } : body;
      const r = customer
        ? await api.updateCustomer(customer.id, payload)
        : await api.createCustomer(payload);
      onSaved(/** @type {any} */ (r).data);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'POSSIBLE_DUPLICATE') {
        setBlocked(duplicateMatches(err));
      } else if (err instanceof ApiError && err.code === 'NTN_TAKEN') {
        setErrors((e) => ({ ...e, ntn: err.message }));
        setProblem(err.message);
      } else if (err instanceof ApiError && err.code === 'VERSION_CONFLICT' && onConflict) {
        onConflict();
      } else {
        setErrors((e) => ({ ...e, ...apiFieldErrors(err) }));
        setProblem(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  }

  /** @param {(typeof FIELDS)[number]} k @param {string} label @param {object} [extra] */
  const field = (k, label, extra = {}) =>
    rules.shown(k) && (
      <TextField
        label={label}
        required={k === 'name' || rules.required(k)}
        value={form[k]}
        onChange={set(k)}
        error={errors[k]}
        {...extra}
      />
    );

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save(false);
      }}
      className="mb-6 flex flex-col gap-4 border border-line p-4"
    >
      <h2 className="text-lg font-bold">
        {customer ? `Edit ${customer.name}` : `Add a ${words.customerLc}`}
      </h2>
      {problem && <MessageBar kind="error">{problem}</MessageBar>}
      {blocked ? (
        <MessageBar kind="warning">
          This {words.customerLc} may already exist:
          <ul className="my-2 list-disc ps-6">
            {blocked.map((m) => (
              <li key={m.id}>{describeMatch(m)}</li>
            ))}
          </ul>
          Check with the owner first. If it is a different company, you can still save it.
          <span className="mt-2 flex flex-wrap gap-3">
            <Button variant="secondary" busy={busy} busyText="Saving…" onClick={() => save(true)}>
              Save anyway
            </Button>
          </span>
        </MessageBar>
      ) : (
        hints.length > 0 && (
          <MessageBar kind="warning">
            {hints.map((m) => (
              <span key={m.id} className="block">
                Possible duplicate: {describeMatch(m)}
              </span>
            ))}
          </MessageBar>
        )
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {field('name', `${words.customer} name`, { autoComplete: 'off' })}
        {field('phone', 'Phone', { type: 'tel', helper: 'For example 021 3583 0000.' })}
        {field('email', 'Email', { type: 'email', autoComplete: 'off' })}
        {field('city', 'City')}
        {field('ntn', 'NTN', { helper: 'National Tax Number. Each NTN can be used only once.' })}
        {field('strn', 'STRN', { helper: 'Sales Tax Registration Number.' })}
        {field('website', 'Website')}
        {field('industry', 'Industry')}
        {owners && (
          <div>
            <label htmlFor="customer-owner" className="mb-1 block font-bold">
              Owner (salesperson)
            </label>
            <select
              id="customer-owner"
              className={SELECT}
              value={ownerId}
              onChange={(e) => setOwnerId(e.target.value)}
            >
              <option value="">Me</option>
              {owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <TextArea
        label="Address"
        value={form.address}
        onChange={set('address')}
        error={errors.address}
        rows={2}
      />
      <TextArea label="Notes" value={form.notes} onChange={set('notes')} error={errors.notes} />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Saving…">
          {customer ? 'Save changes' : `Save ${words.customerLc}`}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
