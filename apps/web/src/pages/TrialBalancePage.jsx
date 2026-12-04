import { Link, useSearchParams } from 'react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatDate } from '../lib/dates.js';
import { formatAmount } from '../lib/money.js';
import {
  CELL,
  LoadError,
  accessState,
  financeCrumb,
  noRetryOn4xx,
  useFinanceAccess,
} from '../finance/common.jsx';
import { readAsOf } from '../finance/helpers.js';

/** Trial balance (goal 19): debit or credit balance of every account on a date, with totals. */
export function TrialBalancePage() {
  const { api } = useAuth();
  const access = useFinanceAccess();
  const [params, setParams] = useSearchParams();
  const asOf = readAsOf(params);
  const canView = access.can('finance.journal.view');

  const tb = useQuery({
    queryKey: ['trial-balance', asOf],
    queryFn: () => api.getTrialBalance(asOf || undefined).then((/** @type {any} */ r) => r.data),
    enabled: canView,
    placeholderData: keepPreviousData,
    retry: noRetryOn4xx,
  });

  const gate = accessState({
    access,
    allowed: canView,
    title: 'Trial balance',
    what: 'the trial balance',
  });
  if (gate) return gate;

  const data = /** @type {any} */ (tb.data);
  const rows = /** @type {any[]} */ (data?.accounts ?? []);

  return (
    <>
      <PageHeader title="Trial balance" breadcrumb={financeCrumb} />
      <TextField
        label="Balances on"
        type="date"
        className="mb-4 max-w-xs"
        helper="Leave empty for today."
        value={asOf}
        onChange={(e) =>
          setParams(e.target.value ? { asOf: e.target.value } : {}, { replace: true })
        }
      />
      {tb.isError ? (
        <LoadError error={tb.error} onRetry={() => tb.refetch()} />
      ) : tb.isPending ? (
        <p className="text-ink-secondary">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="border border-line p-4">Nothing has been posted up to this date.</p>
      ) : (
        <>
          <p className="mb-2">Balances on {formatDate(data.asOf)}</p>
          {!data.balanced && (
            <MessageBar kind="warning" className="mb-4">
              Debits and credits are not equal. Tell your Salesnergy support team.
            </MessageBar>
          )}
          <div className="overflow-x-auto" aria-busy={tb.isFetching || undefined}>
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="bg-table-header">
                  <th className={`${CELL} text-start`}>Account</th>
                  <th className={`${CELL} text-end`}>Debit</th>
                  <th className={`${CELL} text-end`}>Credit</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.accountId}>
                    <td className={CELL}>
                      <Link
                        to={`/finance/ledger?accountId=${a.accountId}${data.asOf ? `&to=${data.asOf}` : ''}`}
                      >
                        {a.code} {a.name}
                      </Link>
                    </td>
                    <td className={`${CELL} text-end`}>
                      {/^0*(\.0*)?$/.test(a.debit) ? '' : formatAmount(a.debit)}
                    </td>
                    <td className={`${CELL} text-end`}>
                      {/^0*(\.0*)?$/.test(a.credit) ? '' : formatAmount(a.credit)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-bold">
                  <td className={`${CELL} text-end`}>Totals</td>
                  <td className={`${CELL} text-end`}>{formatAmount(data.totalDebit)}</td>
                  <td className={`${CELL} text-end`}>{formatAmount(data.totalCredit)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </>
  );
}
