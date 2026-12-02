// Add or edit one contact person of a customer.
import { useState } from 'react';
import { Button, MessageBar, TextField } from '@salesnergy/ui';
import { createContactSchema, updateContactSchema } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import {
  REQUIRED_BY_COMPANY,
  TextArea,
  apiFieldErrors,
  useFieldRules,
  useWords,
  zodFieldErrors,
} from './common.jsx';

const FIELDS = /** @type {const} */ (['fullName', 'designation', 'email', 'phone', 'notes']);
// UI config key for each optional field (the contact has one phone number, shown as "Mobile").
const CONFIG_KEY = /** @type {Record<string, string>} */ ({
  designation: 'designation',
  phone: 'mobile',
});

/**
 * @param {{ customerId: string, contact?: any, onSaved: (message: string) => void, onCancel: () => void }} props
 */
export function ContactForm({ customerId, contact, onSaved, onCancel }) {
  const { api } = useAuth();
  const words = useWords();
  const rules = useFieldRules('contact');
  const [form, setForm] = useState(
    () =>
      /** @type {Record<(typeof FIELDS)[number], string>} */ (
        Object.fromEntries(FIELDS.map((f) => [f, contact?.[f] ?? '']))
      ),
  );
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const shown = (/** @type {string} */ k) => !CONFIG_KEY[k] || rules.shown(CONFIG_KEY[k]);
  const required = (/** @type {string} */ k) =>
    k === 'fullName' || (Boolean(CONFIG_KEY[k]) && rules.required(CONFIG_KEY[k]));

  const set = (/** @type {(typeof FIELDS)[number]} */ k) => (/** @type {any} */ e) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [k]: value }));
  };

  /** @param {React.FormEvent} e */
  async function submit(e) {
    e.preventDefault();
    setProblem('');
    const result = (contact ? updateContactSchema : createContactSchema).safeParse(form);
    const found = result.success ? {} : zodFieldErrors(result);
    for (const k of Object.keys(CONFIG_KEY)) {
      if (shown(k) && required(k) && !form[/** @type {keyof typeof form} */ (k)].trim())
        found[k] ??= REQUIRED_BY_COMPANY;
    }
    setErrors(found);
    if (!result.success || Object.keys(found).length) {
      setProblem('Please fix the fields marked below.');
      return;
    }
    const data = /** @type {Record<string, any>} */ (result.data);
    /** @type {Record<string, any>} */
    let body = data;
    if (contact) {
      body = {};
      for (const k of FIELDS) {
        if ((data[k] ?? null) !== (contact[k] ?? null)) body[k] = data[k];
      }
      if (!Object.keys(body).length) {
        onCancel();
        return;
      }
    }
    setBusy(true);
    try {
      if (contact) await api.updateContact(customerId, contact.id, body);
      else await api.addContact(customerId, body);
      onSaved(contact ? `Saved changes for ${data.fullName}.` : `${data.fullName} is added.`);
    } catch (err) {
      setErrors(apiFieldErrors(err));
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  /** @param {(typeof FIELDS)[number]} k @param {string} label @param {object} [extra] */
  const field = (k, label, extra = {}) =>
    shown(k) && (
      <TextField
        label={label}
        required={required(k)}
        value={form[k]}
        onChange={set(k)}
        error={errors[k]}
        {...extra}
      />
    );

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4 border border-line p-4">
      <h3 className="text-lg font-bold">
        {contact ? `Edit ${contact.fullName}` : `Add a ${words.contactLc} person`}
      </h3>
      {problem && <MessageBar kind="error">{problem}</MessageBar>}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {field('fullName', 'Full name', { autoComplete: 'off' })}
        {field('designation', 'Designation', { helper: 'For example IT Manager.' })}
        {field('phone', 'Mobile number', { type: 'tel', helper: 'For example 0300 1234567.' })}
        {field('email', 'Email', { type: 'email', autoComplete: 'off' })}
      </div>
      <TextArea
        label="Notes"
        value={form.notes}
        onChange={set('notes')}
        error={errors.notes}
        rows={2}
      />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Saving…">
          {contact ? 'Save changes' : `Add ${words.contactLc}`}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
