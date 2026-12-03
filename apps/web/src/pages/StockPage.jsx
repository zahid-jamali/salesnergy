import { useCallback, useEffect, useState } from 'react';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { useCrmAccess } from '../customers/common.jsx';
import { errorMessage } from '../lib/forms.js';

const EMPTY_ADJ = {
  productId: '',
  quantityDelta: '',
  notes: '',
  serialsText: '',
  serialTracked: false,
};

export function StockPage() {
  const { api } = useAuth();
  const [tab, setTab] = useState('onhand');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [adj, setAdj] = useState(EMPTY_ADJ);
  const canAdjust = useCrmAccess().can('ops.stock.adjust');

  const load = useCallback(async () => {
    setError('');
    try {
      const q = { search: search || undefined };
      const res =
        tab === 'onhand'
          ? await api.listStock(q)
          : tab === 'serials'
            ? await api.listStockSerials(q)
            : await api.listStockMovements(q);
      setRows(res.data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api, search, tab]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleAdjust(e) {
    e.preventDefault();
    setError('');
    try {
      await api.adjustStock({
        productId: adj.productId,
        quantityDelta: adj.quantityDelta.trim(),
        notes: adj.notes,
        serialNumbers: adj.serialsText
          .split(/[\n,]+/)
          .map((v) => v.trim())
          .filter(Boolean),
      });
      setAdj(EMPTY_ADJ);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Stock & serials" />
      {error && <MessageBar tone="error">{error}</MessageBar>}
      <div className="flex flex-wrap items-center gap-2">
        {['onhand', 'serials', 'movements'].map((t) => (
          <Button key={t} variant={tab === t ? 'primary' : 'secondary'} onClick={() => setTab(t)}>
            {t === 'onhand' ? 'On hand' : t === 'serials' ? 'Serial numbers' : 'Movements'}
          </Button>
        ))}
        <input
          className="ms-auto border border-line bg-page px-3 py-1.5 text-sm"
          placeholder="Search…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {tab === 'onhand' && (
        <>
          <table className="w-full border-collapse border border-line text-sm">
            <thead>
              <tr className="border-b border-line text-left">
                <th className="p-2">Product</th>
                <th className="p-2">SKU</th>
                <th className="p-2">Brand</th>
                <th className="p-2 text-right">On hand</th>
                {canAdjust && <th className="p-2">Action</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.productId} className="border-b border-line">
                  <td className="p-2">{r.productName}</td>
                  <td className="p-2">{r.sku ?? '—'}</td>
                  <td className="p-2">{r.brandName ?? '—'}</td>
                  <td className="p-2 text-right">
                    {r.onHand} {r.unit}
                  </td>
                  {canAdjust && (
                    <td className="p-2">
                      <Button
                        variant="secondary"
                        onClick={() =>
                          setAdj({
                            ...EMPTY_ADJ,
                            productId: r.productId,
                            serialTracked: r.serialTracked,
                          })
                        }
                      >
                        Adjust
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>

          {canAdjust && adj.productId && (
            <form
              onSubmit={handleAdjust}
              className="flex flex-wrap items-end gap-2 border border-line p-3 text-sm"
            >
              <label className="flex flex-col gap-1">
                <span>Quantity delta (+ or -)</span>
                <input
                  className="border border-line bg-page px-2 py-1"
                  value={adj.quantityDelta}
                  onChange={(e) => setAdj({ ...adj, quantityDelta: e.target.value })}
                  placeholder="-1 or 5"
                  required
                />
              </label>
              <label className="flex flex-1 flex-col gap-1">
                <span>Reason</span>
                <input
                  className="border border-line bg-page px-2 py-1"
                  value={adj.notes}
                  onChange={(e) => setAdj({ ...adj, notes: e.target.value })}
                  placeholder="Stock count / damaged"
                  required
                />
              </label>
              {adj.serialTracked && (
                <label className="flex flex-1 flex-col gap-1">
                  <span>Serial numbers (one per unit, comma separated)</span>
                  <input
                    className="border border-line bg-page px-2 py-1"
                    value={adj.serialsText}
                    onChange={(e) => setAdj({ ...adj, serialsText: e.target.value })}
                    required
                  />
                </label>
              )}
              <Button type="submit">Save adjustment</Button>
              <Button variant="secondary" onClick={() => setAdj(EMPTY_ADJ)}>
                Cancel
              </Button>
            </form>
          )}
        </>
      )}

      {tab === 'serials' && (
        <table className="w-full border-collapse border border-line text-sm">
          <thead>
            <tr className="border-b border-line text-left">
              <th className="p-2">Serial number</th>
              <th className="p-2">Product</th>
              <th className="p-2">PO</th>
              <th className="p-2">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} className="border-b border-line">
                <td className="p-2 font-mono">{s.serialNumber}</td>
                <td className="p-2">{s.productName}</td>
                <td className="p-2">{s.purchaseOrderNumber ?? '—'}</td>
                <td className="p-2">{s.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {tab === 'movements' && (
        <table className="w-full border-collapse border border-line text-sm">
          <thead>
            <tr className="border-b border-line text-left">
              <th className="p-2">Product</th>
              <th className="p-2">Type</th>
              <th className="p-2 text-right">Delta</th>
              <th className="p-2">Notes</th>
              <th className="p-2">By</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id} className="border-b border-line">
                <td className="p-2">{m.productName}</td>
                <td className="p-2">{m.movementType}</td>
                <td className="p-2 text-right">{m.quantityDelta}</td>
                <td className="p-2">{m.notes ?? '—'}</td>
                <td className="p-2">{m.createdByName ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
