// Small hooks shared by the Deals page pieces (goal 14).
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';

/** The company's word for deal (Settings > UI can rename it, e.g. "Opportunity"). */
export function useDealWords() {
  const { labels } = useUiConfig().config;
  const deal = labels.deal ?? 'Deal';
  return {
    deal,
    deals: `${deal}s`,
    dealLc: deal.toLowerCase(),
    dealsLc: `${deal.toLowerCase()}s`,
  };
}

/** Active pipeline stages in order (shared by the board, list filters and the add form). */
export function useStages(enabled = true) {
  const { api, user } = useAuth();
  return useQuery({
    queryKey: ['pipeline-stages', user?.id],
    queryFn: () => api.listStages(false).then((/** @type {any} */ r) => r.data ?? []),
    enabled,
    staleTime: 60 * 1000,
  });
}
