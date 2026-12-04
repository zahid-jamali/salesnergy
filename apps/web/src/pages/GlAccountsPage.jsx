import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ACCOUNT_TYPES, createGlAccountSchema } from '@salesnergy/shared';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { apiFieldErrors, zodFieldErrors } from '../customers/common.jsx';
import {
  LoadError,
  SELECT,
  accessState,
  financeCrumb,
  noRetryOn4xx,
  useFinanceAccess,
} from '../finance/common.jsx';
import { accountChanges, accountTypeLabel, groupAccounts } from '../finance/helpers.js';

/**
 * One account form, for adding or editing. System accounts only let the name change.
 * @param {{ account?: any, busy: boolean, serverErrors: Record<string, string>, onSave: (data: any) => void, onCancel: () => void }} p
 */
function AccountForm({ account, busy, serverErrors, onSave, onCancel }) {
  const [form, setForm] = useState({
    code: account?.code ?? '',
    name: account?.name ?? '',
    type: account?.type ?? 'expense',
  });
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const locked = Boolean(account?.isSystem);
  const shown = { ...serverErrors, ...errors };

  return (
    <form
      className="mb-6 flex flex-col gap-4 border border-line p-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (account) {
          const change = accountChanges(account, form);
          if (!change) {
            setErrors({ name: 'Nothing has changed.' });
            return;
          }
          setErrors({});
          onSave(change);
          return;
        }
        const check = createGlAccountSchema.safeParse({ ...form, parentId: null });
        if (!check.success) {
          setErrors(zodFieldErrors(check));
          return;
        }
        setErrors({});
        onSave(check.data);
      }}
    >
      <h2 className="text-lg font-bold">
        {account ? `Change account ${account.code}` : 'Add an account'}
      </h2>
      {locked && (
        <p className="text-ink-secondary">
          This account is used by the system, so only its name can change.
        </p>
      )}
      <TextField
        label="Code"
        required
        disabled={locked}
        helper="A short number, for example 6100."
        value={form.code}
        onChange={(e) => setForm({ ...form, code: e.target.value })}
        error={shown.code}
      />
      <TextField
        label="Name"
        required
        value={form.name}
        onChange={(e) => setForm({ ...form, name: e.target.value })}
        error={shown.name}
      />
      <div>
        <label htmlFor="account-type" className="mb-1 block font-bold">
          Type
        </label>
        <select
          id="account-type"
          className={SELECT}
          disabled={locked}
          value={form.type}
          onChange={(e) => setForm({ ...form, type: e.target.value })}
        >
          {ACCOUNT_TYPES.map((t) => (
            <option key={t} value={t}>
              {accountTypeLabel(t)}
            </option>
          ))}
        </select>
        {shown.type && <p className="mt-1 text-sm font-bold text-error">{shown.type}</p>}
      </div>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyText="Saving…">
          {account ? 'Save account' : 'Add account'}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
          Back
        </Button>
      </div>
    </form>
  );
}

/** Chart of accounts (goal 19): grouped by type, add, edit and switch accounts on or off. */
export function GlAccountsPage() {
  const { api } = useAuth();
  const queryClient = useQueryClient();
  const access = useFinanceAccess();
  const canView = access.can('finance.account.view');
  const canManage = access.can('finance.account.manage');
  const [editing, setEditing] = useState(/** @type {null | 'new' | string} */ (null));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [fieldErrors, setFieldErrors] = useState(/** @type {Record<string, string>} */ ({}));

  const list = useQuery({
    queryKey: ['gl-accounts', 'all'],
    queryFn: () =>
      api.listGlAccounts({ includeInactive: 'true' }).then((/** @type {any} */ r) => r.data ?? []),
    enabled: canView,
    retry: noRetryOn4xx,
  });

  const gate = accessState({
    access,
    allowed: canView,
    title: 'Chart of accounts',
    what: 'the chart of accounts',
  });
  if (gate) return gate;

  /** @param {() => Promise<unknown>} call @param {string} done */
  async function run(call, done) {
    setBusy(true);
    setProblem('');
    setNotice('');
    setFieldErrors({});
    try {
      await call();
      setEditing(null);
      setNotice(done);
      queryClient.invalidateQueries({ queryKey: ['gl-accounts'] });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        setEditing(null);
        setProblem('Someone else changed this account. It has been reloaded; try again.');
        queryClient.invalidateQueries({ queryKey: ['gl-accounts'] });
      } else {
        setFieldErrors(apiFieldErrors(err));
        setProblem(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  }

  const accounts = /** @type {any[]} */ (list.data ?? []);
  const current = editing && editing !== 'new' ? accounts.find((a) => a.id === editing) : null;

  return (
    <>
      <PageHeader
        title="Chart of accounts"
        breadcrumb={financeCrumb}
        actions={
          canManage &&
          editing === null && <Button onClick={() => setEditing('new')}>Add account</Button>
        }
      />
      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem}
        </MessageBar>
      )}
      {notice && (
        <MessageBar kind="success" className="mb-4">
          {notice}
        </MessageBar>
      )}
      {editing === 'new' && (
        <AccountForm
          busy={busy}
          serverErrors={fieldErrors}
          onCancel={() => setEditing(null)}
          onSave={(data) => run(() => api.createGlAccount(data), `Account ${data.code} is added.`)}
        />
      )}
      {current && (
        <AccountForm
          key={current.id}
          account={current}
          busy={busy}
          serverErrors={fieldErrors}
          onCancel={() => setEditing(null)}
          onSave={(data) =>
            run(() => api.updateGlAccount(current.id, data), `Account ${current.code} is saved.`)
          }
        />
      )}

      {list.isError ? (
        <LoadError error={list.error} onRetry={() => list.refetch()} />
      ) : list.isPending ? (
        <p className="text-ink-secondary">Loading accounts…</p>
      ) : accounts.length === 0 ? (
        <div className="border border-line p-4">
          <p>No accounts yet. {canManage ? 'Choose "Add account" to start.' : ''}</p>
        </div>
      ) : (
        groupAccounts(accounts).map((g) => (
          <section key={g.type} className="mb-6" aria-labelledby={`type-${g.type}`}>
            <h2 id={`type-${g.type}`} className="mb-2 text-xl font-bold">
              {g.label}
            </h2>
            <ul className="flex flex-col border-t border-line">
              {g.accounts.map((a) => (
                <li
                  key={a.id}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line py-2"
                >
                  <div className="min-w-0 flex-1 basis-60">
                    <p className="break-words">
                      <span className="font-bold">{a.code}</span> {a.name}
                    </p>
                    <p className="text-sm text-ink-secondary">
                      {a.isSystem ? 'Used by the system · ' : ''}
                      {a.isActive ? 'In use' : 'Not in use'}
                    </p>
                  </div>
                  {canManage && editing === null && (
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={() => setEditing(a.id)} disabled={busy}>
                        Change
                      </Button>
                      {!a.isSystem && (
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            run(
                              () =>
                                api.updateGlAccount(a.id, {
                                  version: a.version,
                                  isActive: !a.isActive,
                                }),
                              a.isActive
                                ? `Account ${a.code} is no longer in use.`
                                : `Account ${a.code} is in use again.`,
                            )
                          }
                        >
                          {a.isActive ? 'Stop using' : 'Use again'}
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </>
  );
}
