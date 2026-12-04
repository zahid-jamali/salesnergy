import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { formatDate } from '../lib/dates.js';
import { ConfirmBox, accessState, noRetryOn4xx, useFinanceAccess } from '../finance/common.jsx';
import { DocLines } from '../invoices/DocLines.jsx';

const crumb = <Link to="/invoices">Invoices</Link>;

/** One credit note (goal 19): lines, totals and, for drafts, "Post" (confirm). */
export function CreditNotePage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const queryClient = useQueryClient();
  const access = useFinanceAccess();
  const canView = access.can('finance.invoice.view');
  const canManage = access.can('finance.invoice.manage');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');

  const detail = useQuery({
    queryKey: ['credit-note', id],
    queryFn: () => api.getCreditNote(id).then((/** @type {any} */ r) => r.data),
    enabled: canView && Boolean(id),
    retry: noRetryOn4xx,
  });

  const gate = accessState({
    access,
    allowed: canView,
    title: 'Credit note',
    what: 'credit notes',
    breadcrumb: crumb,
  });
  if (gate) return gate;
  if (detail.isPending) return <p className="text-ink-secondary">Loading…</p>;
  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <>
        <PageHeader title={notFound ? 'Credit note not found' : 'Credit note'} breadcrumb={crumb} />
        <MessageBar kind={notFound ? 'info' : 'error'} className="mb-4">
          {notFound ? 'This credit note does not exist.' : errorMessage(detail.error)}
        </MessageBar>
        {!notFound && (
          <Button variant="secondary" onClick={() => detail.refetch()}>
            Try again
          </Button>
        )}
      </>
    );
  }

  const c = /** @type {any} */ (detail.data);
  const name = c.number ? `Credit note ${c.number}` : 'Draft credit note';

  async function post() {
    setBusy(true);
    setProblem('');
    try {
      await api.postCreditNote(id, c.version ? { version: c.version } : {});
      setAsking(false);
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['journals'] });
      if (c.invoiceId) queryClient.invalidateQueries({ queryKey: ['invoice', c.invoiceId] });
      await detail.refetch();
      setNotice('The credit note is posted.');
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title={name} breadcrumb={crumb} />
      <p className="mb-4">
        Status:{' '}
        <span
          className={`border px-2 py-0.5 font-bold ${c.status === 'posted' ? 'border-success text-success' : 'border-ink'}`}
        >
          {c.status === 'posted' ? 'Posted' : c.status === 'draft' ? 'Draft' : c.status}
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
      {canManage && c.status === 'draft' && !asking && (
        <div className="mb-6">
          <Button onClick={() => setAsking(true)}>Post credit note</Button>
        </div>
      )}
      {asking && (
        <ConfirmBox
          title={`Post ${name.toLowerCase()}?`}
          confirmText="Post credit note"
          busy={busy}
          onConfirm={post}
          onCancel={() => setAsking(false)}
        >
          Posting records the credit note in the accounts and lowers what the customer owes. It
          cannot be changed afterwards.
        </ConfirmBox>
      )}

      <dl className="mb-6 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
        <div>
          <dt className="font-bold">Invoice</dt>
          <dd className="text-ink-secondary">
            {c.invoiceId ? (
              <Link to={`/invoices/${c.invoiceId}`}>{c.invoiceNumber || 'Open invoice'}</Link>
            ) : (
              'Not set'
            )}
          </dd>
        </div>
        <div>
          <dt className="font-bold">Customer</dt>
          <dd className="text-ink-secondary">{c.customerName || 'Not set'}</dd>
        </div>
        <div>
          <dt className="font-bold">Date</dt>
          <dd className="text-ink-secondary">
            {c.date || c.creditNoteDate ? formatDate(c.date ?? c.creditNoteDate) : 'Not set'}
          </dd>
        </div>
        {c.journalEntryId && (
          <div>
            <dt className="font-bold">Accounts</dt>
            <dd>
              <Link to={`/finance/journals/${c.journalEntryId}`}>Open the journal</Link>
            </dd>
          </div>
        )}
        <div className="sm:col-span-2">
          <dt className="font-bold">Reason</dt>
          <dd className="break-words whitespace-pre-line text-ink-secondary">
            {c.reason || 'Not set'}
          </dd>
        </div>
      </dl>

      <h2 className="mb-3 text-xl font-bold">Items</h2>
      <DocLines doc={c} />
    </>
  );
}
