// Small pieces shared by the finance screens (goal 19).
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { SELECT, useCrmAccess } from '../customers/common.jsx';
import { accountLabel, groupAccounts } from './helpers.js';

export { SELECT };

export const CELL = 'border border-line p-2';

/** Do not retry answers the server meant (4xx). */
export const noRetryOn4xx = (/** @type {number} */ count, /** @type {unknown} */ err) =>
  !(err instanceof ApiError && err.status < 500) && count < 2;

/** Link back to the finance hub, for page breadcrumbs. */
export const financeCrumb = <Link to="/finance">Finance</Link>;

/**
 * What the signed-in user may do (only decides which controls to show; the server checks again).
 */
export const useFinanceAccess = useCrmAccess;

/**
 * Loading, error and "no access" states for a finance page. Returns null when the page may show.
 * @param {{ access: ReturnType<typeof useCrmAccess>, allowed: boolean, title: string, what: string, breadcrumb?: import('react').ReactNode }} p
 */
export function accessState({ access, allowed, title, what, breadcrumb = financeCrumb }) {
  if (access.isPending) return <p className="text-ink-secondary">Loading…</p>;
  if (access.isError || !allowed) {
    return (
      <>
        <PageHeader title={title} breadcrumb={breadcrumb} />
        <MessageBar kind={access.isError ? 'error' : 'info'}>
          {access.isError ? errorMessage(access.error) : `You do not have access to ${what}.`}
        </MessageBar>
      </>
    );
  }
  return null;
}

/**
 * An error box with "Try again".
 * @param {{ error: unknown, onRetry: () => void, className?: string }} p
 */
export function LoadError({ error, onRetry, className = '' }) {
  return (
    <MessageBar kind="error" className={className}>
      {errorMessage(error)}{' '}
      <Button variant="link" onClick={onRetry}>
        Try again
      </Button>
    </MessageBar>
  );
}

/** Active accounts for pickers (cached). @param {boolean} enabled */
export function useAccountChoices(enabled) {
  const { api, user } = useAuth();
  return useQuery({
    queryKey: ['gl-accounts', user?.id, 'active'],
    queryFn: () => api.listGlAccounts().then((/** @type {any} */ r) => r.data ?? []),
    enabled,
    staleTime: 60 * 1000,
    retry: noRetryOn4xx,
  });
}

/**
 * Account picker grouped by type.
 * @param {{ id?: string, value: string, onChange: (id: string) => void, accounts: any[], label?: string, ariaLabel?: string, required?: boolean, placeholder?: string }} p
 */
export function AccountSelect({
  id,
  value,
  onChange,
  accounts,
  ariaLabel,
  required = false,
  placeholder = 'Choose an account',
}) {
  return (
    <select
      id={id}
      aria-label={ariaLabel}
      required={required}
      className={SELECT}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{placeholder}</option>
      {groupAccounts(accounts).map((g) => (
        <optgroup key={g.type} label={g.label}>
          {g.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {accountLabel(a)}
              {a.isActive === false ? ' (not in use)' : ''}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

/**
 * Asks "Are you sure?" in the page (no pop-up), with one clear action.
 * @param {{ title: string, children: import('react').ReactNode, confirmText: string, busy?: boolean, danger?: boolean, onConfirm: () => void, onCancel: () => void }} p
 */
export function ConfirmBox({
  title,
  children,
  confirmText,
  busy = false,
  danger = false,
  onConfirm,
  onCancel,
}) {
  return (
    <section className="mb-6 border border-line p-4" aria-label={title}>
      <h2 className="mb-2 text-lg font-bold">{title}</h2>
      <div className="mb-4">{children}</div>
      <div className="flex flex-wrap gap-3">
        <Button
          variant={danger ? 'danger' : 'primary'}
          busy={busy}
          busyText="Working…"
          onClick={onConfirm}
        >
          {confirmText}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={busy}>
          Back
        </Button>
      </div>
    </section>
  );
}
