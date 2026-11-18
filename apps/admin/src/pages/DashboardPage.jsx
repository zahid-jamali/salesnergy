// @ts-check
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { usePlatformAuth } from '../auth/PlatformAuthContext.jsx';

export function DashboardPage() {
  const { user, api } = usePlatformAuth();
  const [stats, setStats] = useState({
    pendingPayments: 0,
    activeTenants: 0,
    packagesCount: 0,
    teamCount: 0,
    supportGrants: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(/** @type {string | null} */ (null));

  useEffect(() => {
    let cancelled = false;
    async function loadStats() {
      try {
        setLoading(true);
        const [paymentsRes, tenantsRes, packagesRes, usersRes, supportRes] =
          await Promise.allSettled([
            api.getPaymentQueue(),
            api.getTenants({ status: 'active' }),
            api.getPackages(),
            api.getPlatformUsers(),
            api.getSupportSessions(),
          ]);

        if (cancelled) return;

        setStats({
          pendingPayments:
            paymentsRes.status === 'fulfilled' ? (paymentsRes.value.queue?.length ?? 0) : 0,
          activeTenants:
            tenantsRes.status === 'fulfilled' ? (tenantsRes.value.tenants?.length ?? 0) : 0,
          packagesCount:
            packagesRes.status === 'fulfilled' ? (packagesRes.value.packages?.length ?? 0) : 0,
          teamCount: usersRes.status === 'fulfilled' ? (usersRes.value.users?.length ?? 0) : 0,
          supportGrants:
            supportRes.status === 'fulfilled' ? (supportRes.value.sessions?.length ?? 0) : 0,
        });
      } catch (err) {
        if (!cancelled) setError(err?.message ?? 'Failed to load dashboard statistics.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadStats();
    return () => {
      cancelled = true;
    };
  }, [api]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={`Welcome back, ${user?.fullName ?? 'Platform Administrator'}`}
        actions={
          <div className="flex gap-2">
            <Link to="/payments">
              <Button variant="primary">Review Payments</Button>
            </Link>
            <Link to="/tenants">
              <Button variant="secondary">View Companies</Button>
            </Link>
          </div>
        }
      />

      {error && <MessageBar kind="error">{error}</MessageBar>}

      {stats.pendingPayments > 0 && (
        <MessageBar kind="warning">
          There {stats.pendingPayments === 1 ? 'is' : 'are'}{' '}
          <strong>{stats.pendingPayments} payment proof submission(s)</strong> awaiting verification
          in the billing queue.{' '}
          <Link to="/payments" className="font-bold underline ms-1">
            Review queue →
          </Link>
        </MessageBar>
      )}

      {/* Metric Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <div className="border border-line bg-page p-5">
          <div className="text-xs uppercase tracking-wider text-ink-secondary font-bold">
            Pending Bank Transfers
          </div>
          <div className="mt-2 text-3xl font-heading font-bold">
            {loading ? '…' : stats.pendingPayments}
          </div>
          <p className="mt-2 text-xs text-ink-secondary">
            Bank payment proofs awaiting manual verification against bank statement.
          </p>
          <div className="mt-4">
            <Link to="/payments" className="text-sm font-bold underline">
              Open Payments Queue →
            </Link>
          </div>
        </div>

        <div className="border border-line bg-page p-5">
          <div className="text-xs uppercase tracking-wider text-ink-secondary font-bold">
            Active Companies
          </div>
          <div className="mt-2 text-3xl font-heading font-bold">
            {loading ? '…' : stats.activeTenants}
          </div>
          <p className="mt-2 text-xs text-ink-secondary">
            Tenants with active subscriptions or active trial accounts.
          </p>
          <div className="mt-4">
            <Link to="/tenants" className="text-sm font-bold underline">
              Browse Companies →
            </Link>
          </div>
        </div>

        <div className="border border-line bg-page p-5">
          <div className="text-xs uppercase tracking-wider text-ink-secondary font-bold">
            Packages Catalog
          </div>
          <div className="mt-2 text-3xl font-heading font-bold">
            {loading ? '…' : stats.packagesCount}
          </div>
          <p className="mt-2 text-xs text-ink-secondary">
            Subscription plans configured for Pakistani SME customers.
          </p>
          <div className="mt-4">
            <Link to="/packages" className="text-sm font-bold underline">
              Manage Packages →
            </Link>
          </div>
        </div>

        <div className="border border-line bg-page p-5">
          <div className="text-xs uppercase tracking-wider text-ink-secondary font-bold">
            Platform Team
          </div>
          <div className="mt-2 text-3xl font-heading font-bold">
            {loading ? '…' : stats.teamCount}
          </div>
          <p className="mt-2 text-xs text-ink-secondary">
            Staff accounts with 2FA enforcement and scoped presets.
          </p>
          <div className="mt-4">
            <Link to="/team" className="text-sm font-bold underline">
              Manage Team →
            </Link>
          </div>
        </div>

        <div className="border border-line bg-page p-5">
          <div className="text-xs uppercase tracking-wider text-ink-secondary font-bold">
            Consented Support Grants
          </div>
          <div className="mt-2 text-3xl font-heading font-bold">
            {loading ? '…' : stats.supportGrants}
          </div>
          <p className="mt-2 text-xs text-ink-secondary">
            Active customer-consented sessions for technical troubleshooting.
          </p>
          <div className="mt-4">
            <Link to="/support" className="text-sm font-bold underline">
              Support Console →
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
