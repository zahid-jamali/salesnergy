// Shared pieces for the goal 20 screens (receipts, bills, vendor payments, expenses).
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import {
  LoadError,
  SELECT,
  accessState,
  financeCrumb,
  noRetryOn4xx,
  useFinanceAccess,
} from '../finance/common.jsx';
import {
  docFiltersToParams,
  docStatusLabel,
  moneyAccountLabel,
  moneyKindLabel,
  paymentErrorText,
  readDocFilters,
  statusTone,
} from './helpers.js';

export const INPUT = 'min-h-[44px] w-full border border-line bg-page px-2 text-base';
export const AMOUNT_INPUT = `${INPUT} text-end`;
const PAGE_SIZE = 25;

/** @param {{ status: string }} p */
export function StatusBadge({ status }) {
  const tone = statusTone(status);
  const cls =
    tone === 'bad'
      ? 'border-error text-error'
      : tone === 'draft'
        ? 'border-ink'
        : 'border-success text-success';
  return <span className={`border px-2 py-0.5 font-bold ${cls}`}>{docStatusLabel(status)}</span>;
}

/** Money accounts with balances (cached). @param {boolean} enabled */
export function useMoneyAccounts(enabled) {
  const { api, user } = useAuth();
  return useQuery({
    queryKey: ['money-accounts', user?.id],
    queryFn: () => api.listMoneyAccounts().then((/** @type {any} */ r) => r.data ?? []),
    enabled,
    staleTime: 30 * 1000,
    retry: noRetryOn4xx,
  });
}

/**
 * Money account picker; shows the kind and balance so people can see what is there.
 * @param {{ id: string, label: string, value: string, onChange: (id: string) => void, accounts: any[], error?: string, helper?: string }} p
 */
export function MoneyAccountSelect({ id, label, value, onChange, accounts, error, helper }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block font-bold">
        {label}
        <span aria-hidden="true" className="ms-1">
          *
        </span>
      </label>
      <select
        id={id}
        required
        className={SELECT}
        value={value}
        aria-invalid={error ? true : undefined}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Choose an account</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {moneyAccountLabel(a)} ({moneyKindLabel(a.kind)})
          </option>
        ))}
      </select>
      {helper && !error && <p className="mt-1 text-sm text-ink-secondary">{helper}</p>}
      {error && <p className="mt-1 text-sm font-bold text-error">{error}</p>}
    </div>
  );
}

/**
 * Search customers or vendors as you type and pick one.
 * @param {{ label: string, party: { id: string, name: string } | null, onPick: (p: { id: string, name: string } | null) => void, search: (q: string) => Promise<any>, queryKey: string, error?: string, locked?: boolean }} props
 */
export function PartyPicker({ label, party, onPick, search: searchFn, queryKey, error, locked }) {
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const results = useQuery({
    queryKey: [queryKey, { search, pick: true }],
    queryFn: () => searchFn(search),
    enabled: !party && search.length >= 2,
  });
  const found = /** @type {any[]} */ (results.data?.data ?? []);

  if (party) {
    return (
      <div>
        <p className="mb-1 font-bold">{label}</p>
        <div className="flex flex-wrap items-center gap-3">
          <span className="break-words">{party.name}</span>
          {!locked && (
            <Button variant="link" onClick={() => onPick(null)}>
              Change
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div>
      <TextField
        label={label}
        required
        type="search"
        autoComplete="off"
        helper={`Type at least 2 letters of the ${label.toLowerCase()} name, then pick one.`}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        error={error}
      />
      {search.length >= 2 && (
        <div className="mt-2" aria-live="polite">
          {results.isPending && <p className="text-ink-secondary">Searching…</p>}
          {results.isError && <p className="text-error">{errorMessage(results.error)}</p>}
          {results.isSuccess && found.length === 0 && (
            <p className="text-ink-secondary">Nothing found for "{search}".</p>
          )}
          {found.length > 0 && (
            <ul className="flex flex-col border-t border-line">
              {found.map((c) => (
                <li key={c.id} className="border-b border-line">
                  <button
                    type="button"
                    className="min-h-[44px] w-full px-2 py-2 text-start hover:bg-table-header"
                    onClick={() => onPick({ id: c.id, name: c.name })}
                  >
                    <span className="block break-words font-bold">{c.name}</span>
                    {c.city && <span className="block text-sm text-ink-secondary">{c.city}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Asks for a reason (void, bounce) in the page, with one clear action.
 * @param {{ title: string, children: import('react').ReactNode, confirmText: string, busy: boolean, onConfirm: (reason: string) => void, onCancel: () => void }} p
 */
export function ReasonBox({ title, children, confirmText, busy, onConfirm, onCancel }) {
  const [reason, setReason] = useState('');
  const ok = reason.trim().length >= 3;
  return (
    <section className="mb-6 border border-line p-4" aria-label={title}>
      <h2 className="mb-2 text-lg font-bold">{title}</h2>
      <div className="mb-3">{children}</div>
      <TextField
        label="Reason"
        required
        className="mb-4"
        helper="At least 3 letters. It is kept in the history."
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <div className="flex flex-wrap gap-3">
        <Button
          variant="danger"
          busy={busy}
          busyText="Working…"
          disabled={!ok}
          onClick={() => onConfirm(reason.trim())}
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

/** @param {{ items: [string, import('react').ReactNode][] }} p */
export function DetailList({ items }) {
  return (
    <dl className="mb-6 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="font-bold">{label}</dt>
          <dd className="break-words text-ink-secondary">{value || 'Not set'}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Totals box. @param {{ rows: [string, string, boolean?][], live?: boolean }} p */
export function TotalsBox({ rows, live = false }) {
  return (
    <dl
      className="mb-4 ms-auto grid w-full max-w-sm grid-cols-2 gap-x-4 gap-y-1 border border-line p-3"
      aria-live={live ? 'polite' : undefined}
    >
      {rows.map(([label, value, strong]) => (
        <div key={label} className="contents">
          <dt className={strong ? 'font-bold' : ''}>{label}</dt>
          <dd className={`text-end ${strong ? 'font-bold' : ''}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A list page with search, status filter and paging kept in the page address.
 * @param {{
 *   title: string, what: string, viewKey: string, newKey?: string, newTo?: string, newText?: string,
 *   queryKey: string, statuses: readonly string[], searchHelp: string, emptyText: string,
 *   load: (q: Record<string, string | number | undefined>) => Promise<any>,
 *   renderRow: (row: any) => import('react').ReactNode,
 * }} p
 */
export function DocListPage({
  title,
  what,
  viewKey,
  newKey,
  newTo,
  newText,
  queryKey,
  statuses,
  searchHelp,
  emptyText,
  load,
  renderRow,
}) {
  const access = useFinanceAccess();
  const [params, setParams] = useSearchParams();
  const all = ['all', ...statuses];
  const filters = readDocFilters(params, all);
  const [typed, setTyped] = useState(filters.search);
  const canView = access.can(viewKey);
  const canNew = Boolean(newKey && newTo && access.can(newKey));

  /** @param {Partial<import('./helpers.js').DocFilters>} change */
  const setFilters = (change) => {
    setParams((prev) => docFiltersToParams({ ...readDocFilters(prev, all), page: 1, ...change }), {
      replace: true,
    });
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      const value = typed.trim();
      if (value !== filters.search) setFilters({ search: value });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);
  useEffect(() => {
    setTyped((t) => (t.trim() === filters.search ? t : filters.search));
  }, [filters.search]);

  const list = useQuery({
    queryKey: [queryKey, filters],
    queryFn: () =>
      load({
        search: filters.search || undefined,
        status: filters.status === 'all' ? undefined : filters.status,
        page: filters.page,
        pageSize: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
    enabled: canView,
    retry: noRetryOn4xx,
  });

  const gate = accessState({ access, allowed: canView, title, what });
  if (gate) return gate;

  const rows = /** @type {any[]} */ (list.data?.data ?? []);
  const total = /** @type {number} */ (list.data?.page?.total ?? rows.length);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = Boolean(filters.search || filters.status !== 'all');
  const statusId = `${queryKey}-status`;

  return (
    <>
      <PageHeader title={title} breadcrumb={financeCrumb} />
      {canNew && (
        <Link to={/** @type {string} */ (newTo)} className="mb-4 inline-block font-bold">
          {newText}
        </Link>
      )}
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <TextField
          label="Search"
          type="search"
          className="mb-2 min-w-0 flex-1 basis-60"
          helper={searchHelp}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        <div className="mb-2 min-w-0 basis-48">
          <label htmlFor={statusId} className="mb-1 block font-bold">
            Status
          </label>
          <select
            id={statusId}
            className={SELECT}
            value={filters.status}
            onChange={(e) => setFilters({ status: e.target.value })}
          >
            {all.map((s) => (
              <option key={s} value={s}>
                {s === 'all' ? 'All' : docStatusLabel(s)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {list.isError ? (
        <LoadError error={list.error} onRetry={() => list.refetch()} />
      ) : list.isPending ? (
        <p className="text-ink-secondary">Loading…</p>
      ) : rows.length === 0 ? (
        <div className="border border-line p-4">
          <p>
            {filtered ? 'Nothing matches these filters. Change or clear the filters.' : emptyText}
          </p>
        </div>
      ) : (
        <>
          <ul
            className="flex flex-col border-t border-line"
            aria-busy={list.isFetching || undefined}
          >
            {rows.map((row) => (
              <li
                key={row.id}
                className="grid grid-cols-1 gap-x-4 gap-y-1 border-b border-line py-3 sm:grid-cols-[2fr_1fr_1fr]"
              >
                {renderRow(row)}
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <nav aria-label="Pages" className="mt-4 flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                disabled={filters.page <= 1 || list.isFetching}
                onClick={() => setFilters({ page: filters.page - 1 })}
              >
                Previous
              </Button>
              <span>
                Page {filters.page} of {pages}
              </span>
              <Button
                variant="secondary"
                disabled={filters.page >= pages || list.isFetching}
                onClick={() => setFilters({ page: filters.page + 1 })}
              >
                Next
              </Button>
            </nav>
          )}
        </>
      )}
    </>
  );
}

/**
 * Loading / not found / error states for a detail page. Returns null when the record is ready.
 * @param {{ query: any, title: string, crumb: import('react').ReactNode, what: string }} p
 */
export function detailState({ query, title, crumb, what }) {
  if (query.isPending) return <p className="text-ink-secondary">Loading…</p>;
  if (query.isError) {
    const notFound = query.error?.status === 404;
    return (
      <>
        <PageHeader title={notFound ? `${title} not found` : title} breadcrumb={crumb} />
        <MessageBar kind={notFound ? 'info' : 'error'} className="mb-4">
          {notFound ? `This ${what} does not exist.` : errorMessage(query.error)}
        </MessageBar>
        {!notFound && (
          <Button variant="secondary" onClick={() => query.refetch()}>
            Try again
          </Button>
        )}
      </>
    );
  }
  return null;
}

/**
 * Runs one action on a detail page: busy flag, plain error text, success notice, refresh after.
 * @param {{ refetch: () => Promise<unknown>, invalidate: string[] }} p
 */
export function useDocRunner({ refetch, invalidate }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const reset = () => {
    setProblem('');
    setNotice('');
  };
  /** @param {() => Promise<unknown>} call @param {string} done @param {() => void} [after] */
  async function run(call, done, after) {
    setBusy(true);
    reset();
    try {
      await call();
      after?.();
      for (const key of invalidate) queryClient.invalidateQueries({ queryKey: [key] });
      queryClient.invalidateQueries({ queryKey: ['journals'] });
      queryClient.invalidateQueries({ queryKey: ['money-accounts'] });
      await refetch();
      setNotice(done);
    } catch (err) {
      const code = /** @type {any} */ (err)?.code;
      if (code === 'VERSION_CONFLICT' || code === 'CONFLICT') {
        after?.();
        await refetch();
      }
      setProblem(paymentErrorText(err));
    } finally {
      setBusy(false);
    }
  }
  return { busy, problem, notice, run, reset };
}

/** Error and success bars for a page. @param {{ problem: string, notice?: string }} p */
export function Bars({ problem, notice }) {
  return (
    <>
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
    </>
  );
}
