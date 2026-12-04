import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatDate } from '../lib/dates.js';
import { formatAmount } from '../lib/money.js';
import { ConfirmBox, accessState, noRetryOn4xx, useFinanceAccess } from '../finance/common.jsx';
import {
  Bars,
  DetailList,
  ReasonBox,
  StatusBadge,
  TotalsBox,
  detailState,
  useDocRunner,
} from '../payments/common.jsx';
import { methodLabel, moneyAccountLabel, vendorPaymentActions } from '../payments/helpers.js';

const crumb = <Link to="/vendor-payments">Vendor payments</Link>;

/** One vendor payment (goal 20): bills it settles, post and void. */
export function VendorPaymentPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const access = useFinanceAccess();
  const canView = access.can('finance.payable.view');
  const canManage = access.can('finance.payable.manage');
  const [dialog, setDialog] = useState(/** @type {null | 'post' | 'void'} */ (null));
  const detail = useQuery({
    queryKey: ['vendor-payment', id],
    queryFn: () => api.getVendorPayment(id).then((/** @type {any} */ r) => r.data),
    enabled: canView && Boolean(id),
    retry: noRetryOn4xx,
  });
  const runner = useDocRunner({
    refetch: () => detail.refetch(),
    invalidate: ['vendor-payments', 'bills', 'bill', 'open-bills'],
  });

  const gate = accessState({
    access,
    allowed: canView,
    title: 'Vendor payment',
    what: 'vendor payments',
    breadcrumb: crumb,
  });
  if (gate) return gate;
  const waiting = detailState({ query: detail, title: 'Vendor payment', crumb, what: 'payment' });
  if (waiting) return waiting;

  const p = /** @type {any} */ (detail.data);
  const name = p.number ? `Payment ${p.number}` : 'Draft payment';
  const cur = p.currency ?? '';
  const actions = vendorPaymentActions(p.status, canManage);
  const allocations = /** @type {any[]} */ (p.allocations ?? []);
  const cheque =
    p.cheque ??
    (p.chequeNumber ? { number: p.chequeNumber, bank: p.chequeBank, date: p.chequeDate } : null);

  /** @param {null | 'post' | 'void'} next */
  function open(next) {
    runner.reset();
    setDialog(next);
  }
  /** @param {'post' | 'void'} action @param {object} extra @param {string} done */
  const act = (action, extra, done) =>
    runner.run(
      () => api.vendorPaymentAction(id, action, { version: p.version, ...extra }),
      done,
      () => setDialog(null),
    );

  /** @type {[string, import('react').ReactNode][]} */
  const details = [
    ['Vendor', p.vendorId ? <Link to={`/vendors/${p.vendorId}`}>{p.vendorName}</Link> : null],
    ['Payment date', p.paymentDate ? formatDate(p.paymentDate) : null],
    ['How', methodLabel(p.method)],
    ['From', moneyAccountLabel({ code: p.moneyAccountCode, name: p.moneyAccountName }) || null],
    ['Reference', p.reference],
  ];
  if (cheque) {
    details.push([
      'Cheque',
      [cheque.number, cheque.bank, cheque.date && formatDate(cheque.date)]
        .filter(Boolean)
        .join(' · '),
    ]);
  }
  if (p.journalEntryId) {
    details.push([
      'Accounts',
      <Link key="j" to={`/finance/journals/${p.journalEntryId}`}>
        Open the journal
      </Link>,
    ]);
  }
  if (p.voidReason) details.push(['Why it was voided', p.voidReason]);

  return (
    <>
      <PageHeader title={name} breadcrumb={crumb} />
      <p className="mb-4">
        Status: <StatusBadge status={p.status} />
      </p>
      <Bars problem={runner.problem} notice={runner.notice} />
      {p.status === 'draft' && (
        <MessageBar kind="info" className="mb-4">
          This is a draft. Check it, then post it to record it in the accounts.
        </MessageBar>
      )}
      {actions.length > 0 && dialog === null && (
        <div className="mb-6 flex flex-wrap gap-2">
          {actions.includes('post') && (
            <Button onClick={() => open('post')} disabled={runner.busy}>
              Post payment
            </Button>
          )}
          {actions.includes('void') && (
            <Button variant="danger" onClick={() => open('void')} disabled={runner.busy}>
              Void
            </Button>
          )}
        </div>
      )}
      {dialog === 'post' && (
        <ConfirmBox
          title={`Post ${name.toLowerCase()}?`}
          confirmText="Post payment"
          busy={runner.busy}
          onCancel={() => open(null)}
          onConfirm={() => act('post', {}, 'The payment is posted.')}
        >
          The money leaves {p.moneyAccountName || 'the account'} and the bills are marked as paid.
          To undo it later you will need to void it.
        </ConfirmBox>
      )}
      {dialog === 'void' && (
        <ReasonBox
          title={`Void ${name.toLowerCase()}?`}
          confirmText="Void payment"
          busy={runner.busy}
          onCancel={() => open(null)}
          onConfirm={(reason) => act('void', { reason }, 'The payment is void.')}
        >
          {p.status === 'draft'
            ? 'The draft is cancelled. This cannot be undone.'
            : 'A reversal is posted and the bills it paid are open again. This cannot be undone.'}
        </ReasonBox>
      )}

      <DetailList items={details} />
      <h2 className="mb-3 text-xl font-bold">Bills paid</h2>
      {allocations.length === 0 ? (
        <p className="mb-4 text-ink-secondary">No bills.</p>
      ) : (
        <ul className="mb-4 flex flex-col border-t border-line">
          {allocations.map((a, i) => (
            <li key={a.id ?? i} className="flex flex-wrap gap-x-4 border-b border-line py-2">
              <Link to={`/bills/${a.billId}`} className="font-bold">
                {a.billNumber || 'Bill'}
              </Link>
              {a.vendorBillNumber && (
                <span className="text-sm text-ink-secondary">Vendor bill {a.vendorBillNumber}</span>
              )}
              {a.withholdingAmount && !/^0*(\.0*)?$/.test(String(a.withholdingAmount)) && (
                <span className="text-sm text-ink-secondary">
                  Tax kept {formatAmount(a.withholdingAmount)}
                </span>
              )}
              <span className="ms-auto">
                {cur} {formatAmount(a.amount)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <TotalsBox
        rows={[
          ['Bills settled', formatAmount(p.allocatedTotal ?? '')],
          ['Withholding tax kept', formatAmount(p.withholdingTotal ?? '')],
          ['Paid', `${cur} ${formatAmount(p.amount)}`, true],
        ]}
      />
      {p.notes && (
        <section className="mb-6">
          <h2 className="font-bold">Notes</h2>
          <p className="whitespace-pre-line text-ink-secondary">{p.notes}</p>
        </section>
      )}
    </>
  );
}
