// @ts-check
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router';
import { Button } from '@salesnergy/ui';
import logo from '@salesnergy/ui/assets/logo.png';
import logoMark from '@salesnergy/ui/assets/logo-mark.png';
import { usePlatformAuth } from '../auth/PlatformAuthContext.jsx';

/** Full-page loading state. */
export function LoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-page text-ink" role="status">
      <div className="flex items-center gap-2">
        <span className="font-bold">Loading…</span>
      </div>
    </div>
  );
}

/**
 * Centered auth card with the Salesnergy logo for platform login / 2FA.
 * @param {{
 *   title: string,
 *   intro?: import('react').ReactNode,
 *   children: import('react').ReactNode
 * }} props
 */
export function AuthLayout({ title, intro, children }) {
  return (
    <div className="min-h-screen bg-page px-4 py-12 text-ink">
      <main className="mx-auto w-full max-w-md">
        <div className="text-center">
          <img src={logo} alt="Salesnergy" className="mx-auto mb-6 h-20 w-auto" />
          <p className="mb-6 font-heading text-sm uppercase tracking-wider text-ink-secondary">
            Platform Administration
          </p>
        </div>
        <div className="border border-line bg-page p-6 sm:p-8">
          <h1 className="mb-2 text-2xl font-bold">{title}</h1>
          {intro && <p className="mb-6 text-sm text-ink-secondary">{intro}</p>}
          {children}
        </div>
      </main>
    </div>
  );
}

/** Layout for signed-in platform staff: header with navigation and user badge. */
export function AppLayout() {
  const { user, logout } = usePlatformAuth();

  const roleLabel =
    user?.role === 'super_user'
      ? 'Super User'
      : `Platform Manager${user?.presets?.length ? ` (${user.presets.join(', ')})` : ''}`;

  return (
    <div className="min-h-screen bg-page text-ink">
      <header className="border-b border-line bg-page px-4 py-3 sm:px-6">
        <div className="mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Link to="/" className="flex items-center gap-2 no-underline hover:opacity-80">
              <img src={logoMark} alt="" className="h-7 w-auto" />
              <span className="font-heading text-lg font-bold">Salesnergy</span>
            </Link>
            <span className="border-s border-separator ps-3 text-xs uppercase tracking-wider text-ink-secondary font-bold">
              Admin Portal
            </span>
          </div>

          <nav
            aria-label="Platform navigation"
            className="flex flex-wrap items-center gap-4 text-sm font-medium"
          >
            <NavLink
              to="/payments"
              className={({ isActive }) =>
                `no-underline hover:underline ${isActive ? 'font-bold underline' : 'text-ink'}`
              }
            >
              Payments
            </NavLink>
            <NavLink
              to="/tenants"
              className={({ isActive }) =>
                `no-underline hover:underline ${isActive ? 'font-bold underline' : 'text-ink'}`
              }
            >
              Companies
            </NavLink>
            <NavLink
              to="/packages"
              className={({ isActive }) =>
                `no-underline hover:underline ${isActive ? 'font-bold underline' : 'text-ink'}`
              }
            >
              Packages
            </NavLink>
            <NavLink
              to="/team"
              className={({ isActive }) =>
                `no-underline hover:underline ${isActive ? 'font-bold underline' : 'text-ink'}`
              }
            >
              Team
            </NavLink>
            <NavLink
              to="/support"
              className={({ isActive }) =>
                `no-underline hover:underline ${isActive ? 'font-bold underline' : 'text-ink'}`
              }
            >
              Support
            </NavLink>
          </nav>

          <div className="flex items-center gap-3">
            <div className="text-right text-xs">
              <div className="font-bold">{user?.fullName ?? user?.email}</div>
              <div className="text-ink-secondary" title={roleLabel}>
                {roleLabel}
              </div>
            </div>
            <Button
              variant="secondary"
              className="min-h-[36px] px-3 py-1 text-xs"
              onClick={() => logout()}
            >
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
        <Outlet />
      </main>
    </div>
  );
}

/** Route guard: redirects unauthenticated users to /login. */
export function RequirePlatformAuth() {
  const { status } = usePlatformAuth();
  const location = useLocation();

  if (status === 'loading') return <LoadingScreen />;
  if (status === 'signedOut') {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  return <AppLayout />;
}

/** Route guard for login screen: redirects already signed-in users to /. */
export function PublicOnly() {
  const { status } = usePlatformAuth();

  if (status === 'loading') return <LoadingScreen />;
  if (status === 'signedIn') {
    return <Navigate to="/" replace />;
  }

  return <Outlet />;
}
