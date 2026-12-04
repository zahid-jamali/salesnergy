import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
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
import {
  chequeStatusLabel,
  isPostDated,
  methodLabel,
  moneyAccountLabel,
  receiptActions,
  todayText,
} from '../payments/helpers.js';

const crumb = <Link to="/receipts">Receipts</Link>;

/**
 * One receipt (goal 20): what it settles, post it, void it, and for cheques mark them cleared or
 * bounced. A post-dated cheque cannot be cleared before its date.
 */
export function ReceiptPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const access = useFinanceAccess();
  const canView = access.can('finance.receipt.view');
  const canManage = access.can('finance.receipt.manage');
  const [dialog, setDialog] = useState(
    /** @type {null | 'post' | 'void' | 'clear' | 'bounce'} */ (null),
  );
  const today = todayText();
  const [clearDate, setClearDate] = useState(today);

  const detail = useQuery({
    queryKey: ['receipt', id],
    queryFn: () => api.getReceipt(id).then((/** @type {any} */ r) => r.data),
    enabled: canView && Boolean(id),
    retry: noRetryOn4xx,
  });
  const runner = useDocRunner({
    refetch: () => detail.refetch(),
    invalidate: ['receipts', 'invoices', 'invoice', 'open-invoices'],
  });

  const gate = accessState({
    access,
    allowed: canView,
    title: 'Receipt',
    what: 'receipts',
    breadcrumb: crumb,
  });
  if (gate) return gate;
  const waiting = detailState({ query: detail, title: 'Receipt', crumb, what: 'receipt' });
  if (waiting) return waiting;

  const rc = /** @type {any} */ (detail.data);
  const actions = receiptActions(rc, canManage, today);
  const name = rc.number ? `Receipt ${rc.number}` : 'Draft receipt';
  const cheque = rc.method === 'cheque' ? rc.cheque : null;
  const postDated =
    cheque && (cheque.status ?? 'pending') === 'pending' && isPostDated(cheque, today);
  const allocations = /** @type {any[]} */ (rc.allocations ?? []);
  const cur = rc.currency ?? '';

  /** @param {null | 'post' | 'void' | 'clear' | 'bounce'} next */
  function open(next) {
    runner.reset();
    setDialog(next);
  }

  /** @param {'post' | 'void' | 'clear' | 'bounce'} action @param {object} extra @param {string} done */
  const act = (action, extra, done) =>
    runner.run(
      () => api.receiptAction(id, action, { version: rc.version, ...extra }),
      done,
      () => setDialog(null),
    );

  /** @type {[string, import('react').ReactNode][]} */
  const details = [
    [
      'Customer',
      rc.customerId ? <Link to={`/customers/${rc.customerId}`}>{rc.customerName}</Link> : null,
    ],
    ['Date received', rc.receiptDate ? formatDate(rc.receiptDate) : null],
    ['How', methodLabel(rc.method)],
    ['Into', moneyAccountLabel({ code: rc.moneyAccountCode, name: rc.moneyAccountName }) || null],
    ['Reference', rc.reference],
  ];
  if (cheque) {
    details.push(
      ['Cheque', [cheque.number, cheque.bank].filter(Boolean).join(' · ')],
      ['Cheque date', cheque.date ? formatDate(cheque.date) : null],
      ['Cheque status', chequeStatusLabel(cheque.status ?? 'pending')],
    );
    if (cheque.clearedDate) details.push(['Cleared on', formatDate(cheque.clearedDate)]);
  }
  if (rc.journalEntryId) {
    details.push([
      'Accounts',
      <Link key="j" to={`/finance/journals/${rc.journalEntryId}`}>
        Open the journal{rc.journalNumber ? ` ${rc.journalNumber}` : ''}
      </Link>,
    ]);
  }
  if (cheque?.clearingJournalId) {
    details.push([
      'Clearing',
      <Link key="c" to={`/finance/journals/${cheque.clearingJournalId}`}>
        Open the clearing journal
      </Link>,
    ]);
  }
  if (rc.voidReason) details.push(['Why it was voided', rc.voidReason]);
  if (rc.bounceReason) details.push(['Why it bounced', rc.bounceReason]);

  return (
    <>
      <PageHeader title={name} breadcrumb={crumb} />
      <p className="mb-4">
        Status: <StatusBadge status={rc.status} />
      </p>
      <Bars problem={runner.problem} notice={runner.notice} />
      {rc.status === 'draft' && (
        <MessageBar kind="info" className="mb-4">
          This is a draft. Check it, then post it to record it in the accounts.
        </MessageBar>
      )}
      {postDated && (
        <MessageBar kind="info" className="mb-4">
          This is a post-dated cheque. It can be cleared on or after {formatDate(cheque.date)}.
        </MessageBar>
      )}

      {actions.length > 0 && dialog === null && (
        <div className="mb-6 flex flex-wrap gap-2">
          {actions.includes('post') && (
            <Button onClick={() => open('post')} disabled={runner.busy}>
              Post receipt
            </Button>
          )}
          {actions.includes('clear') && (
            <Button onClick={() => open('clear')} disabled={runner.busy}>
              Cheque cleared
            </Button>
          )}
          {actions.includes('bounce') && (
            <Button variant="secondary" onClick={() => open('bounce')} disabled={runner.busy}>
              Cheque bounced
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
          confirmText="Post receipt"
          busy={runner.busy}
          onCancel={() => open(null)}
          onConfirm={() => act('post', {}, 'The receipt is posted.')}
        >
          The money and the invoices it settles are recorded in the accounts. To undo it later you
          will need to void it.
        </ConfirmBox>
      )}
      {dialog === 'clear' && (
        <section className="mb-6 border border-line p-4" aria-label="Cheque cleared">
          <h2 className="mb-2 text-lg font-bold">Mark the cheque as cleared?</h2>
          <p className="mb-3">
            The money moves from cheques in hand to {rc.moneyAccountName || 'the bank account'}.
          </p>
          <TextField
            label="Date cleared"
            type="date"
            required
            className="mb-4 max-w-xs"
            min={cheque?.date ? String(cheque.date).slice(0, 10) : undefined}
            max={today}
            value={clearDate}
            onChange={(e) => setClearDate(e.target.value)}
          />
          <div className="flex flex-wrap gap-3">
            <Button
              busy={runner.busy}
              busyText="Working…"
              disabled={!clearDate}
              onClick={() => act('clear', { date: clearDate }, 'The cheque is marked as cleared.')}
            >
              Cheque cleared
            </Button>
            <Button variant="secondary" onClick={() => open(null)} disabled={runner.busy}>
              Back
            </Button>
          </div>
        </section>
      )}
      {dialog === 'bounce' && (
        <ReasonBox
          title="Mark the cheque as bounced?"
          confirmText="Cheque bounced"
          busy={runner.busy}
          onCancel={() => open(null)}
          onConfirm={(reason) => act('bounce', { reason }, 'The cheque is marked as bounced.')}
        >
          The receipt is reversed and the invoices it paid are open again. This cannot be undone.
        </ReasonBox>
      )}
      {dialog === 'void' && (
        <ReasonBox
          title={`Void ${name.toLowerCase()}?`}
          confirmText="Void receipt"
          busy={runner.busy}
          onCancel={() => open(null)}
          onConfirm={(reason) => act('void', { reason }, 'The receipt is void.')}
        >
          {rc.status === 'draft'
            ? 'The draft is cancelled. This cannot be undone.'
            : 'A reversal is posted and the invoices it paid are open again. This cannot be undone.'}
        </ReasonBox>
      )}

      <DetailList items={details} />

      <h2 className="mb-3 text-xl font-bold">Invoices settled</h2>
      {allocations.length === 0 ? (
        <p className="mb-4 text-ink-secondary">This receipt does not settle any invoice.</p>
      ) : (
        <ul className="mb-4 flex flex-col border-t border-line">
          {allocations.map((a) => (
            <li
              key={a.id ?? a.invoiceId}
              className="flex flex-wrap gap-x-4 border-b border-line py-2"
            >
              <Link to={`/invoices/${a.invoiceId}`} className="font-bold">
                {a.invoiceNumber || 'Invoice'}
              </Link>
              {a.currency && a.currency !== cur && a.rate && (
                <span className="text-sm text-ink-secondary">
                  {a.currency} {formatAmount(a.amount)} at {a.rate}
                </span>
              )}
              {a.withholdingAmount && !/^0*(\.0*)?$/.test(String(a.withholdingAmount)) && (
                <span className="text-sm text-ink-secondary">
                  Tax deducted {formatAmount(a.withholdingAmount)}
                </span>
              )}
              <span className="ms-auto">
                {cur} {formatAmount(a.baseAmount ?? a.amount)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <TotalsBox
        rows={[
          ['Received', `${cur} ${formatAmount(rc.amount)}`],
          ['Settles invoices', formatAmount(rc.allocatedTotal)],
          ['Withholding tax', formatAmount(rc.withholdingTotal)],
          ['Kept as advance', formatAmount(rc.unallocatedAmount), true],
        ]}
      />
      {rc.notes && (
        <section className="mb-6">
          <h2 className="font-bold">Notes</h2>
          <p className="whitespace-pre-line text-ink-secondary">{rc.notes}</p>
        </section>
      )}
    </>
  );
}
