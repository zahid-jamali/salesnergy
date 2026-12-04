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
  INVOICE_FILTER_STATUSES,
  docTotals,
  invoiceFiltersToParams,
  invoiceStatusLabel,
  readInvoiceFilters,
} from '../invoices/helpers.js';

const PAGE_SIZE = 25;

/**
 * Invoices list (goal 19) with search, status filter and paging kept in the page address.
 * Invoices are made from a sales order, so there is no "New" button here.
 */
export function InvoicesPage() {
  const { api } = useAuth();
  const access = useFinanceAccess();
  const [params, setParams] = useSearchParams();
  const filters = readInvoiceFilters(params);
  const [typed, setTyped] = useState(filters.search);
  const canView = access.can('finance.invoice.view');

  /** @param {Partial<import('../invoices/helpers.js').InvoiceFilters>} change */
  const setFilters = (change) => {
    setParams(
      (prev) => invoiceFiltersToParams({ ...readInvoiceFilters(prev), page: 1, ...change }),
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
  useEffect(() => {
    setTyped((t) => (t.trim() === filters.search ? t : filters.search));
  }, [filters.search]);

  const list = useQuery({
    queryKey: ['invoices', filters],
    queryFn: () =>
      api.listSalesInvoices({
        search: filters.search,
        status: filters.status === 'all' ? undefined : filters.status,
        page: filters.page,
        pageSize: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
    enabled: canView,
    retry: noRetryOn4xx,
  });

  const gate = accessState({ access, allowed: canView, title: 'Invoices', what: 'invoices' });
  if (gate) return gate;

  const rows = /** @type {any[]} */ (list.data?.data ?? []);
  const total = /** @type {number} */ (list.data?.page?.total ?? rows.length);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = Boolean(filters.search || filters.status !== 'all');

  return (
    <>
      <PageHeader title="Invoices" breadcrumb={financeCrumb} />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <TextField
          label="Search"
          type="search"
          className="mb-2 min-w-0 flex-1 basis-60"
          helper="Invoice number, order number or customer name."
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        <div className="mb-2 min-w-0 basis-48">
          <label htmlFor="invoice-status" className="mb-1 block font-bold">
            Status
          </label>
          <select
            id="invoice-status"
            className={SELECT}
            value={filters.status}
            onChange={(e) => setFilters({ status: e.target.value })}
          >
            {INVOICE_FILTER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s === 'all' ? 'All' : invoiceStatusLabel(s)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {list.isError ? (
        <LoadError error={list.error} onRetry={() => list.refetch()} />
      ) : list.isPending ? (
        <p className="text-ink-secondary">Loading invoices…</p>
      ) : rows.length === 0 ? (
        <div className="border border-line p-4">
          <p>
            {filtered
              ? 'No invoices match these filters. Change or clear the filters.'
              : 'No invoices yet. Open a confirmed sales order and choose "Make invoice".'}
          </p>
          {!filtered && (
            <Link to="/sales-orders?status=confirmed" className="mt-3 inline-block">
              Show confirmed orders
            </Link>
          )}
        </div>
      ) : (
        <>
          <ul
            className="flex flex-col border-t border-line"
            aria-busy={list.isFetching || undefined}
          >
            {rows.map((inv) => (
              <li
                key={inv.id}
                className="grid grid-cols-1 gap-x-4 gap-y-1 border-b border-line py-3 sm:grid-cols-[2fr_1fr_1fr]"
              >
                <div className="min-w-0">
                  <Link to={`/invoices/${inv.id}`} className="font-bold">
                    {inv.number || 'Draft invoice'}
                  </Link>
                  <p className="break-words">{inv.customerName}</p>
                  {inv.salesOrderNumber && (
                    <p className="text-sm text-ink-secondary">Order {inv.salesOrderNumber}</p>
                  )}
                </div>
                <div className="min-w-0">
                  <p>{invoiceStatusLabel(inv.status)}</p>
                  <p>
                    {inv.currency} {formatAmount(docTotals(inv).total)}
                  </p>
                </div>
                <div className="min-w-0 text-sm text-ink-secondary">
                  {inv.invoiceDate && <p>Dated {formatDate(inv.invoiceDate)}</p>}
                  {inv.dueDate && <p>Due {formatDate(inv.dueDate)}</p>}
                </div>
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
