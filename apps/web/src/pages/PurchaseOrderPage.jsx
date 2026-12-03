import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { PO_STATUS_LABELS } from '@salesnergy/shared';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';

/** Today in Pakistan as YYYY-MM-DD (the server refuses future dates by this clock). */
const todayInKarachi = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());

/** Quantities stay text (never JavaScript numbers): empty, "0" and "0.000" mean nothing to receive. */
const isZeroText = (/** @type {string} */ v) => /^\s*0*(\.0*)?\s*$/.test(v);

export function PurchaseOrderPage() {
  const { id } = useParams();
  const { api } = useAuth();
  const [po, setPo] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [receivedDate, setReceivedDate] = useState(todayInKarachi);
  const [receiveLines, setReceiveLines] = useState([]);

  const load = useCallback(async () => {
    try {
      const { data } = await api.getPurchaseOrder(id);
      setPo(data);
      setReceiveLines(
        data.lines
          .filter((l) => !isZeroText(l.remainingQuantity))
          .map((l) => ({
            purchaseOrderLineId: l.id,
            description: l.description,
            remaining: l.remainingQuantity,
            quantity: l.remainingQuantity,
            serialsText: '',
          })),
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api, id]);

  useEffect(() => {
    load();
  }, [load]);

  async function doAction(action, extra = {}) {
    setError('');
    setNotice('');
    try {
      await api.poAction(id, action, { version: po.version, ...extra });
      setNotice(`Purchase order updated.`);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  /** A PO in another currency needs the exchange rate to the company base currency. */
  function submit() {
    if (po.currency === po.companyBaseCurrency) {
      doAction('submit');
      return;
    }
    const baseRate = window.prompt(
      `Exchange rate: how many ${po.companyBaseCurrency} for 1 ${po.currency}?`,
    );
    if (baseRate) doAction('submit', { baseRate: baseRate.trim() });
  }

  async function handleReceive(e) {
    e.preventDefault();
    setError('');
    try {
      const lines = receiveLines
        .filter((l) => !isZeroText(l.quantity))
        .map((l) => ({
          purchaseOrderLineId: l.purchaseOrderLineId,
          quantity: l.quantity,
          serialNumbers: l.serialsText
            .split(/[\n,]+/)
            .map((s) => s.trim())
            .filter(Boolean),
        }));
      await api.receiveGoods(id, { version: po.version, receivedDate, lines });
      setReceiveOpen(false);
      setNotice('Goods received and stock updated.');
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (!po) return <p className="text-ink-secondary">{error || 'Loading…'}</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${po.number} · ${PO_STATUS_LABELS[po.status] ?? po.status}`}
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <Link
              to="/purchase-orders"
              className="border border-line px-3 py-1.5 text-sm no-underline"
            >
              Back
            </Link>
            <Button variant="secondary" onClick={() => window.print()}>
              Print
            </Button>
            {po.status === 'draft' && <Button onClick={submit}>Submit for approval</Button>}
            {po.status === 'pending_approval' && (
              <>
                <Button onClick={() => doAction('approve')}>Approve</Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    const reason = window.prompt('Reason for returning to draft?');
                    if (reason) doAction('reject', { reason });
                  }}
                >
                  Return
                </Button>
              </>
            )}
            {po.status === 'approved' && (
              <Button onClick={() => doAction('send')}>Mark sent</Button>
            )}
            {(po.status === 'sent' || po.status === 'partially_received') && (
              <Button onClick={() => setReceiveOpen((v) => !v)}>Receive goods</Button>
            )}
            {['draft', 'pending_approval', 'approved', 'sent'].includes(po.status) && (
              <Button
                variant="secondary"
                onClick={() => {
                  const reason = window.prompt('Reason for cancelling?');
                  if (reason) doAction('cancel', { reason });
                }}
              >
                Cancel PO
              </Button>
            )}
          </div>
        }
      />

      {error && <MessageBar tone="error">{error}</MessageBar>}
      {notice && <MessageBar tone="success">{notice}</MessageBar>}

      <div className="grid gap-2 border border-line p-4 text-sm sm:grid-cols-3">
        <div>
          <strong>Vendor:</strong> {po.vendorName}
        </div>
        <div>
          <strong>Expected:</strong> {po.expectedDate ?? '—'}
        </div>
        <div>
          <strong>Grand total:</strong> {po.currency} {po.totals.grandTotal}
        </div>
        {po.baseTotal && po.currency !== po.baseCurrency && (
          <div>
            <strong>In {po.baseCurrency}:</strong> {po.baseTotal} (rate {po.baseRate})
          </div>
        )}
        {po.salesOrderNumber && (
          <div>
            <strong>Sales order:</strong> {po.salesOrderNumber}
          </div>
        )}
        {po.rejectedReason && (
          <div className="sm:col-span-3 text-ink-secondary">Returned: {po.rejectedReason}</div>
        )}
        {po.cancelReason && (
          <div className="sm:col-span-3 text-ink-secondary">Cancelled: {po.cancelReason}</div>
        )}
      </div>

      {receiveOpen && (
        <form
          onSubmit={handleReceive}
          className="space-y-3 border border-line p-4 text-sm print:hidden"
        >
          <h2 className="font-bold">Record goods receipt (GRN)</h2>
          <label className="flex max-w-xs flex-col gap-1">
            <span>Received date</span>
            <input
              type="date"
              className="border border-line bg-page px-2 py-1"
              value={receivedDate}
              onChange={(e) => setReceivedDate(e.target.value)}
              required
            />
          </label>
          {receiveLines.map((l, i) => (
            <div
              key={l.purchaseOrderLineId}
              className="grid gap-2 border-t border-line pt-2 sm:grid-cols-3"
            >
              <div>
                {l.description} (rem: {l.remaining})
              </div>
              <input
                className="border border-line bg-page px-2 py-1"
                value={l.quantity}
                onChange={(e) => {
                  const next = [...receiveLines];
                  next[i].quantity = e.target.value;
                  setReceiveLines(next);
                }}
                placeholder="Qty"
              />
              <input
                className="border border-line bg-page px-2 py-1"
                value={l.serialsText}
                onChange={(e) => {
                  const next = [...receiveLines];
                  next[i].serialsText = e.target.value;
                  setReceiveLines(next);
                }}
                placeholder="Serial numbers, comma separated (needed for serial-tracked products)"
              />
            </div>
          ))}
          <Button type="submit">Save goods receipt</Button>
        </form>
      )}

      <table className="w-full border-collapse border border-line text-sm">
        <thead>
          <tr className="border-b border-line text-left">
            <th className="p-2">Description</th>
            <th className="p-2 text-right">Ordered</th>
            <th className="p-2 text-right">Received</th>
            <th className="p-2 text-right">Unit cost</th>
            <th className="p-2 text-right">Total</th>
          </tr>
        </thead>
        <tbody>
          {po.lines.map((l) => (
            <tr key={l.id} className="border-b border-line">
              <td className="p-2">{l.description}</td>
              <td className="p-2 text-right">
                {l.quantity} {l.unit}
              </td>
              <td className="p-2 text-right">{l.receivedQuantity}</td>
              <td className="p-2 text-right">{l.unitCost}</td>
              <td className="p-2 text-right">{l.totalAmount}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {po.receipts.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-lg font-bold">Goods receipts</h2>
          <ul className="divide-y divide-line border border-line text-sm">
            {po.receipts.map((r) => (
              <li key={r.id} className="flex justify-between p-2">
                <span>
                  <strong>{r.number}</strong> · {r.receivedDate}
                </span>
                <span className="text-ink-secondary">{r.receivedByName ?? ''}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
