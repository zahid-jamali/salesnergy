import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { formatAmount } from '../lib/money.js';
import { formatDate } from '../lib/dates.js';
import { apiFieldErrors, useCrmAccess } from '../customers/common.jsx';
import { formatDateTime } from '../deal-detail/words.js';
import { NoteForm } from '../quotation-view/NoteForm.jsx';
import { MakeInvoiceButton } from '../invoices/MakeInvoiceButton.jsx';
import { OrderLines } from '../sales-orders/OrderLines.jsx';
import { ConfirmOrderForm, OrderEditForm } from '../sales-orders/OrderForms.jsx';
import { useOrderWords } from '../sales-orders/words.js';
import { has, orderActions, statusLabel, teamSentence } from '../sales-orders/helpers.js';

const noRetryOn4xx = (/** @type {number} */ count, /** @type {unknown} */ err) =>
  !(err instanceof ApiError && err.status < 500) && count < 2;

/** @param {{ status: string }} p */
function StatusBadge({ status }) {
  const tone =
    status === 'cancelled'
      ? 'border-error text-error'
      : status === 'draft'
        ? 'border-ink'
        : 'border-success text-success';
  return <span className={`border px-2 py-0.5 font-bold ${tone}`}>{statusLabel(status)}</span>;
}

/**
 * One sales order (goal 16): details, lines, totals, and for drafts edit, confirm and cancel.
 * Contract: docs/planning/goal-16-plan.md. Buttons only show what the server will allow; it checks again.
 */
export function SalesOrderPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const queryClient = useQueryClient();
  const words = useOrderWords();
  const access = useCrmAccess();
  const [dialog, setDialog] = useState(/** @type {null | 'edit' | 'confirm' | 'cancel'} */ (null));
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [fieldErrors, setFieldErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [busy, setBusy] = useState(false);

  const canView = access.can('sales.order.view');
  const canManage = access.can('sales.order.manage');

  const detail = useQuery({
    queryKey: ['sales-order', id],
    queryFn: () => api.getSalesOrder(id).then((/** @type {any} */ r) => r.data),
    enabled: canView && Boolean(id),
    retry: noRetryOn4xx,
  });

  /**
   * Saves a change. On 409 VERSION_CONFLICT someone else changed the order: reload and say so.
   * @param {(order: any) => Promise<unknown>} call @param {string} done
   */
  async function run(call, done) {
    setBusy(true);
    setProblem('');
    setNotice('');
    setFieldErrors({});
    try {
      await call(detail.data);
      setDialog(null);
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
      await detail.refetch();
      setNotice(done);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setDialog(null);
        setProblem(
          err.code === 'VERSION_CONFLICT'
            ? `Someone else changed this ${words.orderLc} while you were working. It has been reloaded; check it and try again.`
            : errorMessage(err),
        );
        queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
        await detail.refetch();
      } else {
        setFieldErrors(apiFieldErrors(err));
        setProblem(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  }

  /** @param {null | 'edit' | 'confirm' | 'cancel'} next */
  function open(next) {
    setProblem('');
    setNotice('');
    setFieldErrors({});
    setDialog(next);
  }

  const back = <Link to="/sales-orders">{words.orders}</Link>;

  if (access.isPending || (canView && detail.isPending)) {
    return <p className="text-ink-secondary">Loading…</p>;
  }
  if (access.isError || !canView) {
    return (
      <>
        <PageHeader title={words.order} breadcrumb={back} />
        <MessageBar kind={access.isError ? 'error' : 'info'}>
          {access.isError
            ? errorMessage(access.error)
            : `You do not have access to ${words.ordersLc}.`}
        </MessageBar>
      </>
    );
  }
  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <>
        <PageHeader title={notFound ? `${words.order} not found` : words.order} breadcrumb={back} />
        <MessageBar kind={notFound ? 'info' : 'error'} className="mb-4">
          {notFound
            ? `This ${words.orderLc} does not exist or is not shared with you.`
            : errorMessage(detail.error)}
        </MessageBar>
        {notFound ? (
          <Link to="/sales-orders">Back to {words.ordersLc}</Link>
        ) : (
          <Button variant="secondary" onClick={() => detail.refetch()}>
            Try again
          </Button>
        )}
      </>
    );
  }

  const o = /** @type {any} */ (detail.data);
  const actions = orderActions(o.status, canManage);
  const team = teamSentence(o.teamPath);
  const name = `${words.order} ${o.number}`;

  /** @type {[string, import('react').ReactNode][]} */
  const details = [
    [
      words.quotation,
      o.quotationId ? (
        <Link to={`/quotations/${o.quotationId}`}>
          {o.quotationNumber || `Open ${words.quotation.toLowerCase()}`}
        </Link>
      ) : null,
    ],
    [
      words.deal,
      o.dealId ? (
        <Link to={`/deals/${o.dealId}`}>{o.dealTitle || `Open ${words.deal.toLowerCase()}`}</Link>
      ) : null,
    ],
    [
      words.customer,
      o.customerId ? <Link to={`/customers/${o.customerId}`}>{o.customerName}</Link> : null,
    ],
    [
      'Owner',
      o.ownerName ? (
        <>
          {o.ownerName}
          {team && <span className="block text-sm">{team}</span>}
        </>
      ) : null,
    ],
    ['Currency', o.currency],
    ['Customer PO number', o.customerReference],
    ['Expected delivery date', o.expectedDeliveryDate ? formatDate(o.expectedDeliveryDate) : null],
    ['Delivery address', o.deliveryAddress],
    ['Made on', o.createdAt ? formatDateTime(o.createdAt) : null],
  ];
  if (o.confirmedAt) {
    details.push(['Confirmed on', formatDateTime(o.confirmedAt)]);
    if (has(o.baseNetTotal) && o.baseCurrency) {
      details.push([
        `Value before tax in ${o.baseCurrency}`,
        <>
          {o.baseCurrency} {formatAmount(o.baseNetTotal)}
          {has(o.baseRate) && o.baseCurrency !== o.currency && (
            <span className="block text-sm">
              Rate: 1 {o.currency} = {o.baseRate} {o.baseCurrency}
            </span>
          )}
        </>,
      ]);
    }
  }

  return (
    <>
      <PageHeader title={name} breadcrumb={back} />

      <p className="mb-4">
        Status: <StatusBadge status={o.status} />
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

      {o.status === 'confirmed' && (
        <MessageBar kind="info" className="mb-4">
          Confirmed — waiting for operations.
        </MessageBar>
      )}
      {o.status === 'cancelled' && (
        <MessageBar kind="warning" className="mb-4">
          This {words.orderLc} was cancelled
          {o.cancelledAt ? ` on ${formatDateTime(o.cancelledAt)}` : ''}.
          {o.cancelReason ? ` Reason: “${o.cancelReason}”` : ''}
        </MessageBar>
      )}

      {actions.length > 0 && dialog === null && (
        <div className="mb-6 flex flex-wrap gap-2">
          {actions.includes('confirm') && (
            <Button onClick={() => open('confirm')} disabled={busy}>
              Confirm order
            </Button>
          )}
          {actions.includes('edit') && (
            <Button variant="secondary" onClick={() => open('edit')} disabled={busy}>
              Edit delivery details
            </Button>
          )}
          {actions.includes('cancel') && (
            <Button variant="danger" onClick={() => open('cancel')} disabled={busy}>
              Cancel order
            </Button>
          )}
        </div>
      )}

      {dialog === null && <MakeInvoiceButton order={o} />}

      {dialog === 'edit' && (
        <OrderEditForm
          key={o.version}
          order={o}
          busy={busy}
          serverErrors={fieldErrors}
          onCancel={() => open(null)}
          onSave={(data) => run(() => api.updateSalesOrder(id, data), `${name} is saved.`)}
        />
      )}
      {dialog === 'confirm' && (
        <ConfirmOrderForm
          order={o}
          word={words.order}
          busy={busy}
          serverError={fieldErrors.baseRate}
          onCancel={() => open(null)}
          onConfirm={(data) =>
            run(
              () => api.confirmSalesOrder(id, data),
              `${name} is confirmed and sent to operations.`,
            )
          }
        />
      )}
      {dialog === 'cancel' && (
        <NoteForm
          title={`Cancel ${name}`}
          label="Why is it cancelled?"
          helper="For example: customer withdrew the order. This cannot be undone."
          required
          submitText="Cancel order"
          closeText="Keep the order"
          busy={busy}
          onCancel={() => open(null)}
          onConfirm={(reason) =>
            run(
              (current) => api.cancelSalesOrder(id, { version: current.version, reason }),
              `${name} is cancelled.`,
            )
          }
        />
      )}

      <dl className="mb-6 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
        {details.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="font-bold">{label}</dt>
            <dd className="break-words whitespace-pre-line text-ink-secondary">
              {value || 'Not set'}
            </dd>
          </div>
        ))}
      </dl>

      <h2 className="mb-3 text-xl font-bold">Items</h2>
      <OrderLines order={o} />

      {o.notes && (
        <section className="mb-6">
          <h2 className="font-bold">Notes</h2>
          <p className="whitespace-pre-line text-ink-secondary">{o.notes}</p>
        </section>
      )}
    </>
  );
}
