import { Link, useSearchParams } from 'react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatDate } from '../lib/dates.js';
import { formatAmount } from '../lib/money.js';
import {
  AccountSelect,
  CELL,
  LoadError,
  accessState,
  financeCrumb,
  noRetryOn4xx,
  useAccountChoices,
  useFinanceAccess,
} from '../finance/common.jsx';
import { ledgerFiltersToParams, readLedgerFilters, sourceLabel } from '../finance/helpers.js';

/** Ledger (goal 19): every posting to one account between two dates, with the running balance. */
export function LedgerPage() {
  const { api } = useAuth();
  const access = useFinanceAccess();
  const [params, setParams] = useSearchParams();
  const filters = readLedgerFilters(params);
  const canView = access.can('finance.journal.view');
  const accounts = useAccountChoices(canView);

  /** @param {Partial<import('../finance/helpers.js').LedgerFilters>} change */
  const setFilters = (change) =>
    setParams((prev) => ledgerFiltersToParams({ ...readLedgerFilters(prev), ...change }), {
      replace: true,
    });

  const ledger = useQuery({
    queryKey: ['ledger', filters],
    queryFn: () =>
      api
        .getLedger({
          accountId: filters.accountId,
          from: filters.from,
          to: filters.to,
          pageSize: 500,
        })
        .then((/** @type {any} */ r) => r),
    enabled: canView && Boolean(filters.accountId),
    placeholderData: keepPreviousData,
    retry: noRetryOn4xx,
  });

  const gate = accessState({ access, allowed: canView, title: 'Ledger', what: 'the ledger' });
  if (gate) return gate;

  const data = /** @type {any} */ (ledger.data?.data);
  const lines = /** @type {any[]} */ (data?.lines ?? []);
  const total = /** @type {number} */ (ledger.data?.page?.total ?? lines.length);

  return (
    <>
      <PageHeader title="Ledger" breadcrumb={financeCrumb} />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="mb-2 min-w-0 flex-1 basis-64">
          <label htmlFor="ledger-account" className="mb-1 block font-bold">
            Account
          </label>
          <AccountSelect
            id="ledger-account"
            value={filters.accountId}
            accounts={/** @type {any[]} */ (accounts.data ?? [])}
            onChange={(id) => setFilters({ accountId: id })}
          />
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

      {accounts.isError && (
        <LoadError className="mb-4" error={accounts.error} onRetry={() => accounts.refetch()} />
      )}
      {!filters.accountId ? (
        <p className="border border-line p-4">Choose an account to see its postings.</p>
      ) : ledger.isError ? (
        <LoadError error={ledger.error} onRetry={() => ledger.refetch()} />
      ) : ledger.isPending ? (
        <p className="text-ink-secondary">Loading the ledger…</p>
      ) : (
        <>
          <p className="mb-2">
            Opening balance: <strong>{formatAmount(data.openingBalance)}</strong>
          </p>
          {lines.length === 0 ? (
            <p className="border border-line p-4">No postings in these dates. Change the dates.</p>
          ) : (
            <div className="overflow-x-auto" aria-busy={ledger.isFetching || undefined}>
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="bg-table-header">
                    <th className={`${CELL} text-start`}>Date</th>
                    <th className={`${CELL} text-start`}>Journal</th>
                    <th className={`${CELL} text-end`}>Debit</th>
                    <th className={`${CELL} text-end`}>Credit</th>
                    <th className={`${CELL} text-end`}>Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.id}>
                      <td className={`${CELL} whitespace-nowrap`}>{formatDate(l.date)}</td>
                      <td className={CELL}>
                        <Link to={`/finance/journals/${l.entryId}`}>{l.number}</Link>
                        <span className="block text-ink-secondary">
                          {l.memo || sourceLabel(l.source)}
                        </span>
                      </td>
                      <td className={`${CELL} text-end`}>{formatAmount(l.debit)}</td>
                      <td className={`${CELL} text-end`}>{formatAmount(l.credit)}</td>
                      <td className={`${CELL} text-end`}>{formatAmount(l.balance)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="font-bold">
                    <td className={`${CELL} text-end`} colSpan={2}>
                      Totals
                    </td>
                    <td className={`${CELL} text-end`}>{formatAmount(data.totalDebit)}</td>
                    <td className={`${CELL} text-end`}>{formatAmount(data.totalCredit)}</td>
                    <td className={`${CELL} text-end`}>{formatAmount(data.closingBalance)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          <p className="mt-2">
            Closing balance: <strong>{formatAmount(data.closingBalance)}</strong>
          </p>
          {total > lines.length && (
            <p className="mt-2 text-ink-secondary">
              Showing the first {lines.length} of {total} postings. Choose shorter dates to see the
              rest.
            </p>
          )}
        </>
      )}
    </>
  );
}
