// @ts-check
import { useCallback, useEffect, useState } from 'react';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { usePlatformAuth } from '../auth/PlatformAuthContext.jsx';

/** @param {Record<string, boolean> | string[] | undefined} flags */
export function enabledFeatureText(flags) {
  const enabled = Array.isArray(flags)
    ? flags.filter((flag) => typeof flag === 'string')
    : Object.keys(flags ?? {}).filter((key) => flags?.[key] === true);
  return enabled.join(', ');
}

/** @param {string} text @param {Record<string, boolean> | string[] | undefined} previous */
export function packageFeatureFlags(text, previous) {
  const enabled = new Set(
    text
      .split(',')
      .map((flag) => flag.trim())
      .filter(Boolean),
  );
  const known = Array.isArray(previous)
    ? previous.filter((flag) => typeof flag === 'string')
    : Object.keys(previous ?? {});
  return Object.fromEntries(
    [...new Set([...known, ...enabled])].map((key) => [key, enabled.has(key)]),
  );
}

export function PackagesPage() {
  const { api, user } = usePlatformAuth();
  const canManage = user?.permissions?.includes('platform.package.manage');
  const [packages, setPackages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const [successMsg, setSuccessMsg] = useState(/** @type {string | null} */ (null));

  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingPkg, setEditingPkg] = useState(/** @type {any | null} */ (null));
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [priceMonthly, setPriceMonthly] = useState('');
  const [priceYearly, setPriceYearly] = useState('');
  const [maxUsers, setMaxUsers] = useState('');
  const [maxStorageGb, setMaxStorageGb] = useState('');
  const [features, setFeatures] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState(/** @type {string | null} */ (null));

  const fetchPackages = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.getPackages();
      setPackages(res.packages ?? []);
    } catch (err) {
      setError(err?.message ?? 'Failed to load packages catalog.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    fetchPackages();
  }, [fetchPackages]);

  function openCreateModal() {
    setEditingPkg(null);
    setCode('');
    setName('');
    setDescription('');
    setPriceMonthly('0');
    setPriceYearly('0');
    setMaxUsers('5');
    setMaxStorageGb('2');
    setFeatures('sales');
    setIsActive(true);
    setModalError(null);
    setIsModalOpen(true);
  }

  function openEditModal(pkg) {
    setEditingPkg(pkg);
    setCode(pkg.code);
    setName(pkg.name);
    setDescription(pkg.description ?? '');
    setPriceMonthly(String(pkg.price_monthly_pkr ?? pkg.priceMonthly ?? '0'));
    setPriceYearly(String(pkg.price_yearly_pkr ?? pkg.priceYearly ?? '0'));
    setMaxUsers(String(pkg.max_users ?? pkg.maxUsers ?? '5'));
    setMaxStorageGb(String(pkg.max_storage_gb ?? pkg.maxStorageGb ?? '2'));
    setFeatures(enabledFeatureText(pkg.features));
    setIsActive(pkg.is_active ?? pkg.isActive ?? true);
    setModalError(null);
    setIsModalOpen(true);
  }

  function closeModal() {
    setIsModalOpen(false);
    setEditingPkg(null);
    setModalError(null);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setModalError(null);

    if (!code.trim() || !name.trim()) {
      setModalError('Code and Name are required.');
      return;
    }

    setModalBusy(true);

    const payload = {
      code: code.trim().toLowerCase(),
      name: name.trim(),
      description: description.trim() || null,
      price_monthly_pkr: Number(priceMonthly),
      price_yearly_pkr: Number(priceYearly),
      max_users: parseInt(maxUsers, 10),
      max_storage_gb: parseInt(maxStorageGb, 10),
      features: packageFeatureFlags(features, editingPkg?.features),
      is_active: isActive,
    };

    try {
      if (editingPkg) {
        await api.updatePackage(editingPkg.code, payload);
        setSuccessMsg(`Package ${payload.name} updated successfully.`);
      } else {
        await api.createPackage(payload);
        setSuccessMsg(`Package ${payload.name} created successfully.`);
      }
      closeModal();
      await fetchPackages();
    } catch (err) {
      setModalError(err?.message ?? 'Failed to save package.');
    } finally {
      setModalBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Packages Catalog"
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => fetchPackages()} busy={loading}>
              Refresh
            </Button>
            {canManage && (
              <Button variant="primary" onClick={openCreateModal}>
                Create Package
              </Button>
            )}
          </div>
        }
      />

      {error && <MessageBar kind="error">{error}</MessageBar>}
      {successMsg && <MessageBar kind="success">{successMsg}</MessageBar>}

      <div className="border border-line bg-page">
        {loading ? (
          <div className="p-8 text-center text-ink-secondary" role="status">
            Loading packages…
          </div>
        ) : packages.length === 0 ? (
          <div className="p-8 text-center text-ink-secondary">No packages configured.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-separator bg-table-header">
                  <th className="p-3 font-bold">Code</th>
                  <th className="p-3 font-bold">Name</th>
                  <th className="p-3 font-bold">Monthly (PKR)</th>
                  <th className="p-3 font-bold">Yearly (PKR)</th>
                  <th className="p-3 font-bold">Max Users</th>
                  <th className="p-3 font-bold">Storage (GB)</th>
                  <th className="p-3 font-bold">Status</th>
                  {canManage && <th className="p-3 font-bold text-right">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {packages.map((pkg) => {
                  const active = pkg.is_active ?? pkg.isActive ?? true;

                  return (
                    <tr
                      key={pkg.code}
                      className="border-b border-separator hover:bg-table-header/50"
                    >
                      <td className="p-3 font-mono font-bold">{pkg.code}</td>
                      <td className="p-3 font-bold">{pkg.name}</td>
                      <td className="p-3 font-mono">
                        ₨ {Number(pkg.price_monthly_pkr ?? pkg.priceMonthly ?? 0).toLocaleString()}
                      </td>
                      <td className="p-3 font-mono">
                        ₨ {Number(pkg.price_yearly_pkr ?? pkg.priceYearly ?? 0).toLocaleString()}
                      </td>
                      <td className="p-3 font-mono">{pkg.max_users ?? pkg.maxUsers ?? '—'}</td>
                      <td className="p-3 font-mono">
                        {pkg.max_storage_gb ?? pkg.maxStorageGb ?? '—'} GB
                      </td>
                      <td className="p-3">
                        <span
                          className={`inline-block border px-2 py-0.5 text-xs font-bold ${
                            active
                              ? 'border-success text-success'
                              : 'border-line text-ink-secondary'
                          }`}
                        >
                          {active ? 'ACTIVE' : 'ARCHIVED'}
                        </span>
                      </td>
                      {canManage && (
                        <td className="p-3 text-right">
                          <Button
                            variant="secondary"
                            className="min-h-[32px] px-2.5 py-1 text-xs"
                            onClick={() => openEditModal(pkg)}
                          >
                            Edit
                          </Button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      {canManage && isModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-lg border-2 border-line bg-page p-6 text-ink shadow-lg">
            <h2 className="text-xl font-bold mb-4">
              {editingPkg ? `Edit Package: ${editingPkg.name}` : 'Create New Package'}
            </h2>

            {modalError && (
              <MessageBar kind="error" className="mb-4">
                {modalError}
              </MessageBar>
            )}

            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-3">
                <TextField
                  label="Package Code"
                  required
                  disabled={Boolean(editingPkg)}
                  placeholder="e.g. starter"
                  helper="Lowercase slug (e.g. starter, growth)"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <TextField
                  label="Display Name"
                  required
                  placeholder="e.g. Starter Plan"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <TextField
                  label="Price Monthly (PKR)"
                  type="number"
                  required
                  placeholder="0"
                  value={priceMonthly}
                  onChange={(e) => setPriceMonthly(e.target.value)}
                />
                <TextField
                  label="Price Yearly (PKR)"
                  type="number"
                  required
                  placeholder="0"
                  value={priceYearly}
                  onChange={(e) => setPriceYearly(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <TextField
                  label="Max Users"
                  type="number"
                  required
                  placeholder="5"
                  value={maxUsers}
                  onChange={(e) => setMaxUsers(e.target.value)}
                />
                <TextField
                  label="Max Storage (GB)"
                  type="number"
                  required
                  placeholder="2"
                  value={maxStorageGb}
                  onChange={(e) => setMaxStorageGb(e.target.value)}
                />
              </div>

              <TextField
                label="Included Features"
                placeholder="sales, deskTasks, deskCalendar"
                helper="Comma-separated feature flags included in this package."
                value={features}
                onChange={(e) => setFeatures(e.target.value)}
              />

              <label className="flex items-center gap-2 text-sm font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="h-4 w-4"
                />
                Package is active and available for customer subscription
              </label>

              <div className="flex justify-end gap-2 mt-4">
                <Button type="button" variant="secondary" disabled={modalBusy} onClick={closeModal}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" busy={modalBusy} busyText="Saving Package…">
                  {editingPkg ? 'Update Package' : 'Create Package'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
