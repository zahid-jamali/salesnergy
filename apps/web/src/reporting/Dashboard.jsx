import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';
import { LoadError } from '../finance/common.jsx';
import { money } from '../reports/helpers.js';
import {
  currentMonth,
  retryReporting,
  useReportingAvailability,
  WIDGET_LABELS,
} from './common.jsx';

export function DashboardWidgets({ data, widgets }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {widgets
        .filter((key) => Array.isArray(data?.[key]))
        .map((key) => (
          <section
            className="min-w-0 border border-line p-4"
            aria-label={WIDGET_LABELS[key]}
            key={key}
          >
            <h2 className="mb-2 text-lg font-bold">{WIDGET_LABELS[key]}</h2>
            {!data[key].length ? (
              <p>No activity to show.</p>
            ) : (
              <dl className="space-y-2">
                {data[key].map((row, index) => (
                  <div key={`${row.name ?? row.currency}-${index}`}>
                    <dt className="font-bold">{row.name ?? row.currency}</dt>
                    <dd>
                      {key === 'sales'
                        ? `${money(row.amount)} across ${row.count} orders`
                        : key === 'pipeline'
                          ? `${row.count}`
                          : `${money(row.achieved)} of ${money(row.amount)} ${row.currency}`}
                    </dd>
                    {key === 'targets' && (
                      <dd className="text-sm text-ink-secondary">
                        {row.periodStart} to {row.periodEnd}
                      </dd>
                    )}
                  </div>
                ))}
              </dl>
            )}
          </section>
        ))}
    </div>
  );
}

export function Dashboard() {
  const { api, user } = useAuth();
  const { config } = useUiConfig();
  const access = useReportingAvailability();
  const widgets = config.hiddenModules.includes('sales') ? [] : (config.dashboardWidgets ?? []);
  const filters = currentMonth();
  const query = useQuery({
    queryKey: ['sales-dashboard', user?.id, filters],
    queryFn: () => api.salesDashboard(filters),
    enabled: Boolean(widgets.length && access.data?.dashboard),
    retry: retryReporting,
  });
  if (!widgets.length || !access.data?.dashboard) return null;
  if (query.isPending) return <p>Loading your sales dashboard…</p>;
  if (query.isError) return <LoadError error={query.error} onRetry={() => query.refetch()} />;
  return <DashboardWidgets data={query.data} widgets={widgets} />;
}
