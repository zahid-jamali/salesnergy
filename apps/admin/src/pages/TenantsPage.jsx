// @ts-check
import { useCallback, useEffect, useState } from 'react';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { usePlatformAuth } from '../auth/PlatformAuthContext.jsx';

export function TenantsPage() {
  const { api } = usePlatformAuth();
  const [tenants, setTenants] = useState([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const [successMsg, setSuccessMsg] = useState(/** @type {string | null} */ (null));

  // Modals state
  const [statusModalTenant, setStatusModalTenant] = useState(/** @type {any | null} */ (null));
  const [statusReason, setStatusReason] = useState('');
  const [statusBusy, setStatusBusy] = useState(false);

  const [overrideModalTenant, setOverrideModalTenant] = useState(/** @type {any | null} */ (null));
  const [overrideMaxUsers, setOverrideMaxUsers] = useState('');
  const [overrideMaxStorage, setOverrideMaxStorage] = useState('');
  const [overrideFeatures, setOverrideFeatures] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideBusy, setOverrideBusy] = useState(false);
  const [modalError, setModalError] = useState(/** @type {string | null} */ (null));

  const fetchTenants = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.getTenants({
        search: search.trim() || undefined,
        status: statusFilter,
      });
      setTenants(res.tenants ?? []);
    } catch (err) {
      setError(err?.message ?? 'Failed to load companies.');
    } finally {
      setLoading(false);
    }
  }, [api, search, statusFilter]);

  useEffect(() => {
    fetchTenants();
  }, [fetchTenants]);

  function handleSearchSubmit(e) {
    e.preventDefault();
    fetchTenants();
  }

  function openStatusModal(tenant) {
    setStatusModalTenant(tenant);
    setStatusReason('');
    setModalError(null);
  }

  function closeStatusModal() {
    setStatusModalTenant(null);
    setStatusReason('');
    setModalError(null);
  }

  async function handleStatusSubmit(e) {
    e.preventDefault();
    if (!statusModalTenant) return;
    if (statusReason.trim().length < 5) {
      setModalError('Please enter a reason of at least 5 characters for auditing.');
      return;
    }

    const nextStatus = statusModalTenant.status === 'suspended' ? 'active' : 'suspended';
    setStatusBusy(true);
    setModalError(null);

    try {
      await api.updateTenantStatus(statusModalTenant.id, {
        status: nextStatus,
        reason: statusReason.trim(),
      });
      setSuccessMsg(
        `Company ${statusModalTenant.name} has been ${
          nextStatus === 'active' ? 'reactivated' : 'suspended'
        }.`,
      );
      closeStatusModal();
      await fetchTenants();
    } catch (err) {
      setModalError(err?.message ?? 'Failed to update company status.');
    } finally {
      setStatusBusy(false);
    }
  }

  function openOverrideModal(tenant) {
    setOverrideModalTenant(tenant);
    setOverrideMaxUsers(
      tenant.subscription?.custom_limits?.maxUsers ?? tenant.subscription?.max_users ?? '',
    );
    setOverrideMaxStorage(
      tenant.subscription?.custom_limits?.maxStorageGb ?? tenant.subscription?.max_storage_gb ?? '',
    );
    setOverrideFeatures((tenant.subscription?.custom_features ?? []).join(', '));
    setOverrideReason('');
    setModalError(null);
  }

  function closeOverrideModal() {
    setOverrideModalTenant(null);
    setModalError(null);
  }

  async function handleOverrideSubmit(e) {
    e.preventDefault();
    if (!overrideModalTenant) return;
    if (overrideReason.trim().length < 5) {
      setModalError('Please state an audited business reason for these overrides.');
      return;
    }

    setOverrideBusy(true);
    setModalError(null);

    try {
      const customLimits = {};
      if (overrideMaxUsers) customLimits.maxUsers = parseInt(overrideMaxUsers, 10);
      if (overrideMaxStorage) customLimits.maxStorageGb = parseInt(overrideMaxStorage, 10);

      const customFeatures = overrideFeatures
        .split(',')
        .map((f) => f.trim())
        .filter(Boolean);

      await api.updateTenantSubscription(overrideModalTenant.id, {
        customLimits,
        customFeatures,
        reason: overrideReason.trim(),
      });

      setSuccessMsg(
        `Subscription overrides for ${overrideModalTenant.name} were successfully applied.`,
      );
      closeOverrideModal();
      await fetchTenants();
    } catch (err) {
      setModalError(err?.message ?? 'Failed to update subscription overrides.');
    } finally {
      setOverrideBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Companies (Tenants)"
        actions={
          <Button variant="secondary" onClick={() => fetchTenants()} busy={loading}>
            Refresh
          </Button>
        }
      />

      {error && <MessageBar kind="error">{error}</MessageBar>}
      {successMsg && <MessageBar kind="success">{successMsg}</MessageBar>}

      {/* Filter and Search Bar */}
      <div className="border border-line bg-page p-4">
        <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[240px]">
            <TextField
              label="Search Company"
              placeholder="Search by company name, code or email…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1 min-w-[160px]">
            <label htmlFor="status-filter" className="font-bold text-sm">
              Status Filter
            </label>
            <select
              id="status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="min-h-[44px] border border-line bg-page px-2 text-sm text-ink"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="draft">Draft / Onboarding</option>
            </select>
          </div>
          <Button type="submit" variant="primary">
            Filter
          </Button>
        </form>
      </div>

      {/* Table */}
      <div className="border border-line bg-page">
        {loading ? (
          <div className="p-8 text-center text-ink-secondary" role="status">
            Loading companies…
          </div>
        ) : tenants.length === 0 ? (
          <div className="p-8 text-center text-ink-secondary">
            No companies found matching the filter criteria.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-separator bg-table-header">
                  <th className="p-3 font-bold">Code</th>
                  <th className="p-3 font-bold">Company Name</th>
                  <th className="p-3 font-bold">Status</th>
                  <th className="p-3 font-bold">Package / Plan</th>
                  <th className="p-3 font-bold">Joined</th>
                  <th className="p-3 font-bold text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {tenants.map((t) => {
                  const isSuspended = t.status === 'suspended';
                  const isActive = t.status === 'active';

                  return (
                    <tr key={t.id} className="border-b border-separator hover:bg-table-header/50">
                      <td className="p-3 font-mono font-bold">{t.code}</td>
                      <td className="p-3">
                        <div className="font-bold">{t.name}</div>
                        <div className="text-xs text-ink-secondary">
                          {t.owner_email ?? t.ownerEmail}
                        </div>
                      </td>
                      <td className="p-3">
                        <span
                          className={`inline-block border px-2 py-0.5 text-xs font-bold ${
                            isActive
                              ? 'border-success text-success'
                              : isSuspended
                                ? 'border-error text-error'
                                : 'border-line text-ink'
                          }`}
                        >
                          {t.status?.toUpperCase() ?? 'ACTIVE'}
                        </span>
                      </td>
                      <td className="p-3">
                        <span className="font-bold uppercase text-xs">
                          {t.subscription?.package_code ?? t.packageCode ?? 'Starter'}
                        </span>
                        {t.subscription?.custom_limits && (
                          <span
                            className="ms-1 text-xs text-ink-secondary"
                            title="Custom overrides active"
                          >
                            (customized)
                          </span>
                        )}
                      </td>
                      <td className="p-3 whitespace-nowrap text-xs">
                        {t.created_at ? new Date(t.created_at).toLocaleDateString() : '—'}
                      </td>
                      <td className="p-3 text-right whitespace-nowrap">
                        <div className="inline-flex gap-2 justify-end">
                          <Button
                            variant="secondary"
                            className="min-h-[32px] px-2.5 py-1 text-xs"
                            onClick={() => openOverrideModal(t)}
                          >
                            Overrides
                          </Button>
                          <Button
                            variant={isSuspended ? 'primary' : 'danger'}
                            className="min-h-[32px] px-2.5 py-1 text-xs"
                            onClick={() => openStatusModal(t)}
                          >
                            {isSuspended ? 'Reactivate' : 'Suspend'}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Suspend / Reactivate Modal */}
      {statusModalTenant && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-md border-2 border-line bg-page p-6 text-ink shadow-lg">
            <h2 className="text-xl font-bold mb-2">
              {statusModalTenant.status === 'suspended' ? 'Reactivate Company' : 'Suspend Company'}
            </h2>
            <p className="text-sm text-ink-secondary mb-4">
              {statusModalTenant.status === 'suspended'
                ? `Reactivating ${statusModalTenant.name} will restore access for their employees immediately.`
                : `Suspending ${statusModalTenant.name} sets read-only access. Their data remains intact.`}
            </p>

            {modalError && (
              <MessageBar kind="error" className="mb-4">
                {modalError}
              </MessageBar>
            )}

            <form onSubmit={handleStatusSubmit} className="flex flex-col gap-4">
              <TextField
                label="Audited Reason"
                required
                placeholder="e.g. Non-payment of invoice or requested by owner."
                helper="This reason is logged in platform_audit_log."
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
              />

              <div className="flex justify-end gap-2 mt-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={statusBusy}
                  onClick={closeStatusModal}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant={statusModalTenant.status === 'suspended' ? 'primary' : 'danger'}
                  busy={statusBusy}
                  busyText="Processing…"
                >
                  Confirm {statusModalTenant.status === 'suspended' ? 'Reactivation' : 'Suspension'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Subscription Overrides Modal */}
      {overrideModalTenant && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-lg border-2 border-line bg-page p-6 text-ink shadow-lg">
            <h2 className="text-xl font-bold mb-2">Manage Subscription Overrides</h2>
            <p className="text-sm text-ink-secondary mb-4">
              Customize user limits, storage capacity, and feature entitlements for{' '}
              <strong>{overrideModalTenant.name}</strong>.
            </p>

            {modalError && (
              <MessageBar kind="error" className="mb-4">
                {modalError}
              </MessageBar>
            )}

            <form onSubmit={handleOverrideSubmit} className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-3">
                <TextField
                  label="Max Users Limit"
                  type="number"
                  placeholder="e.g. 50"
                  value={overrideMaxUsers}
                  onChange={(e) => setOverrideMaxUsers(e.target.value)}
                />
                <TextField
                  label="Max Storage (GB)"
                  type="number"
                  placeholder="e.g. 100"
                  value={overrideMaxStorage}
                  onChange={(e) => setOverrideMaxStorage(e.target.value)}
                />
              </div>

              <TextField
                label="Custom Features"
                placeholder="e.g. feature_export, priority_support"
                helper="Comma-separated feature keys to grant this company."
                value={overrideFeatures}
                onChange={(e) => setOverrideFeatures(e.target.value)}
              />

              <TextField
                label="Audited Business Reason"
                required
                placeholder="e.g. Signed enterprise agreement contract #491."
                helper="Mandatory for audit trail in platform_audit_log."
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
              />

              <div className="flex justify-end gap-2 mt-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={overrideBusy}
                  onClick={closeOverrideModal}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  busy={overrideBusy}
                  busyText="Saving Overrides…"
                >
                  Save Overrides
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
