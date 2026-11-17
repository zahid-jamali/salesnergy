import { Link } from 'react-router';
import { MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';

/** Placeholder home until My Desk (goal 23) arrives. */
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
    </>
  );
}
