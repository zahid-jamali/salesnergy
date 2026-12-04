import { Link } from 'react-router';
import { MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { Dashboard } from '../reporting/Dashboard.jsx';
import { DeskPreview } from '../desk/DeskPreview.jsx';

export function HomePage() {
  const { user } = useAuth();
  return (
    <>
      <PageHeader title={`Welcome, ${user?.fullName ?? ''}`} />
      <p className="mb-4">
        You are signed in to <strong>{user?.companyName}</strong> (company code {user?.companyCode}
        ).
      </p>
      {!user?.twoFactorEnabled && (
        <MessageBar kind="warning">
          Protect your account with two-step sign-in.{' '}
          <Link to="/account/security">Turn it on in Account security</Link>
        </MessageBar>
      )}
      <DeskPreview />
      <div className="mt-4">
        <Dashboard />
      </div>
    </>
  );
}
