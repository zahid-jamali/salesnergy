// Leaderboard for the chosen period: visible people with targets, best percent first.
import { useQuery } from '@tanstack/react-query';
import { Button, MessageBar } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { money, percentText } from './helpers.js';

/**
 * @param {{ period: import('./helpers.js').Period, currency: string, enabled: boolean }} props
 */
export function Leaderboard({ period, currency, enabled }) {
  const { api, user } = useAuth();
  const board = useQuery({
    queryKey: ['targets-leaderboard', user?.id, period.start, period.end],
    queryFn: () => api.getLeaderboard({ periodStart: period.start, periodEnd: period.end }),
    enabled,
  });
  // The API answers { data: { currency, today, people: [...] } }.
  const rows = /** @type {any[]} */ (board.data?.data?.people ?? []);

  return (
    <section className="mt-8" aria-labelledby="leaderboard-title">
      <h2 id="leaderboard-title" className="mb-2 font-heading text-xl font-bold">
        Leaderboard
      </h2>
      {board.isError ? (
        <MessageBar kind="error">
          {errorMessage(board.error)}{' '}
          <Button variant="link" onClick={() => board.refetch()}>
            Try again
          </Button>
        </MessageBar>
      ) : board.isPending ? (
        <p className="text-ink-secondary">Loading leaderboard…</p>
      ) : rows.length === 0 ? (
        <p className="border border-line p-4">No targets for this period yet.</p>
      ) : (
        <div className="max-w-full overflow-x-auto">
          <table className="w-full min-w-[480px] border-collapse text-sm">
            <thead>
              <tr className="bg-table-header">
                <th scope="col" className="border border-line px-2 py-2 text-start">
                  Rank
                </th>
                <th scope="col" className="border border-line px-2 py-2 text-start">
                  Name
                </th>
                <th scope="col" className="border border-line px-2 py-2 text-end">
                  Target
                </th>
                <th scope="col" className="border border-line px-2 py-2 text-end">
                  Achieved
                </th>
                <th scope="col" className="border border-line px-2 py-2 text-end">
                  Percent
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.userId}>
                  <td className="border border-line px-2 py-2">{r.rank}</td>
                  <td className="border border-line px-2 py-2 break-words">{r.fullName}</td>
                  <td className="border border-line px-2 py-2 text-end whitespace-nowrap">
                    {money(r.target, currency)}
                  </td>
                  <td className="border border-line px-2 py-2 text-end whitespace-nowrap">
                    {money(r.achieved, currency)}
                  </td>
                  <td className="border border-line px-2 py-2 text-end whitespace-nowrap">
                    {percentText(r.percent) || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
