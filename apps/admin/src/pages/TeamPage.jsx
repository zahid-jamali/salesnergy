// @ts-check
import { useCallback, useEffect, useState } from 'react';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { usePlatformAuth } from '../auth/PlatformAuthContext.jsx';

export function TeamPage() {
  const { user: currentPlatformUser, api } = usePlatformAuth();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const [successMsg, setSuccessMsg] = useState(/** @type {string | null} */ (null));

  // Add Manager Modal state
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [presetSupport, setPresetSupport] = useState(false);
  const [presetBilling, setPresetBilling] = useState(false);
  const [presetProduct, setPresetProduct] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [addModalError, setAddModalError] = useState(/** @type {string | null} */ (null));
  const [createdResult, setCreatedResult] = useState(/** @type {any | null} */ (null));

  // Reset 2FA Modal state
  const [resetModalUser, setResetModalUser] = useState(/** @type {any | null} */ (null));
  const [resetBusy, setResetBusy] = useState(false);
  const [resetModalError, setResetModalError] = useState(/** @type {string | null} */ (null));

  const fetchUsers = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.getPlatformUsers();
      setUsers(res.users ?? []);
    } catch (err) {
      setError(err?.message ?? 'Failed to load platform team.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    fetchUsers();
  }, [fetchUsers]);

  function openAddModal() {
    setFullName('');
    setEmail('');
    setPassword('');
    setPresetSupport(false);
    setPresetBilling(false);
    setPresetProduct(false);
    setAddModalError(null);
    setCreatedResult(null);
    setIsAddModalOpen(true);
  }

  function closeAddModal() {
    setIsAddModalOpen(false);
    setCreatedResult(null);
  }

  async function handleAddSubmit(e) {
    e.preventDefault();
    setAddModalError(null);

    const presets = [];
    if (presetSupport) presets.push('support');
    if (presetBilling) presets.push('billing');
    if (presetProduct) presets.push('product');

    if (presets.length === 0) {
      setAddModalError('Select at least one preset for the platform manager.');
      return;
    }

    setAddBusy(true);

    try {
      const res = await api.createPlatformUser({
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        password: password.trim() || undefined,
        presets,
      });

      setSuccessMsg(`Platform manager ${res.user?.fullName ?? fullName} created.`);
      if (res.totpSecret) {
        setCreatedResult(res);
      } else {
        closeAddModal();
      }
      await fetchUsers();
    } catch (err) {
      setAddModalError(err?.message ?? 'Failed to create platform manager.');
    } finally {
      setAddBusy(false);
    }
  }

  async function handleToggleStatus(targetUser) {
    const nextStatus = targetUser.status === 'active' ? 'disabled' : 'active';
    try {
      await api.updatePlatformUser(targetUser.id, { status: nextStatus });
      setSuccessMsg(
        `Platform user ${targetUser.fullName ?? targetUser.email} is now ${nextStatus}.`,
      );
      await fetchUsers();
    } catch (err) {
      setError(err?.message ?? 'Failed to update user status.');
    }
  }

  function openResetModal(targetUser) {
    setResetModalUser(targetUser);
    setResetModalError(null);
  }

  function closeResetModal() {
    setResetModalUser(null);
    setResetModalError(null);
  }

  async function handleReset2faSubmit(e) {
    e.preventDefault();
    if (!resetModalUser) return;

    setResetBusy(true);
    setResetModalError(null);

    try {
      await api.resetPlatformUser2fa(resetModalUser.id);
      setSuccessMsg(
        `Two-factor authentication for ${resetModalUser.fullName ?? resetModalUser.email} was reset.`,
      );
      closeResetModal();
      await fetchUsers();
    } catch (err) {
      setResetModalError(err?.message ?? 'Failed to reset 2FA.');
    } finally {
      setResetBusy(false);
    }
  }

  const isSuperUser = currentPlatformUser?.role === 'super_user';

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Platform Team & Access"
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => fetchUsers()} busy={loading}>
              Refresh
            </Button>
            {isSuperUser && (
              <Button variant="primary" onClick={openAddModal}>
                Add Platform Manager
              </Button>
            )}
          </div>
        }
      />

      {error && <MessageBar kind="error">{error}</MessageBar>}
      {successMsg && <MessageBar kind="success">{successMsg}</MessageBar>}

      <div className="border border-line bg-page">
        <div className="border-b border-separator p-4 bg-table-header">
          <p className="text-sm font-bold">Salesnergy Platform Staff ({users.length})</p>
          <p className="text-xs text-ink-secondary">
            Platform accounts require mandatory 2FA. Super users have complete platform access;
            platform managers hold scoped presets (Support, Billing, Product).
          </p>
        </div>

        {loading ? (
          <div className="p-8 text-center text-ink-secondary" role="status">
            Loading platform users…
          </div>
        ) : users.length === 0 ? (
          <div className="p-8 text-center text-ink-secondary">No platform team members found.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-separator bg-table-header">
                  <th className="p-3 font-bold">Name</th>
                  <th className="p-3 font-bold">Email</th>
                  <th className="p-3 font-bold">Role</th>
                  <th className="p-3 font-bold">Presets</th>
                  <th className="p-3 font-bold">Status</th>
                  <th className="p-3 font-bold">2FA</th>
                  {isSuperUser && <th className="p-3 font-bold text-right">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const isUserActive = u.status === 'active';
                  const has2fa = Boolean(u.two_factor_enabled_at ?? u.twoFactorEnabledAt);
                  const isCurrent = u.id === currentPlatformUser?.id;

                  return (
                    <tr key={u.id} className="border-b border-separator hover:bg-table-header/50">
                      <td className="p-3 font-bold">{u.full_name ?? u.fullName}</td>
                      <td className="p-3 font-mono text-xs">{u.email}</td>
                      <td className="p-3 font-bold text-xs uppercase">
                        {u.role === 'super_user' ? 'Super User' : 'Manager'}
                      </td>
                      <td className="p-3 text-xs">
                        {u.role === 'super_user' ? (
                          <span className="text-ink-secondary italic">All permissions</span>
                        ) : u.presets?.length ? (
                          <div className="flex gap-1 flex-wrap">
                            {u.presets.map((p) => (
                              <span
                                key={p}
                                className="border border-line bg-page px-1.5 py-0.2 text-xs font-mono"
                              >
                                {p}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-ink-secondary">None</span>
                        )}
                      </td>
                      <td className="p-3">
                        <span
                          className={`inline-block border px-2 py-0.5 text-xs font-bold ${
                            isUserActive ? 'border-success text-success' : 'border-error text-error'
                          }`}
                        >
                          {isUserActive ? 'ACTIVE' : 'DISABLED'}
                        </span>
                      </td>
                      <td className="p-3">
                        <span
                          className={`inline-block border px-2 py-0.5 text-xs font-bold ${
                            has2fa ? 'border-success text-success' : 'border-warning text-warning'
                          }`}
                        >
                          {has2fa ? 'ENROLLED' : 'PENDING'}
                        </span>
                      </td>
                      {isSuperUser && (
                        <td className="p-3 text-right whitespace-nowrap">
                          {!isCurrent && (
                            <div className="inline-flex gap-2 justify-end">
                              <Button
                                variant="secondary"
                                className="min-h-[30px] px-2 py-0.5 text-xs"
                                onClick={() => openResetModal(u)}
                              >
                                Reset 2FA
                              </Button>
                              <Button
                                variant={isUserActive ? 'danger' : 'primary'}
                                className="min-h-[30px] px-2 py-0.5 text-xs"
                                onClick={() => handleToggleStatus(u)}
                              >
                                {isUserActive ? 'Disable' : 'Enable'}
                              </Button>
                            </div>
                          )}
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

      {/* Add Platform Manager Modal */}
      {isAddModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-lg border-2 border-line bg-page p-6 text-ink shadow-lg">
            {createdResult ? (
              <div className="flex flex-col gap-4">
                <h2 className="text-xl font-bold">Platform Manager Created</h2>
                <MessageBar kind="success">
                  Account created. Share the TOTP secret key securely with the user so they can
                  enroll in their authenticator app before signing in.
                </MessageBar>

                <div className="border border-line p-4 bg-table-header">
                  <p className="text-xs font-bold text-ink-secondary uppercase">
                    TOTP Enrollment Secret:
                  </p>
                  <p className="font-mono text-base font-bold tracking-widest mt-1 select-all">
                    {createdResult.totpSecret}
                  </p>
                </div>

                <div className="flex justify-end mt-4">
                  <Button variant="primary" onClick={closeAddModal}>
                    Done
                  </Button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleAddSubmit} className="flex flex-col gap-4">
                <h2 className="text-xl font-bold">Add Platform Manager</h2>
                <p className="text-sm text-ink-secondary">
                  Managers receive only the platform permissions granted by their chosen presets.
                  Billing and Product managers never have access to company business data.
                </p>

                {addModalError && <MessageBar kind="error">{addModalError}</MessageBar>}

                <TextField
                  label="Full Name"
                  required
                  placeholder="e.g. Asad Khan"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />

                <TextField
                  label="Email Address"
                  type="email"
                  required
                  placeholder="asad@salesnergy.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />

                <TextField
                  label="Initial Password"
                  type="password"
                  required
                  placeholder="Minimum 10 characters"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />

                <div className="border border-separator p-3">
                  <p className="font-bold text-sm mb-2">Permission Presets *</p>
                  <div className="flex flex-col gap-2 text-sm">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={presetSupport}
                        onChange={(e) => setPresetSupport(e.target.checked)}
                        className="h-4 w-4"
                      />
                      <span>
                        <strong>Support</strong>: View tenant details, access diagnostics with
                        customer consent
                      </span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={presetBilling}
                        onChange={(e) => setPresetBilling(e.target.checked)}
                        className="h-4 w-4"
                      />
                      <span>
                        <strong>Billing</strong>: Review bank payment proofs, manage packages
                        catalog
                      </span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={presetProduct}
                        onChange={(e) => setPresetProduct(e.target.checked)}
                        className="h-4 w-4"
                      />
                      <span>
                        <strong>Product</strong>: View tenant list, manage packages catalog
                      </span>
                    </label>
                  </div>
                </div>

                <div className="flex justify-end gap-2 mt-2">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={addBusy}
                    onClick={closeAddModal}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" busy={addBusy} busyText="Creating User…">
                    Create Platform Manager
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Reset 2FA Confirmation Modal */}
      {resetModalUser && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-md border-2 border-line bg-page p-6 text-ink shadow-lg">
            <h2 className="text-xl font-bold mb-2">Reset Two-Factor Authentication</h2>
            <p className="text-sm text-ink-secondary mb-4">
              Are you sure you want to reset 2FA for{' '}
              <strong>{resetModalUser.fullName ?? resetModalUser.email}</strong>? The user will be
              required to re-enroll their authenticator device before accessing platform resources.
            </p>

            {resetModalError && (
              <MessageBar kind="error" className="mb-4">
                {resetModalError}
              </MessageBar>
            )}

            <form onSubmit={handleReset2faSubmit} className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={resetBusy}
                onClick={closeResetModal}
              >
                Cancel
              </Button>
              <Button type="submit" variant="danger" busy={resetBusy} busyText="Resetting 2FA…">
                Confirm 2FA Reset
              </Button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
