import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatDate } from '../lib/dates.js';
import { formatAmount } from '../lib/money.js';
import { accessState, noRetryOn4xx, useFinanceAccess } from '../finance/common.jsx';
import { docTotals } from '../invoices/helpers.js';
import { ApprovalActions } from '../payments/ApprovalActions.jsx';
import {
  Bars,
  DetailList,
  StatusBadge,
  TotalsBox,
  detailState,
  useDocRunner,
} from '../payments/common.jsx';
import { LineList } from '../payments/LineEditors.jsx';
import { approvalDocActions } from '../payments/helpers.js';

const crumb = <Link to="/bills">Bills</Link>;

/** One vendor bill (goal 20): lines, totals, payments, and submit / approve / post / void. */
export function BillPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const access = useFinanceAccess();
  const canView = access.can('finance.payable.view');
  const can = {
    manage: access.can('finance.payable.manage'),
    approve: access.can('finance.payable.approve'),
  };
  const detail = useQuery({
    queryKey: ['bill', id],
    queryFn: () => api.getBill(id).then((/** @type {any} */ r) => r.data),
    enabled: canView && Boolean(id),
    retry: noRetryOn4xx,
  });
  const runner = useDocRunner({
    refetch: () => detail.refetch(),
    invalidate: ['bills', 'open-bills'],
  });

  const gate = accessState({
    access,
    allowed: canView,
    title: 'Bill',
    what: 'bills',
    breadcrumb: crumb,
  });
  if (gate) return gate;
  const waiting = detailState({ query: detail, title: 'Bill', crumb, what: 'bill' });
  if (waiting) return waiting;

  const bill = /** @type {any} */ (detail.data);
  const name = bill.number ? `Bill ${bill.number}` : 'Draft bill';
  const cur = bill.currency ?? '';
  const totals = docTotals(bill);
  const payments = /** @type {any[]} */ (bill.payments ?? bill.allocations ?? []);

  /** @type {[string, import('react').ReactNode][]} */
  const details = [
    [
      'Vendor',
      bill.vendorId ? <Link to={`/vendors/${bill.vendorId}`}>{bill.vendorName}</Link> : null,
    ],
    ["Vendor's bill number", bill.vendorBillNumber],
    ['Bill date', bill.billDate ? formatDate(bill.billDate) : null],
    ['Due date', bill.dueDate ? formatDate(bill.dueDate) : null],
  ];
  if (bill.purchaseOrderId) {
    details.push([
      'Purchase order',
      <Link key="po" to={`/purchase-orders/${bill.purchaseOrderId}`}>
        {bill.purchaseOrderNumber || 'Open the order'}
      </Link>,
    ]);
  }
  if (
    (bill.openAmount ?? null) !== null &&
    !['draft', 'submitted', 'approved', 'void'].includes(bill.status)
  ) {
    details.push(['Still to pay', `${cur} ${formatAmount(bill.openAmount)}`]);
  }
  if (bill.journalEntryId) {
    details.push([
      'Accounts',
      <Link key="j" to={`/finance/journals/${bill.journalEntryId}`}>
        Open the journal
      </Link>,
    ]);
  }
  if (bill.voidReason) details.push(['Why it was voided', bill.voidReason]);

  return (
    <>
      <PageHeader title={name} breadcrumb={crumb} />
      <p className="mb-4">
        Status: <StatusBadge status={bill.status} />
      </p>
      <Bars problem={runner.problem} notice={runner.notice} />
      {bill.status === 'submitted' && !can.approve && (
        <MessageBar kind="info" className="mb-4">
          This bill is waiting for a manager to approve it.
        </MessageBar>
      )}
      <ApprovalActions
        actions={approvalDocActions(bill.status, can)}
        name={name}
        status={bill.status}
        busy={runner.busy}
        editTo={`/bills/${id}/edit`}
        payTo={
          bill.vendorId ? `/vendor-payments/new?vendorId=${bill.vendorId}&billId=${id}` : undefined
        }
        onOpen={runner.reset}
        onAction={(action, extra, done, close) =>
          runner.run(
            () => api.billAction(id, action, { version: bill.version, ...extra }),
            done,
            close,
          )
        }
      />
      <DetailList items={details} />
      <h2 className="mb-3 text-xl font-bold">Lines</h2>
      <LineList lines={/** @type {any[]} */ (bill.lines ?? [])} currency={cur} />
      <TotalsBox
        rows={[
          ['Before tax', formatAmount(totals.net)],
          ['Input tax', formatAmount(totals.tax)],
          ['Total', `${cur} ${formatAmount(totals.total)}`, true],
        ]}
      />
      {payments.length > 0 && (
        <section className="mb-6">
          <h2 className="mb-2 text-xl font-bold">Payments</h2>
          <ul className="flex flex-col border-t border-line">
            {payments.map((p, i) => (
              <li key={p.id ?? i} className="flex flex-wrap gap-x-4 border-b border-line py-2">
                {p.vendorPaymentId || p.paymentId ? (
                  <Link
                    to={`/vendor-payments/${p.vendorPaymentId ?? p.paymentId}`}
                    className="font-bold"
                  >
                    {p.paymentNumber || p.number || 'Payment'}
                  </Link>
                ) : (
                  <span className="font-bold">{p.paymentNumber || p.number || 'Payment'}</span>
                )}
                <span className="ms-auto">{formatAmount(p.amount)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {bill.notes && (
        <section className="mb-6">
          <h2 className="font-bold">Notes</h2>
          <p className="whitespace-pre-line text-ink-secondary">{bill.notes}</p>
        </section>
      )}
    </>
  );
}
