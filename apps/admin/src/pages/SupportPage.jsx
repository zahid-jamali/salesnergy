// @ts-check
import { useCallback, useEffect, useState } from 'react';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { usePlatformAuth } from '../auth/PlatformAuthContext.jsx';

export function SupportPage() {
  const { api } = usePlatformAuth();
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(/** @type {string | null} */ (null));

  // Diagnostics Viewer state
  const [targetTenantId, setTargetTenantId] = useState('');
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagnostics, setDiagnostics] = useState(/** @type {any | null} */ (null));
  const [diagError, setDiagError] = useState(/** @type {string | null} */ (null));

  const fetchSessions = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.getSupportSessions();
      setSessions(res.sessions ?? []);
    } catch (err) {
      setError(err?.message ?? 'Failed to load support sessions.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    fetchSessions();
  }, [fetchSessions]);

  async function handleRunDiagnostics(e) {
    e.preventDefault();
    if (!targetTenantId.trim()) return;

    setDiagLoading(true);
    setDiagError(null);
    setDiagnostics(null);

    try {
      const res = await api.getTenantDiagnostics(targetTenantId.trim());
      setDiagnostics(res.diagnostics ?? res);
    } catch (err) {
      setDiagError(err?.message ?? 'Failed to retrieve tenant diagnostics.');
    } finally {
      setDiagLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Consented Support & Diagnostics"
        actions={
          <Button variant="secondary" onClick={() => fetchSessions()} busy={loading}>
            Refresh Grants
          </Button>
        }
      />

      {error && <MessageBar kind="error">{error}</MessageBar>}

      {/* Security notice bar */}
      <div className="border border-line bg-table-header p-4 text-sm">
        <p className="font-bold text-ink">Strict Tenant Data Privacy & Consent Rules</p>
        <p className="text-xs text-ink-secondary mt-1">
          Support access to company business data requires explicit, active consent granted by the
          company owner in their portal. Every session is time-limited (max 4 hours), read-only, and
          audited to the platform and tenant audit trails. Billing and Product staff cannot access
          support diagnostics.
        </p>
      </div>

      {/* Active Grants Table */}
      <div className="border border-line bg-page">
        <div className="border-b border-separator p-4 bg-table-header">
          <p className="text-sm font-bold">Active Customer Consent Grants ({sessions.length})</p>
          <p className="text-xs text-ink-secondary">
            Companies that currently have an active support consent token issued.
          </p>
        </div>

        {loading ? (
          <div className="p-8 text-center text-ink-secondary" role="status">
            Loading active grants…
          </div>
        ) : sessions.length === 0 ? (
          <div className="p-8 text-center text-ink-secondary">
            No active support grants. Customers can enable temporary support access from their
            Security settings screen.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-separator bg-table-header">
                  <th className="p-3 font-bold">Company</th>
                  <th className="p-3 font-bold">Granted By</th>
                  <th className="p-3 font-bold">Expires At</th>
                  <th className="p-3 font-bold">Reason / Scope</th>
                  <th className="p-3 font-bold text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((sess) => (
                  <tr key={sess.id} className="border-b border-separator hover:bg-table-header/50">
                    <td className="p-3">
                      <div className="font-bold">{sess.tenant_name ?? '—'}</div>
                      <div className="text-xs font-mono text-ink-secondary">{sess.tenant_id}</div>
                    </td>
                    <td className="p-3 text-xs">{sess.granted_by ?? 'Company Owner'}</td>
                    <td className="p-3 text-xs font-mono">
                      {sess.expires_at ? new Date(sess.expires_at).toLocaleString() : '—'}
                    </td>
                    <td className="p-3 text-xs">{sess.reason ?? 'Troubleshooting assistance'}</td>
                    <td className="p-3 text-right">
                      <Button
                        variant="secondary"
                        className="min-h-[30px] px-2.5 py-1 text-xs"
                        onClick={() => {
                          setTargetTenantId(sess.tenant_id);
                        }}
                      >
                        Inspect
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Tenant Diagnostics Viewer */}
      <div className="border border-line bg-page p-5">
        <h2 className="text-lg font-bold mb-1">Tenant Diagnostics Viewer</h2>
        <p className="text-xs text-ink-secondary mb-4">
          Query system health, database connection state, error rate, and audit volume for a
          specific tenant.
        </p>

        <form onSubmit={handleRunDiagnostics} className="flex flex-wrap items-end gap-3 mb-6">
          <div className="flex-1 min-w-[280px]">
            <TextField
              label="Tenant ID or Code"
              required
              placeholder="Enter tenant UUID or code"
              value={targetTenantId}
              onChange={(e) => setTargetTenantId(e.target.value)}
            />
          </div>
          <Button type="submit" variant="primary" busy={diagLoading} busyText="Diagnosing…">
            Run Diagnostics
          </Button>
        </form>

        {diagError && (
          <MessageBar kind="error" className="mb-4">
            {diagError}
          </MessageBar>
        )}

        {diagnostics && (
          <div className="border border-separator bg-table-header/40 p-4 font-mono text-xs">
            <div className="flex justify-between items-center border-b border-separator pb-2 mb-3">
              <span className="font-bold uppercase text-ink">
                Diagnostics Report: {diagnostics.tenant_id ?? targetTenantId}
              </span>
              <span className="border border-success bg-page px-2 py-0.5 text-success font-bold">
                {diagnostics.status ?? 'HEALTHY'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-4">
              <div className="border border-line bg-page p-3">
                <div className="text-ink-secondary font-bold text-[11px]">DB Connections</div>
                <div className="text-lg font-bold mt-1 text-ink">
                  {diagnostics.db_connections ?? 'Active (RLS Guarded)'}
                </div>
              </div>
              <div className="border border-line bg-page p-3">
                <div className="text-ink-secondary font-bold text-[11px]">Storage Allocated</div>
                <div className="text-lg font-bold mt-1 text-ink">
                  {diagnostics.storage_mb ? `${diagnostics.storage_mb} MB` : 'Normal'}
                </div>
              </div>
              <div className="border border-line bg-page p-3">
                <div className="text-ink-secondary font-bold text-[11px]">Audit Events (24h)</div>
                <div className="text-lg font-bold mt-1 text-ink">
                  {diagnostics.audit_events_24h ?? '0 anomalies'}
                </div>
              </div>
            </div>

            <pre className="overflow-x-auto bg-page p-3 border border-separator text-ink whitespace-pre-wrap">
              {JSON.stringify(diagnostics, null, 2)}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
