import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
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
import {
  allocationRow,
  paymentErrorText,
  todayText,
  vendorPaymentDraft,
} from '../payments/helpers.js';

const crumb = <Link to="/vendor-payments">Vendor payments</Link>;
const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Pay a vendor (goal 20): which bills, how much of each, and any withholding tax kept back. The
 * amount paid out is worked out from the bills. Saved as a draft, then posted.
 */
export function VendorPaymentNewPage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const startVendor = UUID.test(params.get('vendorId') ?? '') ? params.get('vendorId') : null;
  const startBill = UUID.test(params.get('billId') ?? '') ? params.get('billId') : null;
  const access = useFinanceAccess();
  const canManage = access.can('finance.payable.manage');
  const accounts = useMoneyAccounts(canManage);
  const [picked, setPicked] = useState(/** @type {{ id: string, name: string } | null} */ (null));
  const [cleared, setCleared] = useState(false);
  const [date, setDate] = useState(todayText());
  const [method, setMethod] = useState(emptyMethodForm);
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState(
    /** @type {Record<string, import('../payments/helpers.js').AllocationRow>} */ ({}),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [fieldErrors, setFieldErrors] = useState(/** @type {Record<string, string>} */ ({}));

  const startQuery = useQuery({
    queryKey: ['vendor', startVendor],
    queryFn: () => api.getVendor(startVendor ?? '').then((/** @type {any} */ r) => r.data ?? r),
    enabled: canManage && Boolean(startVendor) && !picked && !cleared,
    retry: noRetryOn4xx,
  });
  const vendor =
    picked ??
    (!cleared && startQuery.data?.id
      ? { id: startQuery.data.id, name: startQuery.data.name }
      : null);

  const bills = useQuery({
    queryKey: ['open-bills', vendor?.id],
    queryFn: () =>
      api
        .listVendorOpenBills(vendor?.id ?? '')
        .then((/** @type {any} */ r) => /** @type {any[]} */ (r?.data ?? [])),
    enabled: canManage && Boolean(vendor),
    retry: noRetryOn4xx,
  });

  const gate = accessState({
    access,
    allowed: canManage,
    title: 'Pay a vendor',
    what: 'pay vendors',
    breadcrumb: crumb,
  });
  if (gate) return gate;

  const openList = /** @type {any[]} */ (bills.data ?? []);
  const allRows = Object.fromEntries(
    openList.map((b) => {
      const start = allocationRow(b);
      if (b.id === startBill) start.selected = true;
      return [b.id, rows[b.id] ?? start];
    }),
  );
  const draft = vendorPaymentDraft(openList, allRows);
  const methodProblem = methodError(method);
  const ready = Boolean(vendor && date) && draft.ok && !methodProblem;

  /** @param {string} id @param {Partial<import('../payments/helpers.js').AllocationRow>} change */
  function setRow(id, change) {
    setRows((rs) => ({ ...rs, [id]: { ...allRows[id], ...rs[id], ...change } }));
  }

  async function save() {
    if (!vendor) return;
    setBusy(true);
    setProblem('');
    setFieldErrors({});
    try {
      const r = /** @type {any} */ (
        await api.createVendorPayment({
          vendorId: vendor.id,
          paymentDate: date,
          amount: draft.amount,
          ...methodBody(method),
          reference: reference.trim() || null,
          notes: notes.trim() || null,
          allocations: draft.allocations,
        })
      );
      queryClient.invalidateQueries({ queryKey: ['vendor-payments'] });
      navigate(`/vendor-payments/${(r?.data ?? r).id}`);
    } catch (err) {
      setFieldErrors(apiFieldErrors(err));
      setProblem(paymentErrorText(err));
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Pay a vendor" breadcrumb={crumb} />
      <p className="mb-4 text-ink-secondary">
        Money paid to a vendor for posted bills. It is saved as a draft; post it to record it in the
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
        {startVendor && !picked && !cleared && startQuery.isPending ? (
          <p className="text-ink-secondary">Loading vendor…</p>
        ) : (
          <PartyPicker
            label="Vendor"
            party={vendor}
            onPick={(v) => {
              setPicked(v);
              setCleared(v === null);
              setRows({});
            }}
            queryKey="vendors"
            search={(q) => api.listVendors({ search: q, status: 'active', page: 1, pageSize: 8 })}
            error={fieldErrors.vendorId}
          />
        )}
        <TextField
          label="Payment date"
          type="date"
          required
          className="sm:max-w-xs"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          error={fieldErrors.paymentDate}
        />
        <PaymentMethodFields
          form={method}
          onChange={(c) => setMethod((m) => ({ ...m, ...c }))}
          accounts={/** @type {any[]} */ (accounts.data ?? [])}
          errors={fieldErrors}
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

        {vendor && (
          <section>
            <h2 className="mb-1 text-xl font-bold">Bills to pay</h2>
            <p className="mb-2 text-sm text-ink-secondary">
              Tick the bills you are paying. Enter any withholding tax you keep back to pay to the
              tax office.
            </p>
            {bills.isError ? (
              <LoadError error={bills.error} onRetry={() => bills.refetch()} />
            ) : bills.isPending ? (
              <p className="text-ink-secondary">Loading bills…</p>
            ) : openList.length === 0 ? (
              <p className="border border-line p-3">This vendor has no unpaid posted bills.</p>
            ) : (
              <AllocationList docs={openList} rows={allRows} onChange={setRow} word="bill" />
            )}
            {fieldErrors.allocations && (
              <p className="mt-2 text-sm font-bold text-error">{fieldErrors.allocations}</p>
            )}
          </section>
        )}

        <TotalsBox
          live
          rows={[
            ['Bills settled', formatAmount(draft.settled)],
            ['Withholding tax kept', formatAmount(draft.withholding)],
            ['You pay', formatAmount(draft.amount), true],
          ]}
        />
        {vendor && openList.length > 0 && draft.error && (
          <p className="text-sm font-bold text-error">{draft.error}</p>
        )}
        {fieldErrors.amount && <p className="text-sm font-bold text-error">{fieldErrors.amount}</p>}

        <div className="flex flex-wrap gap-3">
          <Button type="submit" busy={busy} busyText="Saving…" disabled={!ready}>
            Save payment
          </Button>
          <Link to="/vendor-payments" className="self-center">
            Cancel
          </Link>
        </div>
      </form>
    </>
  );
}
