import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';

export function VendorDetailPage() {
  const { id } = useParams();
  const { api } = useAuth();
  const [vendor, setVendor] = useState(null);
  const [form, setForm] = useState(null);
  const [contact, setContact] = useState({
    fullName: '',
    designation: '',
    phone: '',
    email: '',
    isPrimary: false,
  });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const { data } = await api.getVendor(id);
      setVendor(data);
      setForm({
        name: data.name,
        ntn: data.ntn ?? '',
        strn: data.strn ?? '',
        phone: data.phone ?? '',
        email: data.email ?? '',
        city: data.city ?? '',
        address: data.address ?? '',
        paymentTermsDays: String(data.paymentTermsDays ?? 0),
        notes: data.notes ?? '',
      });
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [api, id]);

  useEffect(() => {
    load();
  }, [load]);

  async function saveVendor(e) {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      await api.updateVendor(id, {
        version: vendor.version,
        ...form,
        paymentTermsDays: Number(form.paymentTermsDays) || 0,
      });
      setNotice('Vendor saved.');
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function toggleArchive() {
    setError('');
    try {
      if (vendor.status === 'active') await api.archiveVendor(id, vendor.version);
      else await api.restoreVendor(id, vendor.version);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function addContact(e) {
    e.preventDefault();
    setError('');
    try {
      await api.addVendorContact(id, contact);
      setContact({ fullName: '', designation: '', phone: '', email: '', isPrimary: false });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (!vendor || !form) return <p className="text-ink-secondary">{error || 'Loading…'}</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title={vendor.name}
        actions={
          <div className="flex gap-2">
            <Link to="/vendors" className="border border-line px-3 py-1.5 text-sm no-underline">
              Back
            </Link>
            <Button variant="secondary" onClick={toggleArchive}>
              {vendor.status === 'active' ? 'Archive' : 'Restore'}
            </Button>
          </div>
        }
      />
      {error && <MessageBar tone="error">{error}</MessageBar>}
      {notice && <MessageBar tone="success">{notice}</MessageBar>}

      <form onSubmit={saveVendor} className="space-y-3 border border-line p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label="Name"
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
            label="STRN"
            value={form.strn}
            onChange={(e) => setForm({ ...form, strn: e.target.value })}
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
            value={form.paymentTermsDays}
            onChange={(e) => setForm({ ...form, paymentTermsDays: e.target.value })}
          />
          <TextField
            label="Address"
            value={form.address}
            onChange={(e) => setForm({ ...form, address: e.target.value })}
          />
        </div>
        <TextField
          label="Notes"
          value={form.notes}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
        />
        {vendor.status === 'active' && <Button type="submit">Save changes</Button>}
      </form>

      <section className="space-y-3">
        <h2 className="text-lg font-bold">Contact people</h2>
        {vendor.contacts.length === 0 ? (
          <p className="text-sm text-ink-secondary">No contacts added yet.</p>
        ) : (
          <ul className="divide-y divide-line border border-line">
            {vendor.contacts.map((c) => (
              <li key={c.id} className="flex items-center justify-between p-3 text-sm">
                <div>
                  <strong>{c.fullName}</strong>{' '}
                  {c.isPrimary && <span className="border border-line px-1 text-xs">Primary</span>}
                  <div className="text-ink-secondary">
                    {[c.designation, c.phone, c.email].filter(Boolean).join(' · ') || 'No details'}
                  </div>
                </div>
                <Button
                  variant="secondary"
                  onClick={() => api.deleteVendorContact(id, c.id).then(load)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        {vendor.status === 'active' && (
          <form onSubmit={addContact} className="grid gap-2 border border-line p-3 sm:grid-cols-5">
            <input
              className="border border-line bg-page px-2 py-1 text-sm"
              placeholder="Full name"
              value={contact.fullName}
              onChange={(e) => setContact({ ...contact, fullName: e.target.value })}
              required
            />
            <input
              className="border border-line bg-page px-2 py-1 text-sm"
              placeholder="Designation"
              value={contact.designation}
              onChange={(e) => setContact({ ...contact, designation: e.target.value })}
            />
            <input
              className="border border-line bg-page px-2 py-1 text-sm"
              placeholder="Phone"
              value={contact.phone}
              onChange={(e) => setContact({ ...contact, phone: e.target.value })}
            />
            <input
              className="border border-line bg-page px-2 py-1 text-sm"
              placeholder="Email"
              value={contact.email}
              onChange={(e) => setContact({ ...contact, email: e.target.value })}
            />
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={contact.isPrimary}
                  onChange={(e) => setContact({ ...contact, isPrimary: e.target.checked })}
                />
                Primary
              </label>
              <Button type="submit">Add</Button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
