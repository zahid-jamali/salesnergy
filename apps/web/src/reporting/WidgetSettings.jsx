import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Fieldset, MessageBar } from '@salesnergy/ui';
import { DASHBOARD_WIDGETS } from '@salesnergy/shared';
import { useAuth } from '../auth/AuthContext.jsx';
import { SELECT, LoadError } from '../finance/common.jsx';
import { errorMessage } from '../lib/forms.js';
import { retryReporting, WIDGET_LABELS } from './common.jsx';

export function WidgetFields({ value, onChange }) {
  const move = (index, offset) => {
    const order = [...value];
    const swap = index + offset;
    [order[index], order[swap]] = [order[swap], order[index]];
    onChange(order);
  };
  return (
    <ul className="space-y-2">
      {[...value, ...DASHBOARD_WIDGETS.filter((key) => !value.includes(key))].map((key) => {
        const index = value.indexOf(key);
        return (
          <li className="flex flex-wrap items-center gap-2" key={key}>
            <label className="me-auto flex min-h-[44px] items-center gap-2">
              <input
                type="checkbox"
                checked={index >= 0}
                onChange={() =>
                  onChange(index >= 0 ? value.filter((k) => k !== key) : [...value, key])
                }
              />
              {WIDGET_LABELS[key]}
            </label>
            {index >= 0 && (
              <>
                <Button
                  variant="secondary"
                  aria-label={`Move ${WIDGET_LABELS[key]} up`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  Up
                </Button>
                <Button
                  variant="secondary"
                  aria-label={`Move ${WIDGET_LABELS[key]} down`}
                  disabled={index === value.length - 1}
                  onClick={() => move(index, 1)}
                >
                  Down
                </Button>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function RoleWidgetSettings() {
  const { api, user } = useAuth();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['dashboard-role-settings', user?.id],
    queryFn: () => api.getCompanyUiConfig().then((r) => r.data),
    retry: retryReporting,
  });
  const [roleId, setRoleId] = useState('');
  const [widgets, setWidgets] = useState(null);
  const [state, setState] = useState({});
  const role = query.data?.roles.find((row) => row.roleId === roleId);
  const company = query.data?.company?.config?.dashboardWidgets ?? DASHBOARD_WIDGETS;
  async function save() {
    setState({ busy: true });
    try {
      const existing = { ...role.config };
      delete existing.dashboardWidgets;
      await api.saveRoleUiConfig(
        role.roleId,
        widgets === null ? existing : { ...existing, dashboardWidgets: widgets },
        role.version,
      );
      await Promise.all([query.refetch(), client.invalidateQueries({ queryKey: ['ui-config'] })]);
      setState({ saved: true });
    } catch (error) {
      setState({ error: errorMessage(error) });
    }
  }
  return (
    <Fieldset legend="Dashboard by role">
      {query.isError && <LoadError error={query.error} onRetry={() => query.refetch()} />}
      {query.isPending && <p>Loading roles…</p>}
      {query.isSuccess && (
        <label className="mb-3 block">
          Role
          <select
            className={SELECT}
            value={roleId}
            onChange={(e) => {
              const id = e.target.value;
              setRoleId(id);
              setWidgets(
                query.data.roles.find((row) => row.roleId === id)?.config.dashboardWidgets ?? null,
              );
              setState({});
            }}
          >
            <option value="">Choose a role</option>
            {query.data.roles.map((row) => (
              <option key={row.roleId} value={row.roleId}>
                {row.roleName}
              </option>
            ))}
          </select>
        </label>
      )}
      {role && (
        <>
          <label className="block">
            <input
              type="checkbox"
              checked={widgets === null}
              onChange={(e) => setWidgets(e.target.checked ? null : [...company])}
            />{' '}
            Use company defaults
          </label>
          {widgets !== null && <WidgetFields value={widgets} onChange={setWidgets} />}
          <Button variant="secondary" busy={state.busy} onClick={save}>
            Save role dashboard
          </Button>
        </>
      )}
      {state.error && <MessageBar kind="error">{state.error}</MessageBar>}
      {state.saved && <MessageBar kind="success">Role dashboard saved.</MessageBar>}
    </Fieldset>
  );
}
