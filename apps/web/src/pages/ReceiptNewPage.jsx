import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatAmount } from '../lib/money.js';
import { apiFieldErrors } from '../customers/common.jsx';
import { LoadError, accessState, noRetryOn4xx, useFinanceAccess } from '../finance/common.jsx';
import { AllocationList } from '../payments/AllocationList.jsx';
import { Bars, PartyPicker, TotalsBox, useMoneyAccounts } from '../payments/common.jsx';
import {
  PaymentMethodFields,
  emptyMethodForm,
  methodBody,
  methodError,
} from '../payments/PaymentFields.jsx';
import { allocationRow, paymentErrorText, receiptDraft, todayText } from '../payments/helpers.js';

const crumb = <Link to="/receipts">Receipts</Link>;

/**
 * New customer receipt (goal 20): who paid, how, into which account, and which invoices it settles.
 * Anything not settled stays with the customer as an advance. Saved as a draft, then posted.
 */
export function ReceiptNewPage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const access = useFinanceAccess();
  const canManage = access.can('finance.receipt.manage');
  const accounts = useMoneyAccounts(canManage);
  const [customer, setCustomer] = useState(
    /** @type {{ id: string, name: string } | null} */ (null),
  );
  const [date, setDate] = useState(todayText());
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState(emptyMethodForm);
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState(
    /** @type {Record<string, import('../payments/helpers.js').AllocationRow>} */ ({}),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [fieldErrors, setFieldErrors] = useState(/** @type {Record<string, string>} */ ({}));

  const invoices = useQuery({
    queryKey: ['open-invoices', customer?.id],
    queryFn: () =>
      api
        .listCustomerOpenInvoices(customer?.id ?? '')
        .then((/** @type {any} */ r) => /** @type {any[]} */ (r?.data ?? [])),
    enabled: canManage && Boolean(customer),
    retry: noRetryOn4xx,
  });

  const gate = accessState({
    access,
    allowed: canManage,
    title: 'Record a receipt',
    what: 'record receipts',
    breadcrumb: crumb,
  });
  if (gate) return gate;

  const openList = /** @type {any[]} */ (invoices.data ?? []);
  const allRows = Object.fromEntries(
    openList.map((inv) => [inv.id, rows[inv.id] ?? allocationRow(inv)]),
  );
  const draft = receiptDraft(amount, openList, allRows);
  const methodProblem = methodError(method);
  const ready = Boolean(customer && date) && draft.ok && !methodProblem;
  const shownError = amount ? draft.error || (method.moneyAccountId ? methodProblem : null) : null;

  /** @param {string} id @param {Partial<import('../payments/helpers.js').AllocationRow>} change */
  function setRow(id, change) {
    setRows((rs) => ({ ...rs, [id]: { ...allRows[id], ...rs[id], ...change } }));
  }

  async function save() {
    if (!customer) return;
    setBusy(true);
    setProblem('');
    setFieldErrors({});
    try {
      const r = /** @type {any} */ (
        await api.createReceipt({
          customerId: customer.id,
          receiptDate: date,
          amount: draft.received,
          ...methodBody(method),
          reference: reference.trim() || null,
          notes: notes.trim() || null,
          allocations: draft.allocations,
        })
      );
      queryClient.invalidateQueries({ queryKey: ['receipts'] });
      navigate(`/receipts/${(r?.data ?? r).id}`);
    } catch (err) {
      setFieldErrors(apiFieldErrors(err));
      setProblem(paymentErrorText(err));
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Record a receipt" breadcrumb={crumb} />
      <p className="mb-4 text-ink-secondary">
        Money received from a customer. It is saved as a draft; post it to record it in the
        accounts.
      </p>
      <Bars problem={problem} />
      {accounts.isError && (
        <LoadError className="mb-4" error={accounts.error} onRetry={() => accounts.refetch()} />
      )}
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) save();
        }}
      >
        <PartyPicker
          label="Customer"
          party={customer}
          onPick={(c) => {
            setCustomer(c);
            setRows({});
          }}
          queryKey="customers"
          search={(q) => api.listCustomers({ search: q, status: 'active', page: 1, pageSize: 8 })}
          error={fieldErrors.customerId}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextField
            label="Date received"
            type="date"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
            error={fieldErrors.receiptDate}
          />
          <TextField
            label="Amount received"
            required
            inputMode="decimal"
            autoComplete="off"
            helper="The full amount you got, after any tax the customer deducted."
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            error={fieldErrors.amount}
          />
        </div>
        <PaymentMethodFields
          form={method}
          onChange={(c) => setMethod((m) => ({ ...m, ...c }))}
          accounts={/** @type {any[]} */ (accounts.data ?? [])}
          errors={fieldErrors}
          chequeNote="A cheque is kept as 'Cheques in hand' until you mark it cleared. A cheque dated later is post-dated and can only be cleared on or after its date."
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextField
            label="Reference"
            helper="Optional. For example the bank transaction number."
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            error={fieldErrors.reference}
          />
          <TextField
            label="Notes"
            helper="Optional."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            error={fieldErrors.notes}
          />
        </div>

        {customer && (
          <section>
            <h2 className="mb-1 text-xl font-bold">Invoices this pays</h2>
            <p className="mb-2 text-sm text-ink-secondary">
              Tick the invoices this money is for. Whatever is left is kept as an advance for this
              customer.
            </p>
            {invoices.isError ? (
              <LoadError error={invoices.error} onRetry={() => invoices.refetch()} />
            ) : invoices.isPending ? (
              <p className="text-ink-secondary">Loading invoices…</p>
            ) : openList.length === 0 ? (
              <p className="border border-line p-3">
                This customer has no unpaid invoices. The whole amount will be kept as an advance.
              </p>
            ) : (
              <AllocationList
                docs={openList}
                rows={allRows}
                onChange={setRow}
                word="invoice"
                withRate
              />
            )}
            {fieldErrors.allocations && (
              <p className="mt-2 text-sm font-bold text-error">{fieldErrors.allocations}</p>
            )}
          </section>
        )}

        <TotalsBox
          live
          rows={[
            ['Received', formatAmount(draft.received)],
            ['Settles invoices', formatAmount(draft.allocated)],
            ['Withholding tax', formatAmount(draft.withholding)],
            ['Kept as advance', formatAmount(draft.unallocated), true],
          ]}
        />
        {shownError && <p className="text-sm font-bold text-error">{shownError}</p>}

        <div className="flex flex-wrap gap-3">
          <Button type="submit" busy={busy} busyText="Saving…" disabled={!ready}>
            Save receipt
          </Button>
          <Link to="/receipts" className="self-center">
            Cancel
          </Link>
        </div>
      </form>
    </>
  );
}
