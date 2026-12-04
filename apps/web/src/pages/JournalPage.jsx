import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { formatDate } from '../lib/dates.js';
import { formatAmount } from '../lib/money.js';
import {
  CELL,
  ConfirmBox,
  accessState,
  noRetryOn4xx,
  useFinanceAccess,
} from '../finance/common.jsx';
import { sourceLabel } from '../finance/helpers.js';

const crumb = <Link to="/finance/journals">Journals</Link>;

/** Where the journal came from, as a link when there is a page for it. @param {any} j */
function sourceLink(j) {
  if (j.source === 'invoice' && j.sourceId)
    return <Link to={`/invoices/${j.sourceId}`}>Open invoice</Link>;
  if (j.source === 'credit_note' && j.sourceId) {
    return <Link to={`/credit-notes/${j.sourceId}`}>Open credit note</Link>;
  }
  return null;
}

/** One posted journal (goal 19) with its lines; "Reverse" posts a mirror entry (never an edit). */
export function JournalPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const queryClient = useQueryClient();
  const access = useFinanceAccess();
  const canView = access.can('finance.journal.view');
  const canPost = access.can('finance.journal.post');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');

  const detail = useQuery({
    queryKey: ['journal', id],
    queryFn: () => api.getJournal(id).then((/** @type {any} */ r) => r.data),
    enabled: canView && Boolean(id),
    retry: noRetryOn4xx,
  });

  const gate = accessState({
    access,
    allowed: canView,
    title: 'Journal',
    what: 'journals',
    breadcrumb: crumb,
  });
  if (gate) return gate;
  if (detail.isPending) return <p className="text-ink-secondary">Loading…</p>;
  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <>
        <PageHeader title={notFound ? 'Journal not found' : 'Journal'} breadcrumb={crumb} />
        <MessageBar kind={notFound ? 'info' : 'error'} className="mb-4">
          {notFound ? 'This journal does not exist.' : errorMessage(detail.error)}
        </MessageBar>
        {!notFound && (
          <Button variant="secondary" onClick={() => detail.refetch()}>
            Try again
          </Button>
        )}
      </>
    );
  }

  const j = /** @type {any} */ (detail.data);
  const lines = /** @type {any[]} */ (j.lines ?? []);
  const canReverse = canPost && j.status === 'posted' && j.source !== 'reversal' && !j.reversedById;

  async function reverse() {
    setBusy(true);
    setProblem('');
    try {
      const r = /** @type {any} */ (await api.reverseJournal(id));
      setAsking(false);
      queryClient.invalidateQueries({ queryKey: ['journals'] });
      await detail.refetch();
      setNotice(`Reversed by journal ${r?.data?.number ?? ''}.`);
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title={`Journal ${j.number}`} breadcrumb={crumb} />
      <p className="mb-4">
        Status:{' '}
        <span className="border border-ink px-2 py-0.5 font-bold">
          {j.status === 'reversed' ? 'Reversed' : 'Posted'}
        </span>
      </p>
      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem}
        </MessageBar>
      )}
      {notice && (
        <MessageBar kind="success" className="mb-4">
          {notice}
        </MessageBar>
      )}
      {j.reversedById && (
        <MessageBar kind="info" className="mb-4">
          This journal was reversed.{' '}
          <Link to={`/finance/journals/${j.reversedById}`}>Open the reversal</Link>
        </MessageBar>
      )}
      {j.reversalOfId && (
        <MessageBar kind="info" className="mb-4">
          This journal reverses another one.{' '}
          <Link to={`/finance/journals/${j.reversalOfId}`}>Open the original</Link>
        </MessageBar>
      )}
      {canReverse && !asking && (
        <div className="mb-6">
          <Button variant="danger" onClick={() => setAsking(true)}>
            Reverse
          </Button>
        </div>
      )}
      {asking && (
        <ConfirmBox
          title={`Reverse journal ${j.number}?`}
          confirmText="Reverse journal"
          danger
          busy={busy}
          onConfirm={reverse}
          onCancel={() => setAsking(false)}
        >
          A new journal with the same lines swapped is posted today. The original stays as it is.
          This cannot be undone.
        </ConfirmBox>
      )}

      <dl className="mb-6 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
        <div>
          <dt className="font-bold">Date</dt>
          <dd className="text-ink-secondary">{formatDate(j.date)}</dd>
        </div>
        <div>
          <dt className="font-bold">Made by</dt>
          <dd className="text-ink-secondary">
            {sourceLabel(j.source)} {sourceLink(j)}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="font-bold">Description</dt>
          <dd className="break-words whitespace-pre-line text-ink-secondary">{j.memo}</dd>
        </div>
        {j.createdByName && (
          <div>
            <dt className="font-bold">Posted by</dt>
            <dd className="text-ink-secondary">{j.createdByName}</dd>
          </div>
        )}
      </dl>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-table-header">
              <th className={`${CELL} text-start`}>Account</th>
              <th className={`${CELL} text-end`}>Debit</th>
              <th className={`${CELL} text-end`}>Credit</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td className={CELL}>
                  <Link to={`/finance/ledger?accountId=${l.accountId}`}>
                    {l.accountCode} {l.accountName}
                  </Link>
                  {l.memo && <span className="block text-ink-secondary">{l.memo}</span>}
                </td>
                <td className={`${CELL} text-end`}>{formatAmount(l.debit)}</td>
                <td className={`${CELL} text-end`}>{formatAmount(l.credit)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-bold">
              <td className={`${CELL} text-end`}>Total ({j.currency})</td>
              <td className={`${CELL} text-end`}>{formatAmount(j.total)}</td>
              <td className={`${CELL} text-end`}>{formatAmount(j.total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </>
  );
}
