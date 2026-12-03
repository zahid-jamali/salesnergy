import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { PO_STATUSES, PO_STATUS_LABELS } from '@salesnergy/shared';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { useCrmAccess } from '../customers/common.jsx';
import { errorMessage } from '../lib/forms.js';

/**
 * Company-wide PO approval limit (company base currency). Above it only the owner or someone with
 * company-wide access may approve. Shown to people who can change company settings.
 */
function ApprovalLimitPanel() {
  const { api } = useAuth();
  const [settings, setSettings] = useState(/** @type {any} */ (null));
  const [limit, setLimit] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const { data } = await api.getPurchaseSettings();
      setSettings(data);
      setLimit(data.approvalLimit ?? '');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api]);

  useEffect(() => {
    load();
  }, [load]);

  async function save(e) {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const { data } = await api.updatePurchaseSettings({
        version: settings.version,
        approvalLimit: limit.trim() === '' ? null : limit.trim(),
      });
      setSettings(data);
      setLimit(data.approvalLimit ?? '');
      setNotice('Approval limit saved.');
    } catch (err) {
      setError(errorMessage(err));
      await load();
    }
  }

  if (!settings) return error ? <MessageBar tone="error">{error}</MessageBar> : null;
  return (
    <form onSubmit={save} className="flex flex-wrap items-end gap-2 border border-line p-3 text-sm">
      <label className="flex flex-col gap-1">
        <span>Approval limit (base currency)</span>
        <input
          className="border border-line bg-page px-2 py-1"
          value={limit}
          onChange={(e) => setLimit(e.target.value)}
          placeholder="No limit"
          inputMode="decimal"
        />
      </label>
      <Button type="submit">Save limit</Button>
      <p className="w-full text-ink-secondary">
        Purchase orders above this amount can only be approved by the owner or a company manager.
        Leave empty for no limit.
      </p>
      {error && <MessageBar tone="error">{error}</MessageBar>}
      {notice && <MessageBar tone="success">{notice}</MessageBar>}
    </form>
  );
}

export function PurchaseOrdersPage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [rows, setRows] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [products, setProducts] = useState([]);
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [showNew, setShowNew] = useState(Boolean(params.get('salesOrderId')));
  const [vendorId, setVendorId] = useState('');
  const [currency, setCurrency] = useState('PKR');
  const [expectedDate, setExpectedDate] = useState('');
  const [lines, setLines] = useState([
    { productId: '', description: '', quantity: '1', unit: 'pcs', unitCost: '0.00', taxRate: '0' },
  ]);
  const [error, setError] = useState('');
  const canSetLimit = useCrmAccess().can('company.settings.update');

  const load = useCallback(async () => {
    setError('');
    try {
      const [poRes, vRes, pRes] = await Promise.all([
        api.listPurchaseOrders({ status, search: search || undefined }),
        api.listVendors({ status: 'active', pageSize: 100 }),
        api.listProducts({ activeOnly: 'true', pageSize: 100 }),
      ]);
      setRows(poRes.data);
      setVendors(vRes.data);
      setProducts(pRes.data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api, search, status]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreate(e) {
    e.preventDefault();
    setError('');
    try {
      const { data } = await api.createPurchaseOrder({
        vendorId,
        salesOrderId: params.get('salesOrderId') || null,
        currency,
        expectedDate: expectedDate || null,
        lines: lines.map((l) => ({ ...l, productId: l.productId || null })),
      });
      navigate(`/purchase-orders/${data.id}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Purchase orders"
        actions={
          <Button onClick={() => setShowNew((v) => !v)}>{showNew ? 'Cancel' : 'New PO'}</Button>
        }
      />
      {error && <MessageBar tone="error">{error}</MessageBar>}
      {canSetLimit && <ApprovalLimitPanel />}

      {showNew && (
        <form onSubmit={handleCreate} className="space-y-3 border border-line p-4 text-sm">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1">
              <span>Vendor</span>
              <select
                className="border border-line bg-page px-2 py-1.5"
                value={vendorId}
                onChange={(e) => setVendorId(e.target.value)}
                required
              >
                <option value="">Select vendor…</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span>Currency</span>
              <input
                className="border border-line bg-page px-2 py-1.5"
                value={currency}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                maxLength={3}
                required
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Expected date</span>
              <input
                type="date"
                className="border border-line bg-page px-2 py-1.5"
                value={expectedDate}
                onChange={(e) => setExpectedDate(e.target.value)}
              />
            </label>
          </div>
          <div className="space-y-2">
            {lines.map((line, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-6">
                <select
                  className="border border-line bg-page px-2 py-1"
                  value={line.productId}
                  onChange={(e) => {
                    const p = products.find((x) => x.id === e.target.value);
                    const next = [...lines];
                    next[i] = {
                      ...line,
                      productId: e.target.value,
                      description: p ? p.name : line.description,
                      unit: p ? p.unit : line.unit,
                      unitCost: p?.costPrice ?? line.unitCost,
                    };
                    setLines(next);
                  }}
                >
                  <option value="">Custom item</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <input
                  className="border border-line bg-page px-2 py-1 sm:col-span-2"
                  placeholder="Description"
                  value={line.description}
                  onChange={(e) => {
                    const next = [...lines];
                    next[i].description = e.target.value;
                    setLines(next);
                  }}
                  required
                />
                <input
                  className="border border-line bg-page px-2 py-1"
                  placeholder="Qty"
                  value={line.quantity}
                  onChange={(e) => {
                    const next = [...lines];
                    next[i].quantity = e.target.value;
                    setLines(next);
                  }}
                  required
                />
                <input
                  className="border border-line bg-page px-2 py-1"
                  placeholder="Unit cost"
                  value={line.unitCost}
                  onChange={(e) => {
                    const next = [...lines];
                    next[i].unitCost = e.target.value;
                    setLines(next);
                  }}
                  required
                />
                <input
                  className="border border-line bg-page px-2 py-1"
                  placeholder="Tax %"
                  value={line.taxRate}
                  onChange={(e) => {
                    const next = [...lines];
                    next[i].taxRate = e.target.value;
                    setLines(next);
                  }}
                />
              </div>
            ))}
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                setLines([
                  ...lines,
                  {
                    productId: '',
                    description: '',
                    quantity: '1',
                    unit: 'pcs',
                    unitCost: '0.00',
                    taxRate: '0',
                  },
                ])
              }
            >
              Add line
            </Button>
          </div>
          <Button type="submit">Create purchase order</Button>
        </form>
      )}

      <div className="flex flex-wrap gap-2">
        <input
          className="border border-line bg-page px-3 py-1.5 text-sm"
          placeholder="Search PO # or vendor…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="border border-line bg-page px-3 py-1.5 text-sm"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="all">All statuses</option>
          {PO_STATUSES.map((s) => (
            <option key={s} value={s}>
              {PO_STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </div>

      <table className="w-full border-collapse border border-line text-sm">
        <thead>
          <tr className="border-b border-line text-left">
            <th className="p-2">PO #</th>
            <th className="p-2">Vendor</th>
            <th className="p-2">Sales order</th>
            <th className="p-2">Status</th>
            <th className="p-2 text-right">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((po) => (
            <tr key={po.id} className="border-b border-line">
              <td className="p-2">
                <Link to={`/purchase-orders/${po.id}`} className="underline">
                  {po.number}
                </Link>
              </td>
              <td className="p-2">{po.vendorName}</td>
              <td className="p-2">{po.salesOrderNumber ?? '—'}</td>
              <td className="p-2">{PO_STATUS_LABELS[po.status] ?? po.status}</td>
              <td className="p-2 text-right">
                {po.currency} {po.totals.grandTotal}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
