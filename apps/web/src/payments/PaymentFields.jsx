import { PAYMENT_METHODS } from '@salesnergy/shared';
import { TextField } from '@salesnergy/ui';
import { SELECT } from '../finance/common.jsx';
import { formatAmount } from '../lib/money.js';
import { MoneyAccountSelect } from './common.jsx';
import { methodLabel, moneyAccountsForMethod } from './helpers.js';

/** @typedef {{ method: string, moneyAccountId: string, chequeNumber: string, chequeBank: string, chequeDate: string }} MethodForm */

/** @returns {MethodForm} */
export const emptyMethodForm = () => ({
  method: 'bank_transfer',
  moneyAccountId: '',
  chequeNumber: '',
  chequeBank: '',
  chequeDate: '',
});

/** Request fields for the method and cheque. @param {MethodForm} f */
export function methodBody(f) {
  const cheque = f.method === 'cheque';
  return {
    method: f.method,
    moneyAccountId: f.moneyAccountId,
    chequeNumber: cheque ? f.chequeNumber.trim() || null : null,
    chequeBank: cheque ? f.chequeBank.trim() || null : null,
    chequeDate: cheque ? f.chequeDate || null : null,
  };
}

/** First problem with the method fields, or null. @param {MethodForm} f */
export function methodError(f) {
  if (!f.moneyAccountId) return 'Choose the money account.';
  if (f.method === 'cheque' && (!f.chequeNumber.trim() || !f.chequeBank.trim() || !f.chequeDate)) {
    return 'Enter the cheque number, bank and date.';
  }
  return null;
}

/**
 * Method, money account (only the kinds the method may use) and cheque details.
 * @param {{ form: MethodForm, onChange: (change: Partial<MethodForm>) => void, accounts: any[], errors: Record<string, string>, chequeNote?: string }} p
 */
export function PaymentMethodFields({ form, onChange, accounts, errors, chequeNote }) {
  const choices = moneyAccountsForMethod(accounts, form.method);
  const chosen = choices.find((a) => a.id === form.moneyAccountId);
  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="min-w-0">
          <label htmlFor="pay-method" className="mb-1 block font-bold">
            How
          </label>
          <select
            id="pay-method"
            className={SELECT}
            value={form.method}
            onChange={(e) => {
              const method = e.target.value;
              const still = moneyAccountsForMethod(accounts, method).some(
                (a) => a.id === form.moneyAccountId,
              );
              onChange({ method, moneyAccountId: still ? form.moneyAccountId : '' });
            }}
          >
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {methodLabel(m)}
              </option>
            ))}
          </select>
          {errors.method && <p className="mt-1 text-sm font-bold text-error">{errors.method}</p>}
        </div>
        <MoneyAccountSelect
          id="pay-account"
          label={form.method === 'cash' ? 'Cash account' : 'Bank account'}
          accounts={choices}
          value={form.moneyAccountId}
          onChange={(v) => onChange({ moneyAccountId: v })}
          error={errors.moneyAccountId}
          helper={
            chosen
              ? `Balance now: ${formatAmount(chosen.balance)}`
              : choices.length === 0
                ? 'No account of this kind yet. Add one under Money accounts.'
                : undefined
          }
        />
      </div>
      {form.method === 'cheque' && (
        <fieldset className="border border-separator p-3">
          <legend className="px-1 font-bold">Cheque</legend>
          {chequeNote && <p className="mb-3 text-sm text-ink-secondary">{chequeNote}</p>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <TextField
              label="Cheque number"
              required
              value={form.chequeNumber}
              onChange={(e) => onChange({ chequeNumber: e.target.value })}
              error={errors.chequeNumber}
            />
            <TextField
              label="Bank"
              required
              value={form.chequeBank}
              onChange={(e) => onChange({ chequeBank: e.target.value })}
              error={errors.chequeBank}
            />
            <TextField
              label="Cheque date"
              type="date"
              required
              value={form.chequeDate}
              onChange={(e) => onChange({ chequeDate: e.target.value })}
              error={errors.chequeDate}
            />
          </div>
        </fieldset>
      )}
    </>
  );
}
