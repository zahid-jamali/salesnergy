import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { MessageBar, PageHeader } from '@salesnergy/ui';
import { usePlatformAuth } from '../auth/PlatformAuthContext.jsx';
import { canSeePlatformMenu, platformMenu } from '../components/platform-menu.js';

export function DashboardPage() {
  const { user, api } = usePlatformAuth();
  const [counts, setCounts] = useState({});
  const permissions = user?.permissions;
  const pendingPayments = permissions?.includes('platform.payment.verify')
    ? counts['/payments']
    : 0;

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const entries = await Promise.all(
        platformMenu
          .filter((item) => canSeePlatformMenu(item, permissions))
          .map(async (item) => {
            try {
              return [item.to, await item.load(api)];
            } catch {
              return [item.to, 'Unavailable'];
            }
          }),
      );
      if (!cancelled) setCounts(Object.fromEntries(entries));
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [api, permissions]);

  return (
    <>
      <PageHeader title={`Welcome, ${user?.fullName ?? 'Platform staff'}`} />
      {typeof pendingPayments === 'number' && pendingPayments > 0 && (
        <MessageBar kind="warning">
          <Link to="/payments">
            {pendingPayments}{' '}
            {pendingPayments === 1 ? 'payment proof needs' : 'payment proofs need'} review.
          </Link>
        </MessageBar>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {platformMenu
          .filter((item) => canSeePlatformMenu(item, permissions))
          .map(({ to, label, countLabel }) => (
            <section key={to} className="border border-line p-4">
              <h2 className="font-bold">
                <Link to={to}>{label}</Link>
              </h2>
              <p className="mt-2 text-sm text-ink-secondary">{countLabel}</p>
              <p className="font-heading text-xl">{counts[to] ?? 'Loading…'}</p>
            </section>
          ))}
      </div>
    </>
  );
}
