import { Link, Navigate, Outlet, useLocation } from 'react-router';
import { useReportingAvailability } from '../reporting/common.jsx';
import { useDeskAvailability } from '../desk/common.jsx';
import { MessagingNav } from '../messaging/common.jsx';
import { Button } from '@salesnergy/ui';
import logo from '@salesnergy/ui/assets/logo.png';
import logoMark from '@salesnergy/ui/assets/logo-mark.png';
import { useAuth } from '../auth/AuthContext.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';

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
  const { logoUrl, config } = useUiConfig();
  const { data: reporting } = useReportingAvailability();
  const deskVisible = !config.hiddenModules.includes('desk');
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
        <nav aria-label="Your account" className="ms-auto flex flex-wrap items-center gap-4">
          <span className="text-ink-secondary">{user?.fullName}</span>
          {deskVisible && Object.values(desk?.tools ?? {}).some(Boolean) && (
            <Link to="/desk">My Desk</Link>
          )}
          <MessagingNav />
          <Link to="/customers">{config.labels.customer ?? 'Customer'}s</Link>
          <Link to="/deals">{config.labels.deal ?? 'Deal'}s</Link>
          <Link to="/quotations">{config.labels.quotation ?? 'Quotation'}s</Link>
          <Link to="/sales-orders">{config.labels.salesOrder ?? 'Sales order'}s</Link>
          <Link to="/targets">Targets</Link>
          <Link to="/vendors">Vendors</Link>
          <Link to="/purchase-orders">Purchase orders</Link>
          <Link to="/delivery-notes">Delivery notes</Link>
          <Link to="/stock">Stock</Link>
          <Link to="/finance">Finance</Link>
          {!config.hiddenModules.includes('reports') && reporting?.salesReport && (
            <Link to="/reports/sales">Sales report</Link>
          )}
          {!config.hiddenModules.includes('reports') && reporting?.files && (
            <Link to="/data-exchange">Import and export</Link>
          )}
          <Link to="/products">{config.labels.product ?? 'Product'}s</Link>
          <Link to="/team">Team</Link>
          <Link to="/billing">Billing</Link>
          <Link to="/settings">Settings</Link>
          <Link to="/account/security">Account security</Link>
          <Button variant="secondary" onClick={() => signOut()}>
            Sign out
          </Button>
        </nav>
      </header>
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
