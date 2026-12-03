import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';

export function VendorsPage() {
  const { api } = useAuth();
  const [rows, setRows] = useState([]);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('active');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState({
    name: '',
    ntn: '',
    phone: '',
    email: '',
    city: '',
    paymentTermsDays: '0',
  });
  const [dupMatches, setDupMatches] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.listVendors({ search: search || undefined, status });
      setRows(res.data);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [api, search, status]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreate(e, confirmDuplicate = false) {
    e?.preventDefault();
    setError('');
    try {
      await api.createVendor({
        ...form,
        paymentTermsDays: Number(form.paymentTermsDays) || 0,
        confirmDuplicate,
      });
      setForm({ name: '', ntn: '', phone: '', email: '', city: '', paymentTermsDays: '0' });
      setDupMatches(null);
      setShowNew(false);
      await load();
    } catch (err) {
      if (err?.code === 'DUPLICATE_WARNING') {
        setDupMatches(err.details?.matches ?? []);
      } else {
        setError(errorMessage(err));
      }
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Vendors"
        actions={
          <Button onClick={() => setShowNew((v) => !v)}>{showNew ? 'Cancel' : 'New vendor'}</Button>
        }
      />
      {error && <MessageBar tone="error">{error}</MessageBar>}
      {dupMatches && (
        <MessageBar tone="warning">
          Similar vendor(s) exist: {dupMatches.map((m) => m.name).join(', ')}.{' '}
          <Button variant="secondary" onClick={() => handleCreate(null, true)}>
            Save anyway
          </Button>
        </MessageBar>
      )}
      {showNew && (
        <form onSubmit={(e) => handleCreate(e, false)} className="space-y-3 border border-line p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label="Vendor name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
            <TextField
              label="NTN"
              value={form.ntn}
              onChange={(e) => setForm({ ...form, ntn: e.target.value })}
            />
            <TextField
              label="Phone"
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
            />
            <TextField
              label="Email"
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
            <TextField
              label="City"
              value={form.city}
              onChange={(e) => setForm({ ...form, city: e.target.value })}
            />
            <TextField
              label="Payment terms (days)"
              type="number"
              min="0"
              max="365"
              value={form.paymentTermsDays}
              onChange={(e) => setForm({ ...form, paymentTermsDays: e.target.value })}
            />
          </div>
          <Button type="submit">Save vendor</Button>
        </form>
      )}

      <div className="flex flex-wrap gap-2">
        <input
          className="border border-line bg-page px-3 py-1.5 text-sm"
          placeholder="Search name, NTN, phone…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="border border-line bg-page px-3 py-1.5 text-sm"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="active">Active</option>
          <option value="archived">Archived</option>
          <option value="all">All</option>
        </select>
      </div>

      {loading ? (
        <p className="text-ink-secondary">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-ink-secondary">No vendors found.</p>
      ) : (
        <table className="w-full border-collapse border border-line text-sm">
          <thead>
            <tr className="border-b border-line text-left">
              <th className="p-2">Name</th>
              <th className="p-2">NTN</th>
              <th className="p-2">Phone</th>
              <th className="p-2">City</th>
              <th className="p-2">Terms</th>
              <th className="p-2">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.id} className="border-b border-line">
                <td className="p-2">
                  <Link to={`/vendors/${v.id}`} className="underline">
                    {v.name}
                  </Link>
                </td>
                <td className="p-2">{v.ntn ?? '—'}</td>
                <td className="p-2">{v.phone ?? '—'}</td>
                <td className="p-2">{v.city ?? '—'}</td>
                <td className="p-2">{v.paymentTermsDays}d</td>
                <td className="p-2 capitalize">{v.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
