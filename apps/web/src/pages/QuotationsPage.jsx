import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { formatDate } from '../lib/dates.js';
import { formatAmount } from '../lib/money.js';
import { SELECT, useCrmAccess } from '../customers/common.jsx';
import { DealPicker, useQuotationWords } from '../quotations/common.jsx';
import {
  LIST_STATUSES,
  listFiltersToParams,
  readListFilters,
  rowStatus,
  statusLabel,
  todayText,
} from '../quotations/helpers.js';

const PAGE_SIZE = 25;

/**
 * Quotations list with search, status filter and paging (filters kept in the page address), plus
 * "New quotation": pick an open deal, make the quotation, go to its editor. `?dealId=` opens the
 * new-quotation panel with that deal already picked. Contract: goal-15-plan.md.
 */
export function QuotationsPage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const words = useQuotationWords();
  const access = useCrmAccess();
  const [params, setParams] = useSearchParams();
  const filters = readListFilters(params);
  const dealIdParam = params.get('dealId') ?? '';
  const [typed, setTyped] = useState(filters.search);
  const [adding, setAdding] = useState(Boolean(dealIdParam));
  const [deal, setDeal] = useState(/** @type {any | null} */ (null));
  const [problem, setProblem] = useState('');

  const canView = access.can('sales.quotation.view');
  const canManage = access.can('sales.quotation.manage');

  /** @param {Partial<import('../quotations/helpers.js').QuotationFilters>} change */
  const setFilters = (change) => {
    setParams(
      (prev) => listFiltersToParams({ ...readListFilters(prev), page: 1, ...change }, prev),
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

  // A link from the deal page: open the panel with that deal picked.
  const linkedDeal = useQuery({
    queryKey: ['deal', dealIdParam],
    queryFn: () => api.getDeal(dealIdParam).then((/** @type {any} */ r) => r.data),
    enabled: Boolean(dealIdParam) && canManage,
    retry: false,
  });
  useEffect(() => {
    if (dealIdParam) setAdding(true);
  }, [dealIdParam]);
  useEffect(() => {
    if (linkedDeal.data && !deal) setDeal(linkedDeal.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedDeal.data]);

  const list = useQuery({
    queryKey: ['quotations', filters],
    queryFn: () =>
      api.listQuotations({
        search: filters.search,
        status: filters.status === 'all' ? undefined : filters.status,
        page: filters.page,
        pageSize: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
    enabled: canView,
  });

  const create = useMutation({
    mutationFn: (/** @type {string} */ dealId) => api.createQuotation({ dealId }),
    onSuccess: (/** @type {any} */ r) => {
      queryClient.invalidateQueries({ queryKey: ['quotations'] });
      const q = r.data ?? r;
      navigate(`/quotations/${q.id}/edit`, {
        state: { notice: `${words.quotation} ${q.number ?? ''} is made. Add the items below.` },
      });
    },
    onError: (err) => setProblem(errorMessage(err)),
  });

  const closeAdd = () => {
    setAdding(false);
    setDeal(null);
    setProblem('');
    if (dealIdParam) {
      setParams((prev) => listFiltersToParams(readListFilters(prev)), { replace: true });
    }
  };

  if (access.isPending) return <p className="text-ink-secondary">Loading…</p>;
  if (access.isError) {
    return (
      <>
        <PageHeader title={words.quotations} />
        <MessageBar kind="error">{errorMessage(access.error)}</MessageBar>
      </>
    );
  }
  if (!canView) {
    return (
      <>
        <PageHeader title={words.quotations} />
        <MessageBar kind="info">You do not have access to {words.quotationsLc}.</MessageBar>
      </>
    );
  }

  const rows = /** @type {any[]} */ (list.data?.data ?? []);
  const total = /** @type {number} */ (list.data?.page?.total ?? rows.length);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const first = total === 0 ? 0 : (filters.page - 1) * PAGE_SIZE + 1;
  const last = Math.min(filters.page * PAGE_SIZE, total);
  const filtered = Boolean(filters.search || filters.status !== 'all');
  const today = todayText();

  return (
    <>
      <PageHeader
        title={words.quotations}
        actions={
          canManage && !adding ? (
            <Button onClick={() => setAdding(true)}>New {words.quotationLc}</Button>
          ) : null
        }
      />

      {canManage && adding && (
        <section className="mb-6 border border-line p-4" aria-labelledby="new-quotation-title">
          <h2 id="new-quotation-title" className="mb-1 text-xl font-bold">
            New {words.quotationLc}
          </h2>
          <p className="mb-3 text-ink-secondary">
            A {words.quotationLc} belongs to an open {words.dealLc}. Pick the {words.dealLc} first.
          </p>
          {linkedDeal.isError && !deal && (
            <MessageBar kind="warning" className="mb-3">
              That {words.dealLc} could not be opened. Find it below.
            </MessageBar>
          )}
          {linkedDeal.isFetching && !deal ? (
            <p className="text-ink-secondary">Loading…</p>
          ) : (
            <DealPicker dealWord={words.deal} selected={deal} onSelect={setDeal} />
          )}
          {deal && deal.status && deal.status !== 'open' && (
            <MessageBar kind="warning" className="mt-3">
              This {words.dealLc} is closed. Pick an open {words.dealLc}.
            </MessageBar>
          )}
          {problem && (
            <MessageBar kind="error" className="mt-3">
              {problem}
            </MessageBar>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              disabled={!deal || (deal.status && deal.status !== 'open')}
              busy={create.isPending}
              busyText="Making…"
              onClick={() => {
                setProblem('');
                if (deal) create.mutate(deal.id);
              }}
            >
              Make {words.quotationLc}
            </Button>
            <Button variant="secondary" onClick={closeAdd}>
              Cancel
            </Button>
          </div>
        </section>
      )}

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <TextField
          label="Search"
          type="search"
          className="mb-6 min-w-0 flex-1 basis-60"
          helper={`Number, ${words.dealLc} title or ${words.customer.toLowerCase()} name.`}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        <div className="mb-6 min-w-0 basis-48">
          <label htmlFor="quotation-status" className="mb-1 block font-bold">
            Status
          </label>
          <select
            id="quotation-status"
            className={SELECT}
            value={filters.status}
            onChange={(e) => setFilters({ status: e.target.value })}
          >
            {LIST_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s === 'all' ? 'All' : statusLabel(s)}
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
        <p className="text-ink-secondary">Loading {words.quotationsLc}…</p>
      ) : rows.length === 0 ? (
        <div className="border border-line p-4">
          <p>
            {filtered
              ? `No ${words.quotationsLc} match these filters. Change or clear the filters.`
              : `No ${words.quotationsLc} yet.${canManage ? ` Make your first ${words.quotationLc}.` : ''}`}
          </p>
          {canManage && !filtered && !adding && (
            <Button className="mt-3" onClick={() => setAdding(true)}>
              New {words.quotationLc}
            </Button>
          )}
        </div>
      ) : (
        <>
          <ul
            className="flex flex-col border-t border-line"
            aria-busy={list.isFetching || undefined}
          >
            {rows.map((q) => (
              <li
                key={q.id}
                className="grid grid-cols-1 gap-x-4 gap-y-1 border-b border-line py-3 sm:grid-cols-[2fr_1fr_1fr]"
              >
                <div className="min-w-0">
                  <Link to={`/quotations/${q.id}`} className="break-words font-bold">
                    {q.number}
                  </Link>
                  <p className="break-words">{q.dealTitle}</p>
                  <p className="break-words text-ink-secondary">{q.customerName}</p>
                </div>
                <div className="min-w-0">
                  <p>
                    <span className="sr-only">Status: </span>
                    {statusLabel(rowStatus(q, today))}
                  </p>
                  <p className="break-words">
                    {q.currency} {formatAmount(q.grandTotal)}
                  </p>
                </div>
                <div className="min-w-0 text-sm text-ink-secondary">
                  <p>{q.validUntil ? `Valid until ${formatDate(q.validUntil)}` : 'No end date'}</p>
                  {q.ownerName && <p className="break-words">Owner: {q.ownerName}</p>}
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
