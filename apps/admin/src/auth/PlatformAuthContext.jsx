// @ts-check
import { createContext, use, useCallback, useEffect, useMemo, useState } from 'react';
import { createApiClient } from '../lib/api.js';

/**
 * @typedef {{
 *   id: string,
 *   email: string,
 *   fullName: string,
 *   role: 'super_user' | 'platform_manager',
 *   presets?: string[] | null,
 *   permissions?: string[],
 *   status?: string,
 *   twoFactorEnabledAt?: string | null,
 * }} PlatformUser
 *
 * @typedef {{
 *   status: 'loading' | 'signedIn' | 'signedOut',
 *   user: PlatformUser | null,
 *   api: import('../lib/api.js').PlatformApiClient,
 *   login: (input: { email: string, password: string }) => Promise<{ twoFactorRequired?: boolean, challengeToken?: string, accessToken?: string, user?: PlatformUser }>,
 *   completeTwoFactor: (input: { challengeToken: string, code: string, isRecoveryCode?: boolean }) => Promise<{ accessToken: string, user: PlatformUser }>,
 *   logout: (everywhere?: boolean) => Promise<void>,
 *   signedIn: (user: PlatformUser) => void,
 *   setUser: (user: PlatformUser) => void,
 * }} PlatformAuthState
 */

const PlatformAuthContext = createContext(/** @type {PlatformAuthState | null} */ (null));

/**
 * @param {{
 *   children: import('react').ReactNode,
 *   api?: import('../lib/api.js').PlatformApiClient
 * }} props
 */
export function PlatformAuthProvider({ children, api: injected }) {
  const [state, setState] = useState(
    /** @type {{ status: PlatformAuthState['status'], user: PlatformUser | null }} */ ({
      status: 'loading',
      user: null,
    }),
  );

  const api = useMemo(
    () =>
      injected ??
      createApiClient({
        onSignedOut: () => setState({ status: 'signedOut', user: null }),
      }),
    [injected],
  );

  // Restore session via the httpOnly sn_prt cookie if present.
  useEffect(() => {
    let cancelled = false;
    api
      .refresh()
      .then((user) => {
        if (!cancelled) {
          setState(user ? { status: 'signedIn', user } : { status: 'signedOut', user: null });
        }
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'signedOut', user: null });
      });

    return () => {
      cancelled = true;
    };
  }, [api]);

  const signedIn = useCallback(
    (/** @type {PlatformUser} */ user) => setState({ status: 'signedIn', user }),
    [],
  );

  const setUser = useCallback(
    (/** @type {PlatformUser} */ user) => setState((s) => ({ ...s, user })),
    [],
  );

  const login = useCallback(
    async (/** @type {{ email: string, password: string }} */ input) => {
      const res = await api.login(input);
      if (!res.twoFactorRequired && res.user) {
        setState({ status: 'signedIn', user: res.user });
      }
      return res;
    },
    [api],
  );

  const completeTwoFactor = useCallback(
    async (
      /** @type {{ challengeToken: string, code: string, isRecoveryCode?: boolean }} */ input,
    ) => {
      const res = await api.completeTwoFactor(input);
      if (res.user) {
        setState({ status: 'signedIn', user: res.user });
      }
      return res;
    },
    [api],
  );

  const logout = useCallback(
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
    () => ({
      status: state.status,
      user: state.user,
      api,
      login,
      completeTwoFactor,
      logout,
      signedIn,
      setUser,
    }),
    [state.status, state.user, api, login, completeTwoFactor, logout, signedIn, setUser],
  );

  return <PlatformAuthContext value={value}>{children}</PlatformAuthContext>;
}

/** @returns {PlatformAuthState} */
export function usePlatformAuth() {
  const ctx = use(PlatformAuthContext);
  if (!ctx) throw new Error('usePlatformAuth must be used inside PlatformAuthProvider');
  return ctx;
}
