import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { formatAmount } from '../lib/money.js';
import { formatDate } from '../lib/dates.js';
import { SELECT, useCrmAccess, useOwnerChoices } from '../customers/common.jsx';
import { DealForm } from '../deal-detail/DealForm.jsx';
import { StageBar } from '../deal-detail/StageBar.jsx';
import { Timeline } from '../deal-detail/Timeline.jsx';
import { formatDateTime, statusLabel } from '../deal-detail/words.js';
import { DealQuotations } from '../quotation-view/DealQuotations.jsx';

/** One deal: details, stage, owner, edit form and timeline (goal 14). */
export function DealDetailPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const queryClient = useQueryClient();
  const dealWord = useUiConfig().config.labels.deal ?? 'Deal';
  const dealLc = dealWord.toLowerCase();
  const access = useCrmAccess();
  const [mode, setMode] = useState(/** @type {null | 'edit' | 'owner'} */ (null));
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [newOwner, setNewOwner] = useState('');

  const canView = access.can('crm.deal.view');
  const canManage = access.can('crm.deal.manage');
  const canAssign = access.can('crm.deal.assign') && access.can('company.user.view');
  const owners = useOwnerChoices(canAssign && mode === 'owner');

  const detail = useQuery({
    queryKey: ['deal', id],
    queryFn: () => api.getDeal(id).then((/** @type {any} */ r) => r.data),
    enabled: canView && Boolean(id),
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  });
  const stages = useQuery({
    queryKey: ['pipeline-stages'],
    queryFn: () => api.listStages().then((/** @type {any} */ r) => r.data),
    enabled: canView,
    staleTime: 60 * 1000,
  });

  async function reload() {
    queryClient.invalidateQueries({ queryKey: ['deals'] });
    queryClient.invalidateQueries({ queryKey: ['deal-board'] });
    queryClient.invalidateQueries({ queryKey: ['deal-activities', id] });
    await detail.refetch();
  }

  const conflictText = `Someone else changed this ${dealLc} while you were working. We loaded the latest details. Please try again.`;

  /** @param {() => Promise<unknown>} fn @param {string} done */
  async function run(fn, done) {
    setBusy(true);
    setProblem('');
    setNotice('');
    try {
      await fn();
      setNotice(done);
      setMode(null);
    } catch (err) {
      setProblem(
        err instanceof ApiError && err.code === 'VERSION_CONFLICT'
          ? conflictText
          : errorMessage(err),
      );
    } finally {
      setBusy(false);
      await reload();
    }
  }

  const back = <Link to="/deals">{`${dealWord}s`}</Link>;

  if (access.isPending || (canView && detail.isPending)) {
    return <p className="text-ink-secondary">Loading…</p>;
  }
  if (access.isError || !canView) {
    return (
      <>
        <PageHeader title={dealWord} breadcrumb={back} />
        <MessageBar kind={access.isError ? 'error' : 'info'}>
          {access.isError ? errorMessage(access.error) : `You do not have access to ${dealLc}s.`}
        </MessageBar>
      </>
    );
  }
  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <>
        <PageHeader title={notFound ? `${dealWord} not found` : dealWord} breadcrumb={back} />
        <MessageBar kind={notFound ? 'info' : 'error'} className="mb-4">
          {notFound
            ? `This ${dealLc} does not exist or is not shared with you.`
            : errorMessage(detail.error)}
        </MessageBar>
        {notFound ? (
          <Link to="/deals">Back to {dealLc}s</Link>
        ) : (
          <Button variant="secondary" onClick={() => detail.refetch()}>
            Try again
          </Button>
        )}
      </>
    );
  }

  const d = /** @type {any} */ (detail.data);
  const closed = d.status === 'won' || d.status === 'lost';

  /** @type {[string, import('react').ReactNode][]} */
  const details = [
    [
      'Customer',
      d.customerId ? <Link to={`/customers/${d.customerId}`}>{d.customerName}</Link> : null,
    ],
    ['Value', d.value ? `${d.currency ?? ''} ${formatAmount(d.value)}`.trim() : null],
    ['Owner', d.ownerName],
    ['Expected close date', d.expectedCloseDate ? formatDate(d.expectedCloseDate) : null],
    [
      'Chance of winning',
      d.probability === null || d.probability === undefined ? null : `${d.probability}%`,
    ],
    ['Source', d.source],
    ['Contact person', d.contactName],
    [
      d.status === 'won' ? 'Won on' : 'Lost on',
      closed && d.closedAt ? formatDateTime(d.closedAt) : null,
    ],
    ['Notes', d.notes],
  ];
  const shown = details.filter(([label]) => !(label.endsWith(' on') && !closed));

  return (
    <>
      <PageHeader
        title={d.title}
        breadcrumb={back}
        actions={
          canManage &&
          mode === null && (
            <Button variant="secondary" onClick={() => setMode('edit')}>
              Edit
            </Button>
          )
        }
      />

      <p className="mb-4">
        Status:{' '}
        <span
          className={`border px-2 py-0.5 font-bold ${
            d.status === 'won'
              ? 'border-success text-success'
              : d.status === 'lost'
                ? 'border-error text-error'
                : 'border-ink'
          }`}
        >
          {statusLabel(d.status)}
        </span>
        <span className="ms-2 text-ink-secondary">Stage: {d.stageName}</span>
      </p>

      {d.status === 'lost' && d.lostReason && (
        <MessageBar kind="info" className="mb-4">
          Lost because: {d.lostReason}
        </MessageBar>
      )}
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

      {mode === 'edit' ? (
        <DealForm
          key={d.version}
          deal={d}
          dealWord={dealWord}
          onSaved={() => {
            setMode(null);
            setProblem('');
            setNotice(`Saved changes to ${d.title}.`);
            reload();
          }}
          onCancel={() => setMode(null)}
          onConflict={() => {
            setMode(null);
            setNotice('');
            setProblem(conflictText);
            reload();
          }}
        />
      ) : (
        <dl className="mb-6 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
          {shown.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="font-bold">{label}</dt>
              <dd className="whitespace-pre-line break-words text-ink-secondary">
                {value || 'Not set'}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {mode === 'owner' && (
        <form
          noValidate
          className="mb-6 flex flex-col gap-4 border border-line p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newOwner) return;
            const name = owners.data?.find((o) => o.id === newOwner)?.name ?? 'the new owner';
            run(() => api.setDealOwner(d.id, newOwner), `${d.title} now belongs to ${name}.`);
          }}
        >
          <h2 className="text-lg font-bold">Change owner</h2>
          {owners.isPending && <p className="text-ink-secondary">Loading people…</p>}
          {owners.isError && (
            <MessageBar kind="error">
              The list of people could not be loaded. {errorMessage(owners.error)}
            </MessageBar>
          )}
          {owners.isSuccess && (
            <div>
              <label htmlFor="deal-new-owner" className="mb-1 block font-bold">
                New owner
              </label>
              <select
                id="deal-new-owner"
                className={SELECT}
                value={newOwner}
                onChange={(e) => setNewOwner(e.target.value)}
              >
                <option value="">Choose a person</option>
                {owners.data
                  .filter((o) => o.id !== d.ownerId)
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
              </select>
            </div>
          )}
          <div className="flex flex-wrap gap-3">
            <Button type="submit" busy={busy} busyText="Saving…" disabled={!newOwner}>
              Save owner
            </Button>
            <Button type="button" variant="secondary" onClick={() => setMode(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {mode === null && canAssign && (
        <div className="mb-6 flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setNewOwner('');
              setMode('owner');
            }}
          >
            Change owner
          </Button>
        </div>
      )}

      <StageBar
        deal={d}
        stages={stages.data}
        stagesError={stages.isError ? errorMessage(stages.error) : ''}
        canMove={canManage}
        busy={busy}
        dealWord={dealWord}
        onMove={(data, stageName) =>
          run(() => api.moveDealStage(d.id, data), `${d.title} moved to ${stageName}.`)
        }
      />

      <DealQuotations deal={d} />

      <Timeline deal={d} canManage={canManage} dealWord={dealWord} />
    </>
  );
}
