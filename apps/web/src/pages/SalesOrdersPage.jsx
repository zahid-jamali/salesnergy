import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { formatDate } from '../lib/dates.js';
import { formatAmount } from '../lib/money.js';
import { SELECT, useCrmAccess } from '../customers/common.jsx';
import { useOrderWords } from '../sales-orders/words.js';
import {
  LIST_STATUSES,
  dayOf,
  filterLabel,
  listFiltersToParams,
  readListFilters,
  statusLabel,
} from '../sales-orders/helpers.js';

const PAGE_SIZE = 25;

/**
 * Sales orders list with search, status filter and paging (filters kept in the page address).
 * Orders are made from an accepted quotation, so there is no "New" button here.
 * Contract: docs/planning/goal-16-plan.md.
 */
export function SalesOrdersPage() {
  const { api } = useAuth();
  const words = useOrderWords();
  const access = useCrmAccess();
  const [params, setParams] = useSearchParams();
  const filters = readListFilters(params);
  const [typed, setTyped] = useState(filters.search);

  const canView = access.can('sales.order.view');

  /** @param {Partial<import('../sales-orders/helpers.js').OrderFilters>} change */
  const setFilters = (change) => {
    setParams((prev) => listFiltersToParams({ ...readListFilters(prev), page: 1, ...change }), {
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
    queryKey: ['sales-orders', filters],
    queryFn: () =>
      api.listSalesOrders({
        search: filters.search,
        status: filters.status === 'all' ? undefined : filters.status,
        page: filters.page,
        pageSize: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
    enabled: canView,
  });

  if (access.isPending) return <p className="text-ink-secondary">Loading…</p>;
  if (access.isError) {
    return (
      <>
        <PageHeader title={words.orders} />
        <MessageBar kind="error">{errorMessage(access.error)}</MessageBar>
      </>
    );
  }
  if (!canView) {
    return (
      <>
        <PageHeader title={words.orders} />
        <MessageBar kind="info">You do not have access to {words.ordersLc}.</MessageBar>
      </>
    );
  }

  const rows = /** @type {any[]} */ (list.data?.data ?? []);
  const total = /** @type {number} */ (list.data?.page?.total ?? rows.length);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const first = total === 0 ? 0 : (filters.page - 1) * PAGE_SIZE + 1;
  const last = Math.min(filters.page * PAGE_SIZE, total);
  const filtered = Boolean(filters.search || filters.status !== 'all');

  return (
    <>
      <PageHeader title={words.orders} />

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <TextField
          label="Search"
          type="search"
          className="mb-6 min-w-0 flex-1 basis-60"
          helper={`Number, ${words.quotation.toLowerCase()} number, ${words.deal.toLowerCase()} title or ${words.customer.toLowerCase()} name.`}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        <div className="mb-6 min-w-0 basis-64">
          <label htmlFor="order-status" className="mb-1 block font-bold">
            Status
          </label>
          <select
            id="order-status"
            className={SELECT}
            value={filters.status}
            onChange={(e) => setFilters({ status: e.target.value })}
          >
            {LIST_STATUSES.map((s) => (
              <option key={s} value={s}>
                {filterLabel(s)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {list.isError ? (
        <MessageBar kind="error">
          {errorMessage(list.error)}{' '}
          <Button variant="link" onClick={() => list.refetch()}>
            Try again
          </Button>
        </MessageBar>
      ) : list.isPending ? (
        <p className="text-ink-secondary">Loading {words.ordersLc}…</p>
      ) : rows.length === 0 ? (
        <div className="border border-line p-4">
          <p>
            {filtered
              ? `No ${words.ordersLc} match these filters. Change or clear the filters.`
              : `No ${words.ordersLc} yet. Open an accepted ${words.quotation.toLowerCase()} and choose "Make ${words.orderLc}".`}
          </p>
          {!filtered && (
            <Link to="/quotations?status=accepted" className="mt-3 inline-block">
              Show accepted {words.quotation.toLowerCase()}s
            </Link>
          )}
        </div>
      ) : (
        <>
          <ul
            className="flex flex-col border-t border-line"
            aria-busy={list.isFetching || undefined}
          >
            {rows.map((o) => (
              <li
                key={o.id}
                className="grid grid-cols-1 gap-x-4 gap-y-1 border-b border-line py-3 sm:grid-cols-[2fr_1fr_1fr]"
              >
                <div className="min-w-0">
                  <Link to={`/sales-orders/${o.id}`} className="break-words font-bold">
                    {o.number}
                  </Link>
                  <p className="break-words">{o.customerName}</p>
                  {o.dealTitle && <p className="break-words text-ink-secondary">{o.dealTitle}</p>}
                </div>
                <div className="min-w-0">
                  <p>
                    <span className="sr-only">Status: </span>
                    {statusLabel(o.status)}
                  </p>
                  <p className="break-words">
                    {o.currency} {formatAmount(o.totals?.grandTotal ?? o.grandTotal)}
                  </p>
                </div>
                <div className="min-w-0 text-sm text-ink-secondary">
                  {o.ownerName && <p className="break-words">Owner: {o.ownerName}</p>}
                  {o.confirmedAt ? (
                    <p>Confirmed {formatDate(dayOf(o.confirmedAt))}</p>
                  ) : (
                    o.createdAt && <p>Made {formatDate(dayOf(o.createdAt))}</p>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <nav aria-label="Pages" className="mt-4 flex flex-wrap items-center gap-3">
            <p className="text-ink-secondary">
              Showing {first} to {last} of {total}
            </p>
            {pages > 1 && (
              <div className="ms-auto flex gap-2">
                <Button
                  variant="secondary"
                  disabled={filters.page <= 1 || list.isFetching}
                  onClick={() => setFilters({ page: filters.page - 1 })}
                >
                  Previous
                </Button>
                <span className="self-center">
                  Page {filters.page} of {pages}
                </span>
                <Button
                  variant="secondary"
                  disabled={filters.page >= pages || list.isFetching}
                  onClick={() => setFilters({ page: filters.page + 1 })}
                >
                  Next
                </Button>
              </div>
            )}
          </nav>
        </>
      )}
    </>
  );
}
