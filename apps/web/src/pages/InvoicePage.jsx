import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { formatDate } from '../lib/dates.js';
import { formatAmount } from '../lib/money.js';
import { apiFieldErrors } from '../customers/common.jsx';
import { ConfirmBox, accessState, noRetryOn4xx, useFinanceAccess } from '../finance/common.jsx';
import { DocLines } from '../invoices/DocLines.jsx';
import { CreditNoteForm, InvoiceEditForm, PostInvoiceForm } from '../invoices/InvoiceForms.jsx';
import { invoiceActions, invoiceStatusLabel } from '../invoices/helpers.js';

const crumb = <Link to="/invoices">Invoices</Link>;

/** @param {{ status: string }} p */
function StatusBadge({ status }) {
  const tone =
    status === 'cancelled'
      ? 'border-error text-error'
      : status === 'draft'
        ? 'border-ink'
        : 'border-success text-success';
  return (
    <span className={`border px-2 py-0.5 font-bold ${tone}`}>{invoiceStatusLabel(status)}</span>
  );
}

/**
 * One invoice (goal 19): lines, totals and status; for drafts change, post (with the base-currency
 * rate when needed) and cancel; for posted invoices print and make a credit note.
 */
export function InvoicePage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const access = useFinanceAccess();
  const canView = access.can('finance.invoice.view');
  const canManage = access.can('finance.invoice.manage');
  const [dialog, setDialog] = useState(
    /** @type {null | 'edit' | 'post' | 'cancel' | 'credit'} */ (null),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [fieldErrors, setFieldErrors] = useState(/** @type {Record<string, string>} */ ({}));

  const detail = useQuery({
    queryKey: ['invoice', id],
    queryFn: () => api.getSalesInvoice(id).then((/** @type {any} */ r) => r.data),
    enabled: canView && Boolean(id),
    retry: noRetryOn4xx,
  });

  const gate = accessState({
    access,
    allowed: canView,
    title: 'Invoice',
    what: 'invoices',
    breadcrumb: crumb,
  });
  if (gate) return gate;
  if (detail.isPending) return <p className="text-ink-secondary">Loading…</p>;
  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <>
        <PageHeader title={notFound ? 'Invoice not found' : 'Invoice'} breadcrumb={crumb} />
        <MessageBar kind={notFound ? 'info' : 'error'} className="mb-4">
          {notFound ? 'This invoice does not exist.' : errorMessage(detail.error)}
        </MessageBar>
        {!notFound && (
          <Button variant="secondary" onClick={() => detail.refetch()}>
            Try again
          </Button>
        )}
      </>
    );
  }

  const inv = /** @type {any} */ (detail.data);
  const actions = invoiceActions(inv.status, canManage);
  const name = inv.number ? `Invoice ${inv.number}` : 'Draft invoice';

  /** @param {null | 'edit' | 'post' | 'cancel' | 'credit'} next */
  function open(next) {
    setProblem('');
    setNotice('');
    setFieldErrors({});
    setDialog(next);
  }

  /** @param {() => Promise<unknown>} call @param {string} done */
  async function run(call, done) {
    setBusy(true);
    setProblem('');
    setNotice('');
    setFieldErrors({});
    try {
      await call();
      setDialog(null);
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['journals'] });
      if (inv.salesOrderId) {
        queryClient.invalidateQueries({ queryKey: ['sales-order', inv.salesOrderId] });
      }
      await detail.refetch();
      setNotice(done);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        setDialog(null);
        setProblem(
          'Someone else changed this invoice. It has been reloaded; check it and try again.',
        );
        await detail.refetch();
      } else {
        setFieldErrors(apiFieldErrors(err));
        setProblem(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  }

  /** @param {{ invoiceId: string, lines: any[], reason: string }} data */
  async function makeCreditNote(data) {
    setBusy(true);
    setProblem('');
    try {
      const r = /** @type {any} */ (await api.createCreditNote(data));
      navigate(`/credit-notes/${(r?.data ?? r).id}`);
    } catch (err) {
      setProblem(errorMessage(err));
      setBusy(false);
    }
  }

  /** @type {[string, import('react').ReactNode][]} */
  const details = [
    [
      'Customer',
      inv.customerId ? (
        <Link to={`/customers/${inv.customerId}`}>{inv.customerName}</Link>
      ) : (
        inv.customerName
      ),
    ],
    [
      'Sales order',
      inv.salesOrderId ? (
        <Link to={`/sales-orders/${inv.salesOrderId}`}>{inv.salesOrderNumber || 'Open order'}</Link>
      ) : null,
    ],
    [
      'Delivery note',
      inv.deliveryNoteId ? (
        <Link to={`/delivery-notes/${inv.deliveryNoteId}`}>
          {inv.deliveryNoteNumber || 'Open delivery note'}
        </Link>
      ) : null,
    ],
    ['Invoice date', inv.invoiceDate ? formatDate(inv.invoiceDate) : null],
    ['Due date', inv.dueDate ? formatDate(inv.dueDate) : null],
    ['Currency', inv.currency],
  ];
  if (inv.baseRate && inv.baseCurrency && inv.baseCurrency !== inv.currency) {
    details.push(['Exchange rate', `1 ${inv.currency} = ${inv.baseRate} ${inv.baseCurrency}`]);
  }
  if (inv.openAmount !== undefined && inv.openAmount !== null && inv.status !== 'draft') {
    details.push(['Still to be paid', `${inv.currency} ${formatAmount(inv.openAmount)}`]);
  }
  if (inv.journalEntryId) {
    details.push([
      'Accounts',
      <Link key="j" to={`/finance/journals/${inv.journalEntryId}`}>
        Open the journal
      </Link>,
    ]);
  }
  const creditNotes = /** @type {any[]} */ (inv.creditNotes ?? []);

  return (
    <>
      <PageHeader title={name} breadcrumb={crumb} />
      <p className="mb-4">
        Status: <StatusBadge status={inv.status} />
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
      {inv.status === 'draft' && (
        <MessageBar kind="info" className="mb-4">
          This is a draft. Check it, then post it to record it in the accounts.
        </MessageBar>
      )}

      {actions.length > 0 && dialog === null && (
        <div className="mb-6 flex flex-wrap gap-2">
          {actions.includes('post') && (
            <Button onClick={() => open('post')} disabled={busy}>
              Post invoice
            </Button>
          )}
          {actions.includes('edit') && (
            <Button variant="secondary" onClick={() => open('edit')} disabled={busy}>
              Change dates and notes
            </Button>
          )}
          {actions.includes('print') && (
            <Link to={`/invoices/${id}/print`} className="self-center font-bold">
              Print
            </Link>
          )}
          {actions.includes('credit') && (
            <Button variant="secondary" onClick={() => open('credit')} disabled={busy}>
              Make credit note
            </Button>
          )}
          {actions.includes('cancel') && (
            <Button variant="danger" onClick={() => open('cancel')} disabled={busy}>
              Cancel draft
            </Button>
          )}
        </div>
      )}

      {dialog === 'edit' && (
        <InvoiceEditForm
          key={inv.version}
          invoice={inv}
          busy={busy}
          serverErrors={fieldErrors}
          onCancel={() => open(null)}
          onSave={(data) => run(() => api.updateSalesInvoice(id, data), `${name} is saved.`)}
        />
      )}
      {dialog === 'post' && (
        <PostInvoiceForm
          invoice={inv}
          busy={busy}
          serverError={fieldErrors.baseRate}
          onCancel={() => open(null)}
          onPost={(data) => run(() => api.postSalesInvoice(id, data), 'The invoice is posted.')}
        />
      )}
      {dialog === 'cancel' && (
        <ConfirmBox
          title={`Cancel ${name.toLowerCase()}?`}
          confirmText="Cancel draft"
          danger
          busy={busy}
          onCancel={() => open(null)}
          onConfirm={() =>
            run(
              () => api.cancelSalesInvoice(id, { version: inv.version }),
              'The draft is cancelled.',
            )
          }
        >
          The draft is cancelled and the order quantities can be invoiced again. This cannot be
          undone.
        </ConfirmBox>
      )}
      {dialog === 'credit' && (
        <CreditNoteForm
          invoice={inv}
          busy={busy}
          onCancel={() => open(null)}
          onSave={makeCreditNote}
        />
      )}

      <dl className="mb-6 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
        {details.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="font-bold">{label}</dt>
            <dd className="break-words text-ink-secondary">{value || 'Not set'}</dd>
          </div>
        ))}
      </dl>

      <h2 className="mb-3 text-xl font-bold">Items</h2>
      <DocLines doc={inv} />

      {inv.notes && (
        <section className="mb-6">
          <h2 className="font-bold">Notes</h2>
          <p className="whitespace-pre-line text-ink-secondary">{inv.notes}</p>
        </section>
      )}

      {creditNotes.length > 0 && (
        <section className="mb-6">
          <h2 className="mb-2 text-xl font-bold">Credit notes</h2>
          <ul className="flex flex-col border-t border-line">
            {creditNotes.map((c) => (
              <li key={c.id} className="flex flex-wrap gap-x-4 border-b border-line py-2">
                <Link to={`/credit-notes/${c.id}`} className="font-bold">
                  {c.number || 'Draft credit note'}
                </Link>
                <span>{c.status === 'posted' ? 'Posted' : 'Draft'}</span>
                {c.total !== undefined && (
                  <span className="ms-auto">
                    {inv.currency} {formatAmount(c.total)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
