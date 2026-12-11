import { createContext, use, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DEFAULT_UI_CONFIG } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';

/**
 * @typedef {{
 *   textSize: 'normal' | 'large', density: 'comfortable' | 'compact',
 *   labels: Record<string, string>, hiddenModules: string[], hiddenFields: string[],
 *   requiredFields: string[], logoFileId: string | null,
 *   dashboardWidgets: Array<'sales' | 'pipeline' | 'targets'>,
 * }} UiConfig
 */

const UiConfigContext = createContext(
  /** @type {{ config: UiConfig, logoUrl: string | null, ready: boolean }} */ ({
    config: /** @type {UiConfig} */ (DEFAULT_UI_CONFIG),
    logoUrl: null,
    ready: false,
  }),
);

/** Loads the signed-in user's effective UI config and applies text size and density to the page. */
export function UiConfigProvider({ children }) {
  const { api, status, user } = useAuth();
  const signedIn = status === 'signedIn';
  const query = useQuery({
    // Per user, so a different person signing in on the same browser never sees cached settings.
    queryKey: ['ui-config', user?.id],
    queryFn: () => api.uiConfig().then((r) => r.data),
    enabled: signedIn,
    staleTime: 5 * 60 * 1000,
  });
  const config = /** @type {UiConfig} */ (signedIn && query.data ? query.data : DEFAULT_UI_CONFIG);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.textSize = config.textSize;
    root.dataset.density = config.density;
  }, [config.textSize, config.density]);

  // The logo is a private file: fetch it with the user's token and show it from memory.
  const [logoUrl, setLogoUrl] = useState(/** @type {string | null} */ (null));
  useEffect(() => {
    if (!signedIn || !config.logoFileId) {
      setLogoUrl(null);
      return undefined;
    }
    let url = null;
    let cancelled = false;
    api
      .fileBlob(config.logoFileId)
      .then((blob) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setLogoUrl(url);
      })
      .catch(() => setLogoUrl(null));
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [api, signedIn, config.logoFileId]);

  const ready = signedIn && query.isSuccess;
  const value = useMemo(() => ({ config, logoUrl, ready }), [config, logoUrl, ready]);
  return <UiConfigContext value={value}>{children}</UiConfigContext>;
}

/** @returns {{ config: UiConfig, logoUrl: string | null, ready: boolean }} */
export function useUiConfig() {
  return use(UiConfigContext);
}

/** The company's word for a key (e.g. 'deal' -> 'Opportunity'). @param {string} key */
export function useLabel(key) {
  return useUiConfig().config.labels[key] ?? key;
}
