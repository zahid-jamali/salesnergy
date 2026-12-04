import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatDate } from '../lib/dates.js';
import { errorMessage } from '../lib/forms.js';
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
import { approvalDocActions, moneyAccountLabel } from '../payments/helpers.js';

const crumb = <Link to="/expenses">Expenses</Link>;

/** One expense (goal 20): lines, receipt file, and submit / approve / post / void. */
export function ExpensePage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const access = useFinanceAccess();
  const canView = access.can('finance.expense.view');
  const can = {
    manage: access.can('finance.expense.manage'),
    approve: access.can('finance.payable.approve'),
  };
  const [fileProblem, setFileProblem] = useState('');
  const detail = useQuery({
    queryKey: ['expense', id],
    queryFn: () => api.getExpense(id).then((/** @type {any} */ r) => r.data),
    enabled: canView && Boolean(id),
    retry: noRetryOn4xx,
  });
  const runner = useDocRunner({ refetch: () => detail.refetch(), invalidate: ['expenses'] });

  const gate = accessState({
    access,
    allowed: canView,
    title: 'Expense',
    what: 'expenses',
    breadcrumb: crumb,
  });
  if (gate) return gate;
  const waiting = detailState({ query: detail, title: 'Expense', crumb, what: 'expense' });
  if (waiting) return waiting;

  const x = /** @type {any} */ (detail.data);
  const name = x.number ? `Expense ${x.number}` : 'Draft expense';
  const cur = x.currency ?? '';
  const totals = docTotals(x);
  const actions = approvalDocActions(x.status, can).filter((a) => a !== 'pay');

  async function openFile() {
    setFileProblem('');
    try {
      const blob = await api.fileBlob(x.receiptFileId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = x.receiptFileName ?? 'expense-receipt';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setFileProblem(errorMessage(err));
    }
  }

  /** @type {[string, import('react').ReactNode][]} */
  const details = [
    ['Paid to', x.payee],
    ['Date', x.expenseDate ? formatDate(x.expenseDate) : null],
    [
      'Paid from',
      moneyAccountLabel({ code: x.moneyAccountCode, name: x.moneyAccountName }) || null,
    ],
    ['Reference', x.reference],
  ];
  if (x.journalEntryId) {
    details.push([
      'Accounts',
      <Link key="j" to={`/finance/journals/${x.journalEntryId}`}>
        Open the journal
      </Link>,
    ]);
  }
  if (x.voidReason) details.push(['Why it was voided', x.voidReason]);

  return (
    <>
      <PageHeader title={name} breadcrumb={crumb} />
      <p className="mb-4">
        Status: <StatusBadge status={x.status} />
      </p>
      <Bars problem={runner.problem || fileProblem} notice={runner.notice} />
      {x.status === 'submitted' && !can.approve && (
        <MessageBar kind="info" className="mb-4">
          This expense is waiting for a manager to approve it.
        </MessageBar>
      )}
      <ApprovalActions
        actions={actions}
        name={name}
        status={x.status}
        busy={runner.busy}
        editTo={`/expenses/${id}/edit`}
        onOpen={runner.reset}
        onAction={(action, extra, done, close) =>
          runner.run(
            () => api.expenseAction(id, action, { version: x.version, ...extra }),
            done,
            close,
          )
        }
      />
      <DetailList items={details} />
      <h2 className="mb-3 text-xl font-bold">Lines</h2>
      <LineList lines={/** @type {any[]} */ (x.lines ?? [])} currency={cur} />
      <TotalsBox
        rows={[
          ['Before tax', formatAmount(totals.net)],
          ['Input tax', formatAmount(totals.tax)],
          ['Total paid', `${cur} ${formatAmount(totals.total)}`, true],
        ]}
      />
      {x.receiptFileId && (
        <p className="mb-6">
          <Button variant="link" onClick={openFile}>
            Download the receipt file
          </Button>
        </p>
      )}
      {x.notes && (
        <section className="mb-6">
          <h2 className="font-bold">Notes</h2>
          <p className="whitespace-pre-line text-ink-secondary">{x.notes}</p>
        </section>
      )}
    </>
  );
}
