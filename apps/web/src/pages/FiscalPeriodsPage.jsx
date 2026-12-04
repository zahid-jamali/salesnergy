import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { formatDate } from '../lib/dates.js';
import {
  ConfirmBox,
  LoadError,
  SELECT,
  accessState,
  financeCrumb,
  noRetryOn4xx,
  useFinanceAccess,
} from '../finance/common.jsx';
import { fiscalYearLabel, monthLabel, yearChoices } from '../finance/helpers.js';

/**
 * Fiscal periods (goal 19): the 12 months of a fiscal year, open or locked. Locking stops all
 * postings into that month; unlocking needs `finance.period.manage` and is recorded.
 */
export function FiscalPeriodsPage() {
  const { api } = useAuth();
  const access = useFinanceAccess();
  const [params, setParams] = useSearchParams();
  const asked = Number.parseInt(params.get('year') ?? '', 10);
  const year = Number.isInteger(asked) && asked >= 2000 && asked <= 2100 ? asked : undefined;
  const canView = access.can('finance.account.view');
  const canManage = access.can('finance.period.manage');
  const [pending, setPending] = useState(
    /** @type {null | { period: any, action: 'lock' | 'unlock' }} */ (null),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');

  const list = useQuery({
    queryKey: ['fiscal-periods', year ?? 'current'],
    queryFn: () => api.listFiscalPeriods(year).then((/** @type {any} */ r) => r.data ?? []),
    enabled: canView,
    retry: noRetryOn4xx,
  });

  const gate = accessState({
    access,
    allowed: canView,
    title: 'Months and locking',
    what: 'fiscal periods',
  });
  if (gate) return gate;

  const periods = /** @type {any[]} */ (list.data ?? []);
  const shownYear = year ?? periods[0]?.fiscalYear ?? new Date().getFullYear();

  async function confirm() {
    if (!pending) return;
    setBusy(true);
    setProblem('');
    setNotice('');
    try {
      await api.setFiscalPeriod(pending.period, pending.action);
      setNotice(
        `${monthLabel(pending.period.startDate)} is ${pending.action === 'lock' ? 'locked' : 'open again'}.`,
      );
      setPending(null);
      await list.refetch();
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Months and locking" breadcrumb={financeCrumb} />
      <p className="mb-4 text-ink-secondary">
        Lock a month when its books are final. Nothing can be posted into a locked month.
      </p>
      <div className="mb-6 max-w-xs">
        <label htmlFor="fiscal-year" className="mb-1 block font-bold">
          Fiscal year
        </label>
        <select
          id="fiscal-year"
          className={SELECT}
          value={shownYear}
          onChange={(e) => {
            setPending(null);
            setParams({ year: e.target.value }, { replace: true });
          }}
        >
          {yearChoices(shownYear).map((y) => (
            <option key={y} value={y}>
              {y === shownYear ? fiscalYearLabel(y, periods) : y}
            </option>
          ))}
        </select>
      </div>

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
      {pending && (
        <ConfirmBox
          title={`${pending.action === 'lock' ? 'Lock' : 'Unlock'} ${monthLabel(pending.period.startDate)}?`}
          confirmText={pending.action === 'lock' ? 'Lock month' : 'Unlock month'}
          danger={pending.action === 'unlock'}
          busy={busy}
          onConfirm={confirm}
          onCancel={() => setPending(null)}
        >
          {pending.action === 'lock'
            ? 'No one can post invoices, credit notes or journals dated in this month until it is unlocked.'
            : 'Postings into this month will be allowed again. This is recorded in the activity log.'}
        </ConfirmBox>
      )}

      {list.isError ? (
        <LoadError error={list.error} onRetry={() => list.refetch()} />
      ) : list.isPending ? (
        <p className="text-ink-secondary">Loading months…</p>
      ) : periods.length === 0 ? (
        <p className="border border-line p-4">No months for this year.</p>
      ) : (
        <ul className="flex flex-col border-t border-line">
          {periods.map((p) => (
            <li
              key={p.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line py-2"
            >
              <div className="min-w-0 flex-1 basis-48">
                <p className="font-bold">{monthLabel(p.startDate)}</p>
                <p className="text-sm text-ink-secondary">
                  {formatDate(p.startDate)} to {formatDate(p.endDate)}
                </p>
              </div>
              <span
                className={`border px-2 py-0.5 font-bold ${p.status === 'locked' ? 'border-ink' : 'border-success text-success'}`}
              >
                {p.status === 'locked' ? 'Locked' : 'Open'}
              </span>
              {canManage && !pending && (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setNotice('');
                    setProblem('');
                    setPending({ period: p, action: p.status === 'locked' ? 'unlock' : 'lock' });
                  }}
                >
                  {p.status === 'locked' ? 'Unlock' : 'Lock'}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
