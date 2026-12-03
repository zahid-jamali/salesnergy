import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { useCrmAccess } from '../customers/common.jsx';
import { errorMessage } from '../lib/forms.js';
import { formatDate } from '../lib/dates.js';
import { Leaderboard } from '../targets/Leaderboard.jsx';
import { PeriodPicker } from '../targets/PeriodPicker.jsx';
import { TeamTree } from '../targets/TeamTree.jsx';
import {
  buildTree,
  canEditTargetFor,
  periodProblem,
  periodToParams,
  readPeriod,
  todayInKarachi,
} from '../targets/helpers.js';

/**
 * Sales targets: pick a period, see the team (by who reports to whom) with target, achieved and
 * progress, set or change targets, and a leaderboard. The period lives in the page address so a
 * view can be bookmarked. Contract: docs/planning/goal-16-plan.md.
 */
export function TargetsPage() {
  const { api, user } = useAuth();
  const access = useCrmAccess();
  const [params, setParams] = useSearchParams();
  const [today] = useState(() => todayInKarachi());
  const period = readPeriod(params, today);
  const problem = periodProblem(period);
  const [editingId, setEditingId] = useState('');
  const [notice, setNotice] = useState('');

  const canView = access.can('sales.target.view');
  const ready = canView && !problem;

  const list = useQuery({
    queryKey: ['targets', user?.id, period.start, period.end],
    queryFn: () => api.listTargets({ periodStart: period.start, periodEnd: period.end }),
    enabled: ready,
  });

  /** @param {import('../targets/helpers.js').Period} next */
  const setPeriod = (next) => {
    setEditingId('');
    setNotice('');
    setParams(periodToParams(next), { replace: true });
  };

  const title = 'Targets';
  if (access.isPending) return <p className="text-ink-secondary">Loading…</p>;
  if (access.isError) {
    return (
      <>
        <PageHeader title={title} />
        <MessageBar kind="error">{errorMessage(access.error)}</MessageBar>
      </>
    );
  }
  if (!canView) {
    return (
      <>
        <PageHeader title={title} />
        <MessageBar kind="info">You do not have access to sales targets.</MessageBar>
      </>
    );
  }

  const data = /** @type {any} */ (list.data?.data);
  const people = /** @type {any[]} */ (data?.people ?? []);
  const currency = data?.currency ?? '';
  const noTargets = people.length > 0 && people.every((p) => !p.target);
  const canManage = access.can('sales.target.manage');

  return (
    <>
      <PageHeader title={title} />
      <p className="mb-4 text-ink-secondary">
        Targets are the net value (before tax) of confirmed sales orders in{' '}
        {currency || 'the base currency'}.
      </p>

      <PeriodPicker period={period} onChange={setPeriod} />
      {problem ? (
        <MessageBar kind="error">{problem}</MessageBar>
      ) : (
        <p className="mb-4 font-bold">
          {formatDate(period.start)} to {formatDate(period.end)}
        </p>
      )}

      {notice && (
        <MessageBar kind="success" className="mb-4">
          {notice}
        </MessageBar>
      )}

      {ready && (
        <section aria-labelledby="team-title">
          <h2 id="team-title" className="mb-2 font-heading text-xl font-bold">
            Team
          </h2>
          {list.isError ? (
            <MessageBar kind="error">
              {errorMessage(list.error)}{' '}
              <Button variant="link" onClick={() => list.refetch()}>
                Try again
              </Button>
            </MessageBar>
          ) : list.isPending ? (
            <p className="text-ink-secondary">Loading targets…</p>
          ) : people.length === 0 ? (
            <p className="border border-line p-4">No people to show.</p>
          ) : (
            <>
              {noTargets && (
                <MessageBar kind="info" className="mb-3">
                  No targets for this period yet.
                  {canManage ? ' Use "Set target" next to a person to add one.' : ''}
                </MessageBar>
              )}
              <TeamTree
                nodes={buildTree(people)}
                shared={{
                  period,
                  currency,
                  today: data?.today ?? today,
                  canEdit: (id) => canEditTargetFor(access.access, id, user?.id),
                  editingId,
                  setEditingId: (id) => {
                    setNotice('');
                    setEditingId(id);
                  },
                  onDone: setNotice,
                }}
              />
            </>
          )}
        </section>
      )}

      {ready && <Leaderboard period={period} currency={currency} enabled={ready} />}
    </>
  );
}
