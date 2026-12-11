import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router';
import { useReportingAvailability } from '../reporting/common.jsx';
import { useDeskAvailability } from '../desk/common.jsx';
import { MessagingNav } from '../messaging/common.jsx';
import { Button } from '@salesnergy/ui';
import logo from '@salesnergy/ui/assets/logo.png';
import logoMark from '@salesnergy/ui/assets/logo-mark.png';
import { useAuth } from '../auth/AuthContext.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';
import { useCrmAccess } from '../customers/common.jsx';
import { workspaceMenu } from './workspace-menu.js';

/** Full-page "Loading…" while we check whether the user is still signed in. */
export function LoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-page text-ink" role="status">
      Loading…
    </div>
  );
}

/**
 * Narrow centred page with the logo, for sign-in and password screens.
 * @param {{ title: string, intro?: import('react').ReactNode, children: import('react').ReactNode }} props
 */
export function AuthLayout({ title, intro, children }) {
  return (
    <div className="min-h-screen bg-page px-4 py-10 text-ink">
      <main className="mx-auto w-full max-w-md">
        <img src={logo} alt="Salesnergy" className="mx-auto mb-8 h-24 w-auto" />
        <div className="border border-line p-6">
          <h1 className="mb-2 text-2xl font-bold">{title}</h1>
          {intro && <p className="mb-5 text-ink-secondary">{intro}</p>}
          {children}
        </div>
      </main>
    </div>
  );
}

/** Pages for signed-in users: top bar with logo, company name and the user's menu. */
export function AppLayout() {
  const { user, signOut } = useAuth();
  const { logoUrl, config, ready } = useUiConfig();
  const access = useCrmAccess();
  const { data: reporting } = useReportingAvailability();
  const showMenus =
    ready &&
    user?.tenantStatus !== 'draft' &&
    user?.emailVerified &&
    (!user.phone || user.phoneVerified);
  const groups =
    showMenus && access.isSuccess
      ? workspaceMenu(access.access?.permissions, reporting, config)
      : [];
  const deskVisible = showMenus && !config.hiddenModules.includes('desk');
  const { data: desk } = useDeskAvailability(deskVisible);
  return (
    <div className="min-h-screen bg-page text-ink">
      <header className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2 sm:px-6 print:hidden">
        <Link to="/" className="flex items-center gap-2 no-underline">
          {/* The company logo when one is set, otherwise the Salesnergy mark. */}
          <img src={logoUrl ?? logoMark} alt="" className="h-8 w-auto max-w-40 object-contain" />
          <span className="font-heading text-lg font-bold">
            {user?.companyName ?? 'Salesnergy'}
          </span>
        </Link>
        <nav
          aria-label="Your account"
          className="ms-auto flex flex-wrap items-center gap-3 text-sm"
        >
          <span className="text-ink-secondary">{user?.fullName}</span>
          {deskVisible && Object.values(desk?.tools ?? {}).some(Boolean) && (
            <Link to="/desk">My Desk</Link>
          )}
          {showMenus && <MessagingNav />}
          <Link to="/account/security">Account security</Link>
          <Button variant="secondary" onClick={() => signOut()}>
            Sign out
          </Button>
        </nav>
      </header>
      {groups.length > 0 && (
        <nav
          aria-label="Workspace navigation"
          className="flex flex-wrap divide-x divide-line border-b border-line bg-table-header px-4 sm:px-6 print:hidden"
        >
          {groups.map(({ label, items }) => (
            <section key={label} aria-label={label} className="px-3 py-1">
              <div className="text-xs font-bold text-ink-secondary">{label}</div>
              <div className="flex flex-wrap gap-x-1">
                {items.map(({ to, label }) => (
                  <NavLink
                    key={to}
                    to={to}
                    className={({ isActive }) =>
                      `inline-flex min-h-11 items-center px-2 text-sm ${isActive ? 'bg-page font-bold underline' : 'no-underline hover:underline'}`
                    }
                  >
                    {label}
                  </NavLink>
                ))}
              </div>
            </section>
          ))}
        </nav>
      )}
      <main className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6">
        <Outlet />
      </main>
    </div>
  );
}

/** Sends signed-out visitors to the sign-in page, then back to where they were going. */
export function RequireAuth() {
  const { status, user } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <LoadingScreen />;
  if (status === 'signedOut')
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (
    user &&
    (!user.emailVerified || (user.phone && !user.phoneVerified)) &&
    !location.pathname.startsWith('/verify')
  ) {
    return <Navigate to="/verify" replace />;
  }
  if (user && user.tenantStatus === 'draft' && !location.pathname.startsWith('/onboarding')) {
    return <Navigate to="/onboarding" replace />;
  }
  if (user && user.tenantStatus === 'active' && location.pathname.startsWith('/onboarding')) {
    return <Navigate to="/" replace />;
  }
  return <AppLayout />;
}

/** Sign-in pages are not needed once signed in. */
export function PublicOnly() {
  const { status, user } = useAuth();
  if (status === 'loading') return <LoadingScreen />;
  if (status === 'signedIn') {
    if (user && (!user.emailVerified || (user.phone && !user.phoneVerified))) {
      return <Navigate to="/verify" replace />;
    }
    if (user && user.tenantStatus === 'draft') {
      return <Navigate to="/onboarding" replace />;
    }
    return <Navigate to="/" replace />;
  }
  return <Outlet />;
}
