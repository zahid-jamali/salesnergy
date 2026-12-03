import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { DELIVERY_NOTE_STATUSES, DELIVERY_NOTE_STATUS_LABELS } from '@salesnergy/shared';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';

/** Today's date in Pakistan as YYYY-MM-DD. */
const todayInPakistan = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());

export function DeliveryNotesPage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const [rows, setRows] = useState([]);
  const [orders, setOrders] = useState([]);
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [orderDetail, setOrderDetail] = useState(null);
  const [deliveryDate, setDeliveryDate] = useState(todayInPakistan());
  const [driverName, setDriverName] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [lines, setLines] = useState([]);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const [dnRes, soRes] = await Promise.all([
        api.listDeliveryNotes({ status, search: search || undefined }),
        api.listSalesOrders({ pageSize: 100 }),
      ]);
      setRows(dnRes.data);
      setOrders(
        soRes.data.filter((o) =>
          ['confirmed', 'in_fulfilment', 'partially_delivered'].includes(o.status),
        ),
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api, search, status]);

  useEffect(() => {
    load();
  }, [load]);

  async function pickOrder(soId) {
    setSelectedOrderId(soId);
    if (!soId) {
      setOrderDetail(null);
      setLines([]);
      return;
    }
    const { data } = await api.getSalesOrder(soId);
    setOrderDetail(data);
    setLines(
      data.lines.map((l) => ({
        salesOrderLineId: l.id,
        description: l.description,
        quantity: l.quantity,
        serialsText: '',
      })),
    );
  }

  async function handleCreate(e) {
    e.preventDefault();
    setError('');
    try {
      const payloadLines = lines
        .filter((l) => Number(l.quantity) > 0)
        .map((l) => ({
          salesOrderLineId: l.salesOrderLineId,
          quantity: l.quantity,
          serialNumbers: l.serialsText
            .split(/[\n,]+/)
            .map((s) => s.trim())
            .filter(Boolean),
        }));
      const { data } = await api.createDeliveryNote({
        salesOrderId: selectedOrderId,
        deliveryDate,
        driverName: driverName || null,
        vehicleNo: vehicleNo || null,
        lines: payloadLines,
      });
      navigate(`/delivery-notes/${data.id}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Delivery notes"
        actions={
          <Button onClick={() => setShowNew((v) => !v)}>
            {showNew ? 'Cancel' : 'New delivery note'}
          </Button>
        }
      />
      {error && <MessageBar tone="error">{error}</MessageBar>}

      {showNew && (
        <form onSubmit={handleCreate} className="space-y-3 border border-line p-4 text-sm">
          <div className="grid gap-3 sm:grid-cols-4">
            <label className="flex flex-col gap-1 sm:col-span-2">
              <span>Sales order</span>
              <select
                className="border border-line bg-page px-2 py-1.5"
                value={selectedOrderId}
                onChange={(e) => pickOrder(e.target.value)}
                required
              >
                <option value="">Select confirmed order…</option>
                {orders.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.number} · {o.customerName}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span>Delivery date</span>
              <input
                type="date"
                className="border border-line bg-page px-2 py-1.5"
                value={deliveryDate}
                max={todayInPakistan()}
                onChange={(e) => setDeliveryDate(e.target.value)}
                required
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Driver / Vehicle</span>
              <div className="flex gap-1">
                <input
                  className="w-1/2 border border-line bg-page px-2 py-1.5"
                  placeholder="Driver"
                  value={driverName}
                  onChange={(e) => setDriverName(e.target.value)}
                />
                <input
                  className="w-1/2 border border-line bg-page px-2 py-1.5"
                  placeholder="Vehicle"
                  value={vehicleNo}
                  onChange={(e) => setVehicleNo(e.target.value)}
                />
              </div>
            </label>
          </div>
          {orderDetail && (
            <div className="space-y-2 border-t border-line pt-2">
              {lines.map((l, i) => (
                <div key={l.salesOrderLineId} className="grid gap-2 sm:grid-cols-3">
                  <div>{l.description}</div>
                  <input
                    className="border border-line bg-page px-2 py-1"
                    value={l.quantity}
                    onChange={(e) => {
                      const next = [...lines];
                      next[i].quantity = e.target.value;
                      setLines(next);
                    }}
                    placeholder="Qty"
                  />
                  <input
                    className="border border-line bg-page px-2 py-1"
                    value={l.serialsText}
                    onChange={(e) => {
                      const next = [...lines];
                      next[i].serialsText = e.target.value;
                      setLines(next);
                    }}
                    placeholder="Serial numbers, one per unit (if the item has them)"
                  />
                </div>
              ))}
              <Button type="submit">Dispatch delivery note</Button>
            </div>
          )}
        </form>
      )}

      <div className="flex flex-wrap gap-2">
        <input
          className="border border-line bg-page px-3 py-1.5 text-sm"
          placeholder="Search DN #, SO #, customer…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="border border-line bg-page px-3 py-1.5 text-sm"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="all">All statuses</option>
          {DELIVERY_NOTE_STATUSES.map((s) => (
            <option key={s} value={s}>
              {DELIVERY_NOTE_STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </div>

      <table className="w-full border-collapse border border-line text-sm">
        <thead>
          <tr className="border-b border-line text-left">
            <th className="p-2">DN #</th>
            <th className="p-2">Sales order</th>
            <th className="p-2">Customer</th>
            <th className="p-2">Date</th>
            <th className="p-2">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((dn) => (
            <tr key={dn.id} className="border-b border-line">
              <td className="p-2">
                <Link to={`/delivery-notes/${dn.id}`} className="underline">
                  {dn.number}
                </Link>
              </td>
              <td className="p-2">{dn.salesOrderNumber}</td>
              <td className="p-2">{dn.customerName}</td>
              <td className="p-2">{dn.deliveryDate}</td>
              <td className="p-2">{DELIVERY_NOTE_STATUS_LABELS[dn.status] ?? dn.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
