import { useState } from 'react';
import { Button, Fieldset, TextField } from '@salesnergy/ui';
import { confirmSalesOrderSchema, updateSalesOrderSchema } from '@salesnergy/shared';
import { TextArea, zodFieldErrors } from '../customers/common.jsx';
import { formatAmount } from '../lib/money.js';
import { changedFields, formFromOrder, needsRate } from './helpers.js';

/**
 * Edit a draft order's delivery details. Sends only the changed fields with the version.
 * @param {{ order: any, busy: boolean, serverErrors?: Record<string, string>,
 *   onSave: (data: Record<string, any>) => void, onCancel: () => void }} props
 */
export function OrderEditForm({ order, busy, serverErrors = {}, onSave, onCancel }) {
  const [form, setForm] = useState(() => formFromOrder(order));
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const shown = { ...serverErrors, ...errors };
  const set = (/** @type {keyof typeof form} */ key) => (/** @type {any} */ e) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <form
      noValidate
      className="mb-6 border border-line p-4"
      onSubmit={(e) => {
        e.preventDefault();
        const data = changedFields(order, form);
        if (!data) {
          setErrors({ _: 'Nothing changed.' });
          return;
        }
        const check = updateSalesOrderSchema.safeParse(data);
        if (!check.success) {
          setErrors(zodFieldErrors(check));
          return;
        }
        setErrors({});
        onSave(data);
      }}
    >
      <Fieldset legend="Delivery details">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextField
            label="Customer PO number"
            helper="The purchase order number the customer gave you."
            value={form.customerReference}
            onChange={set('customerReference')}
            error={shown.customerReference}
            maxLength={100}
          />
          <TextField
            label="Expected delivery date"
            type="date"
            value={form.expectedDeliveryDate}
            onChange={set('expectedDeliveryDate')}
            error={shown.expectedDeliveryDate}
          />
          <TextArea
            label="Delivery address"
            value={form.deliveryAddress}
            onChange={set('deliveryAddress')}
            error={shown.deliveryAddress}
          />
          <TextArea label="Notes" value={form.notes} onChange={set('notes')} error={shown.notes} />
        </div>
      </Fieldset>
      {shown._ && <p className="mt-2 text-sm font-bold text-error">{shown._}</p>}
      <div className="mt-4 flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Saving…">
          Save changes
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * Confirm a draft order. When the order is in another currency than the company base currency,
 * asks for the exchange rate first (kept as exact text).
 * @param {{ order: any, word: string, busy: boolean, serverError?: string,
 *   onConfirm: (data: { version: number, baseRate?: string }) => void, onCancel: () => void }} props
 */
export function ConfirmOrderForm({ order, word, busy, serverError, onConfirm, onCancel }) {
  const askRate = needsRate(order);
  const [rate, setRate] = useState('');
  const [error, setError] = useState('');

  return (
    <form
      noValidate
      className="mb-6 flex flex-col gap-4 border border-line p-4"
      onSubmit={(e) => {
        e.preventDefault();
        /** @type {{ version: number, baseRate?: string }} */
        const data = { version: order.version };
        if (askRate) {
          if (!rate.trim()) {
            setError('Enter the exchange rate.');
            return;
          }
          data.baseRate = rate.trim().replace(/,/g, '');
        }
        const check = confirmSalesOrderSchema.safeParse(data);
        if (!check.success) {
          setError(check.error.issues[0]?.message ?? 'Check the rate.');
          return;
        }
        setError('');
        onConfirm(check.data);
      }}
    >
      <h2 className="text-lg font-bold">
        Confirm {word.toLowerCase()} {order.number}
      </h2>
      <p>
        After confirming, the order goes to operations and counts towards sales targets. Delivery
        details can no longer be changed.
      </p>
      <p>
        Grand total:{' '}
        <strong>
          {order.currency} {formatAmount(order.totals?.grandTotal)}
        </strong>
      </p>
      {askRate && (
        <TextField
          label={`1 ${order.currency} = how many ${order.baseCurrency}?`}
          required
          inputMode="decimal"
          autoComplete="off"
          helper={`Targets are kept in ${order.baseCurrency}. For example 280.50.`}
          value={rate}
          onChange={(e) => setRate(e.target.value)}
          error={error || serverError}
        />
      )}
      {!askRate && (error || serverError) && (
        <p className="text-sm font-bold text-error">{error || serverError}</p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Confirming…">
          Confirm order
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Back
        </Button>
      </div>
    </form>
  );
}
