import { createContext, use, useCallback, useEffect, useMemo, useState } from 'react';
import { createApiClient } from '../lib/api.js';

/**
 * @typedef {{ id: string, fullName: string, email: string | null, phone: string | null,
 *   companyCode: string, companyName: string, twoFactorEnabled: boolean }} User
 * @typedef {{
 *   status: 'loading' | 'signedIn' | 'signedOut',
 *   user: User | null,
 *   api: import('../lib/api.js').ApiClient,
 *   signedIn: (user: User) => void,
 *   setUser: (user: User) => void,
 *   signOut: (everywhere?: boolean) => Promise<void>,
 * }} AuthState
 */

const AuthContext = createContext(/** @type {AuthState | null} */ (null));

/** @param {{ children: import('react').ReactNode, api?: import('../lib/api.js').ApiClient }} props */
export function AuthProvider({ children, api: injected }) {
  const [state, setState] = useState(
    /** @type {{ status: AuthState['status'], user: User | null }} */ ({
      status: 'loading',
      user: null,
    }),
  );
  const api = useMemo(
    () =>
      injected ??
      createApiClient({ onSignedOut: () => setState({ status: 'signedOut', user: null }) }),
    [injected],
  );

  // On first load, the refresh cookie (if any) brings the user back without typing the password again.
  useEffect(() => {
    let cancelled = false;
    api
      .refresh()
      .then(
        (user) =>
          !cancelled &&
          setState(user ? { status: 'signedIn', user } : { status: 'signedOut', user: null }),
      )
      .catch(() => !cancelled && setState({ status: 'signedOut', user: null }));
    return () => {
      cancelled = true;
    };
  }, [api]);

  const signedIn = useCallback(
    (/** @type {User} */ user) => setState({ status: 'signedIn', user }),
    [],
  );
  const setUser = useCallback((/** @type {User} */ user) => setState((s) => ({ ...s, user })), []);
  const signOut = useCallback(
    async (everywhere = false) => {
      try {
        await (everywhere ? api.logoutAll() : api.logout());
      } finally {
        setState({ status: 'signedOut', user: null });
      }
    },
    [api],
  );

  const value = useMemo(
    () => ({ ...state, api, signedIn, setUser, signOut }),
    [state, api, signedIn, setUser, signOut],
  );
  return <AuthContext value={value}>{children}</AuthContext>;
}

/** @returns {AuthState} */
export function useAuth() {
  const ctx = use(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
