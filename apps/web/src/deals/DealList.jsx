// List view: stacked rows with paging. Filters live in the page address (DealsPage owns them).
import { Link } from 'react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Button, MessageBar } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { formatDate } from '../lib/dates.js';
import { formatDealValue } from './helpers.js';

export const LIST_PAGE_SIZE = 25;

const STATUS_WORDS = { open: 'Open', won: 'Won', lost: 'Lost' };

/**
 * @param {{
 *   filters: import('./helpers.js').DealFilters,
 *   words: ReturnType<typeof import('./common.jsx').useDealWords>,
 *   onAdd: (() => void) | null,
 *   onPage: (page: number) => void,
 * }} props
 */
export function DealList({ filters, words, onAdd, onPage }) {
  const { api } = useAuth();
  const { search, status, stageId, ownerId, page } = filters;

  const list = useQuery({
    queryKey: ['deals', { search, status, stageId, ownerId, page }],
    queryFn: () =>
      api.listDeals({ search, status, stageId, ownerId, page, pageSize: LIST_PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  const rows = /** @type {any[]} */ (list.data?.data ?? []);
  const total = /** @type {number} */ (list.data?.page?.total ?? 0);
  const pages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
  const first = total === 0 ? 0 : (page - 1) * LIST_PAGE_SIZE + 1;
  const last = Math.min(page * LIST_PAGE_SIZE, total);
  const filtered = Boolean(search || stageId || ownerId || status !== 'open');

  if (list.isError) {
    return (
      <MessageBar kind="error">
        {errorMessage(list.error)}{' '}
        <Button variant="link" onClick={() => list.refetch()}>
          Try again
        </Button>
      </MessageBar>
    );
  }
  if (list.isPending) return <p className="text-ink-secondary">Loading {words.dealsLc}…</p>;

  if (rows.length === 0) {
    return (
      <div className="border border-line p-4">
        <p>
          {filtered
            ? `No ${words.dealsLc} match these filters. Change or clear the filters.`
            : `No ${words.dealsLc} yet.${onAdd ? ` Add your first ${words.dealLc}.` : ''}`}
        </p>
        {onAdd && !filtered && (
          <Button className="mt-3" onClick={onAdd}>
            Add {words.dealLc}
          </Button>
        )}
      </div>
    );
  }

  return (
    <>
      <ul className="flex flex-col border-t border-line" aria-busy={list.isFetching || undefined}>
        {rows.map((d) => (
          <li
            key={d.id}
            className="grid grid-cols-1 gap-x-4 gap-y-1 border-b border-line py-3 sm:grid-cols-[2fr_1fr_1fr]"
          >
            <div className="min-w-0">
              <Link to={`/deals/${d.id}`} className="break-words font-bold">
                {d.title}
              </Link>
              <p className="break-words text-ink-secondary">{d.customerName}</p>
            </div>
            <div className="min-w-0">
              <p>
                {d.stageName}
                {d.status !== 'open' && (
                  <span className="text-ink-secondary">
                    {' '}
                    ({STATUS_WORDS[/** @type {keyof typeof STATUS_WORDS} */ (d.status)] ?? d.status}
                    )
                  </span>
                )}
              </p>
              <p className="text-ink-secondary">{formatDealValue(d)}</p>
            </div>
            <div className="min-w-0 text-sm text-ink-secondary">
              {d.ownerName && <p className="break-words">Owner: {d.ownerName}</p>}
              <p>
                {d.expectedCloseDate
                  ? `Close by ${formatDate(d.expectedCloseDate)}`
                  : 'No close date'}
              </p>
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
              disabled={page <= 1 || list.isFetching}
              onClick={() => onPage(page - 1)}
            >
              Previous
            </Button>
            <span className="self-center">
              Page {page} of {pages}
            </span>
            <Button
              variant="secondary"
              disabled={page >= pages || list.isFetching}
              onClick={() => onPage(page + 1)}
            >
              Next
            </Button>
          </div>
        )}
      </nav>
    </>
  );
}
