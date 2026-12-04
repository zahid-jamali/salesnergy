import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';

export const retryReporting = (n, error) =>
  !(error instanceof ApiError && error.status < 500) && n < 2;

export function useReportingAvailability() {
  const { api, user } = useAuth();
  return useQuery({
    queryKey: ['reporting-availability', user?.id],
    queryFn: () => api.reportingAvailability().then((r) => r.data),
    enabled: Boolean(user),
    staleTime: 60000,
    retry: retryReporting,
  });
}

export function currentMonth(today = new Date()) {
  const to = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(today);
  return { from: `${to.slice(0, 7)}-01`, to };
}

export const WIDGET_LABELS = {
  sales: 'Confirmed sales',
  pipeline: 'Deal pipeline',
  targets: 'Target progress',
};
