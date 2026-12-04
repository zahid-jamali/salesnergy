import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatAmount } from '../lib/money.js';
import { apiFieldErrors } from '../customers/common.jsx';
import {
  LoadError,
  SELECT,
  accessState,
  noRetryOn4xx,
  useAccountChoices,
  useFinanceAccess,
} from '../finance/common.jsx';
import { Bars, PartyPicker, TotalsBox, detailState } from '../payments/common.jsx';
import { LineEditor } from '../payments/LineEditors.jsx';
import { billDraft, billLine, paymentErrorText, todayText } from '../payments/helpers.js';

const crumb = <Link to="/bills">Bills</Link>;
const PO_SKIP = ['draft', 'cancelled', 'rejected', 'pending_approval'];

/** New bill, or change a draft bill (route /bills/:id/edit). */
export function BillFormPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const access = useFinanceAccess();
  const canManage = access.can('finance.payable.manage');
  const existing = useQuery({
    queryKey: ['bill', id],
    queryFn: () => api.getBill(id).then((/** @type {any} */ r) => r.data),
    enabled: canManage && Boolean(id),
    retry: noRetryOn4xx,
  });
  const title = id ? 'Change bill' : 'Enter a bill';
  const gate = accessState({
    access,
    allowed: canManage,
    title,
    what: 'enter bills',
    breadcrumb: crumb,
  });
  if (gate) return gate;
  if (id) {
    const waiting = detailState({ query: existing, title, crumb, what: 'bill' });
    if (waiting) return waiting;
  }
  return <BillForm key={existing.data?.version ?? 'new'} bill={id ? existing.data : null} />;
}

/** @param {{ bill: any }} p */
function BillForm({ bill }) {
  const { api } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const accounts = useAccountChoices(true);
  const [vendor, setVendor] = useState(
    /** @type {{ id: string, name: string } | null} */ (
      bill ? { id: bill.vendorId, name: bill.vendorName ?? 'Vendor' } : null
    ),
  );
  const [form, setForm] = useState({
    vendorBillNumber: bill?.vendorBillNumber ?? '',
    billDate: bill?.billDate ? String(bill.billDate).slice(0, 10) : todayText(),
    dueDate: bill?.dueDate ? String(bill.dueDate).slice(0, 10) : '',
    notes: bill?.notes ?? '',
    purchaseOrderId: bill?.purchaseOrderId ?? '',
  });
  const [lines, setLines] = useState(() =>
    bill?.lines?.length ? bill.lines.map(billLine) : [billLine()],
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [fieldErrors, setFieldErrors] = useState(/** @type {Record<string, string>} */ ({}));

  const orders = useQuery({
    queryKey: ['purchase-orders', { vendorId: vendor?.id, pick: true }],
    queryFn: () =>
      api
        .listPurchaseOrders({ vendorId: vendor?.id, pageSize: 50 })
        .then((/** @type {any} */ r) =>
          /** @type {any[]} */ (r?.data ?? []).filter(
            (po) => (!po.vendorId || po.vendorId === vendor?.id) && !PO_SKIP.includes(po.status),
          ),
        ),
    enabled: !bill && Boolean(vendor),
    retry: noRetryOn4xx,
  });

  const choices = /** @type {any[]} */ (accounts.data ?? []).filter(
    (a) => a.isActive !== false && (a.type === 'expense' || a.type === 'asset'),
  );
  const draft = billDraft(lines);
  const ready =
    Boolean(vendor && form.vendorBillNumber.trim() && form.billDate) &&
    draft.ok &&
    (!form.dueDate || form.dueDate >= form.billDate);

  /** @param {Partial<typeof form>} change */
  const set = (change) => setForm((f) => ({ ...f, ...change }));

  async function save() {
    if (!vendor) return;
    setBusy(true);
    setProblem('');
    setFieldErrors({});
    const body = {
      vendorBillNumber: form.vendorBillNumber.trim(),
      billDate: form.billDate,
      dueDate: form.dueDate || null,
      notes: form.notes.trim() || null,
      lines: draft.lines,
    };
    try {
      const r = /** @type {any} */ (
        bill
          ? await api.updateBill(bill.id, { version: bill.version, ...body })
          : await api.createBill({
              vendorId: vendor.id,
              purchaseOrderId: form.purchaseOrderId || null,
              ...body,
            })
      );
      queryClient.invalidateQueries({ queryKey: ['bills'] });
      queryClient.invalidateQueries({ queryKey: ['bill'] });
      navigate(`/bills/${(r?.data ?? r)?.id ?? bill?.id}`);
    } catch (err) {
      setFieldErrors(apiFieldErrors(err));
      setProblem(paymentErrorText(err));
      setBusy(false);
    }
  }

  const poList = /** @type {any[]} */ (orders.data ?? []);

  return (
    <>
      <PageHeader
        title={bill ? `Change ${bill.number || 'draft bill'}` : 'Enter a bill'}
        breadcrumb={crumb}
      />
      <p className="mb-4 text-ink-secondary">
        A bill from a vendor that you have to pay. It is saved as a draft; post it to record it in
        the accounts.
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
          label="Vendor"
          party={vendor}
          locked={Boolean(bill)}
          onPick={(v) => {
            setVendor(v);
            set({ purchaseOrderId: '' });
          }}
          queryKey="vendors"
          search={(q) => api.listVendors({ search: q, status: 'active', page: 1, pageSize: 8 })}
          error={fieldErrors.vendorId}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <TextField
            label="Vendor's bill number"
            required
            helper="As printed on the vendor's bill."
            value={form.vendorBillNumber}
            onChange={(e) => set({ vendorBillNumber: e.target.value })}
            error={fieldErrors.vendorBillNumber}
          />
          <TextField
            label="Bill date"
            type="date"
            required
            value={form.billDate}
            onChange={(e) => set({ billDate: e.target.value })}
            error={fieldErrors.billDate}
          />
          <TextField
            label="Due date"
            type="date"
            helper="Optional."
            value={form.dueDate}
            onChange={(e) => set({ dueDate: e.target.value })}
            error={
              fieldErrors.dueDate ||
              (form.dueDate && form.dueDate < form.billDate
                ? 'The due date cannot be before the bill date.'
                : undefined)
            }
          />
        </div>
        {!bill && vendor && poList.length > 0 && (
          <div className="min-w-0 sm:max-w-md">
            <label htmlFor="bill-po" className="mb-1 block font-bold">
              Purchase order
            </label>
            <select
              id="bill-po"
              className={SELECT}
              value={form.purchaseOrderId}
              onChange={(e) => set({ purchaseOrderId: e.target.value })}
            >
              <option value="">None</option>
              {poList.map((po) => (
                <option key={po.id} value={po.id}>
                  {po.number || 'Purchase order'}
                </option>
              ))}
            </select>
            <p className="mt-1 text-sm text-ink-secondary">
              Optional. Link the order this bill is for.
            </p>
            {fieldErrors.purchaseOrderId && (
              <p className="mt-1 text-sm font-bold text-error">{fieldErrors.purchaseOrderId}</p>
            )}
          </div>
        )}
        <LineEditor
          kind="bill"
          lines={lines}
          accounts={choices}
          onChange={setLines}
          makeLine={() => billLine()}
        />
        <TotalsBox
          live
          rows={[
            ['Before tax', formatAmount(draft.net)],
            ['Input tax', formatAmount(draft.tax)],
            ['Total', formatAmount(draft.total), true],
          ]}
        />
        {(fieldErrors.lines || draft.error) && (
          <p className="text-sm font-bold text-error">{fieldErrors.lines || draft.error}</p>
        )}
        <TextField
          label="Notes"
          helper="Optional."
          value={form.notes}
          onChange={(e) => set({ notes: e.target.value })}
          error={fieldErrors.notes}
        />
        <div className="flex flex-wrap gap-3">
          <Button type="submit" busy={busy} busyText="Saving…" disabled={!ready}>
            Save bill
          </Button>
          <Link to={bill ? `/bills/${bill.id}` : '/bills'} className="self-center">
            Cancel
          </Link>
        </div>
      </form>
    </>
  );
}
