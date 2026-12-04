import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Button, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatDate } from '../lib/dates.js';
import { formatAmount } from '../lib/money.js';
import {
  LoadError,
  SELECT,
  accessState,
  financeCrumb,
  noRetryOn4xx,
  useFinanceAccess,
} from '../finance/common.jsx';
import {
  JOURNAL_FILTER_SOURCES,
  journalFiltersToParams,
  readJournalFilters,
  sourceLabel,
} from '../finance/helpers.js';

const PAGE_SIZE = 25;

/** Journals list (goal 19) with search, source and date filters kept in the page address. */
export function JournalsPage() {
  const { api } = useAuth();
  const access = useFinanceAccess();
  const [params, setParams] = useSearchParams();
  const filters = readJournalFilters(params);
  const [typed, setTyped] = useState(filters.search);
  const canView = access.can('finance.journal.view');
  const canPost = access.can('finance.journal.post');

  /** @param {Partial<import('../finance/helpers.js').JournalFilters>} change */
  const setFilters = (change) => {
    setParams(
      (prev) => journalFiltersToParams({ ...readJournalFilters(prev), page: 1, ...change }),
      {
        replace: true,
      },
    );
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      const value = typed.trim();
      if (value !== filters.search) setFilters({ search: value });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);

  const list = useQuery({
    queryKey: ['journals', filters],
    queryFn: () =>
      api.listJournals({
        search: filters.search,
        source: filters.source,
        from: filters.from,
        to: filters.to,
        page: filters.page,
        pageSize: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
    enabled: canView,
    retry: noRetryOn4xx,
  });

  const gate = accessState({ access, allowed: canView, title: 'Journals', what: 'journals' });
  if (gate) return gate;

  const rows = /** @type {any[]} */ (list.data?.data ?? []);
  const total = /** @type {number} */ (list.data?.page?.total ?? rows.length);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = Boolean(
    filters.search || filters.source !== 'all' || filters.from || filters.to,
  );

  return (
    <>
      <PageHeader
        title="Journals"
        breadcrumb={financeCrumb}
        actions={
          canPost && (
            <Link to="/finance/journals/new" className="font-bold">
              New journal
            </Link>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <TextField
          label="Search"
          type="search"
          className="mb-2 min-w-0 flex-1 basis-60"
          helper="Number or description."
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        <div className="mb-2 min-w-0 basis-48">
          <label htmlFor="journal-source" className="mb-1 block font-bold">
            Made by
          </label>
          <select
            id="journal-source"
            className={SELECT}
            value={filters.source}
            onChange={(e) => setFilters({ source: e.target.value })}
          >
            {JOURNAL_FILTER_SOURCES.map((s) => (
              <option key={s} value={s}>
                {s === 'all' ? 'All' : sourceLabel(s)}
              </option>
            ))}
          </select>
        </div>
        <TextField
          label="From"
          type="date"
          className="mb-2 basis-40"
          value={filters.from}
          onChange={(e) => setFilters({ from: e.target.value })}
        />
        <TextField
          label="To"
          type="date"
          className="mb-2 basis-40"
          value={filters.to}
          onChange={(e) => setFilters({ to: e.target.value })}
        />
      </div>

      {list.isError ? (
        <LoadError error={list.error} onRetry={() => list.refetch()} />
      ) : list.isPending ? (
        <p className="text-ink-secondary">Loading journals…</p>
      ) : rows.length === 0 ? (
        <div className="border border-line p-4">
          <p>
            {filtered
              ? 'No journals match these filters. Change or clear the filters.'
              : 'No journals yet. Posting an invoice makes one; you can also add a manual journal.'}
          </p>
        </div>
      ) : (
        <>
          <ul
            className="flex flex-col border-t border-line"
            aria-busy={list.isFetching || undefined}
          >
            {rows.map((j) => (
              <li
                key={j.id}
                className="grid grid-cols-1 gap-x-4 gap-y-1 border-b border-line py-3 sm:grid-cols-[2fr_1fr_1fr]"
              >
                <div className="min-w-0">
                  <Link to={`/finance/journals/${j.id}`} className="font-bold">
                    {j.number}
                  </Link>
                  <p className="break-words">{j.memo}</p>
                </div>
                <div className="min-w-0">
                  <p>{formatDate(j.date)}</p>
                  <p className="text-sm text-ink-secondary">
                    {sourceLabel(j.source)}
                    {j.status === 'reversed' ? ' · Reversed' : ''}
                  </p>
                </div>
                <p className="min-w-0 sm:text-end">
                  {j.currency} {formatAmount(j.total)}
                </p>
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
