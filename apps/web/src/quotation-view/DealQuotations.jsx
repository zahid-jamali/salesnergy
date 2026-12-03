import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { formatAmount } from '../lib/money.js';
import { useCrmAccess } from '../customers/common.jsx';
import { shownStatus, statusLabel, todayIn } from './status.js';

/**
 * The deal's quotations on the deal page (goal 15): number, status, grand total, and a button to
 * start a new one. Shown only to people who can see quotations.
 * @param {{ deal: { id: string, status?: string } }} props
 */
export function DealQuotations({ deal }) {
  const { api } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { labels } = useUiConfig().config;
  const word = labels.quotation ?? 'Quotation';
  const lc = word.toLowerCase();
  const dealLc = (labels.deal ?? 'Deal').toLowerCase();
  const access = useCrmAccess();
  const canView = access.can('sales.quotation.view');
  const canManage = access.can('sales.quotation.manage');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const list = useQuery({
    queryKey: ['quotations', { dealId: deal.id }],
    queryFn: () =>
      api.listQuotations({ dealId: deal.id, pageSize: 50 }).then((/** @type {any} */ r) => r.data),
    enabled: canView,
  });

  if (!canView) return null;

  const open = !deal.status || deal.status === 'open';
  const today = todayIn();
  const rows = /** @type {any[]} */ (list.data ?? []);

  async function create() {
    setBusy(true);
    setProblem('');
    try {
      const r = /** @type {any} */ (await api.createQuotation({ dealId: deal.id }));
      queryClient.invalidateQueries({ queryKey: ['quotations'] });
      navigate(`/quotations/${r.data.id}/edit`);
    } catch (err) {
      setProblem(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <section className="mb-6" aria-labelledby="deal-quotations-title">
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <h2 id="deal-quotations-title" className="text-xl font-bold">
          {word}s
        </h2>
        {canManage && open && (
          <Button
            variant="secondary"
            className="ms-auto"
            busy={busy}
            busyText="Creating…"
            onClick={create}
          >
            New {lc}
          </Button>
        )}
      </div>
      {problem && (
        <MessageBar kind="error" className="mb-2">
          {problem}
        </MessageBar>
      )}
      {list.isPending && <p className="text-ink-secondary">Loading {lc}s…</p>}
      {list.isError && (
        <MessageBar kind="error">
          The {lc}s could not be loaded. {errorMessage(list.error)}{' '}
          <Button variant="link" onClick={() => list.refetch()}>
            Try again
          </Button>
        </MessageBar>
      )}
      {list.isSuccess && rows.length === 0 && (
        <p className="text-ink-secondary">
          No {lc}s for this {dealLc} yet.
          {canManage && open ? ` Choose “New ${lc}” to make the first one.` : ''}
        </p>
      )}
      {rows.length > 0 && (
        <ul className="border-t border-separator">
          {rows.map((q) => (
            <li
              key={q.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-separator py-2"
            >
              <Link to={`/quotations/${q.id}`} className="font-bold">
                {q.number}
              </Link>
              <span className="text-sm text-ink-secondary">V{q.latestVersion}</span>
              <span className="border border-line px-2 text-sm">
                {statusLabel(shownStatus(q, today))}
              </span>
              <span className="ms-auto">
                {q.currency} {formatAmount(q.grandTotal)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
