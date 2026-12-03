import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';
import { ApiError } from '../lib/api.js';
import { errorMessage } from '../lib/forms.js';
import { formatAmount } from '../lib/money.js';
import { formatDate } from '../lib/dates.js';
import { SELECT, useCrmAccess } from '../customers/common.jsx';
import { formatDateTime } from '../deal-detail/words.js';
import { SectionsView } from '../quotation-view/SectionsView.jsx';
import { AcceptDialog } from '../quotation-view/AcceptDialog.jsx';
import { NoteForm } from '../quotation-view/NoteForm.jsx';
import { MakeOrderButton } from '../sales-orders/MakeOrderButton.jsx';
import {
  availableActions,
  rateSentences,
  shownStatus,
  statusLabel,
  todayIn,
} from '../quotation-view/status.js';

const noRetryOn4xx = (/** @type {number} */ count, /** @type {unknown} */ err) =>
  !(err instanceof ApiError && err.status < 500) && count < 2;

/** @param {{ status: string }} p */
function StatusBadge({ status }) {
  const tone =
    status === 'accepted' || status === 'approved'
      ? 'border-success text-success'
      : status === 'rejected' || status === 'expired'
        ? 'border-error text-error'
        : status === 'pending_approval'
          ? 'border-warning text-warning'
          : 'border-ink';
  return <span className={`border px-2 py-0.5 font-bold ${tone}`}>{statusLabel(status)}</span>;
}

/**
 * One quotation (goal 15): versions, sections, totals, approval and the status actions.
 * Contract: docs/planning/goal-15-plan.md. Buttons only show what the server will allow; it checks again.
 */
export function QuotationPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { api, user } = useAuth();
  const queryClient = useQueryClient();
  const { labels } = useUiConfig().config;
  const word = labels.quotation ?? 'Quotation';
  const dealWord = labels.deal ?? 'Deal';
  const lc = word.toLowerCase();
  const access = useCrmAccess();
  const [dialog, setDialog] = useState(
    /** @type {null | 'approve' | 'return' | 'accept' | 'reject'} */ (null),
  );
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const canView = access.can('sales.quotation.view');
  const canManage = access.can('sales.quotation.manage');
  const canApprove = access.can('sales.quotation.approve');

  const detail = useQuery({
    queryKey: ['quotation', id],
    queryFn: () => api.getQuotation(id).then((/** @type {any} */ r) => r.data),
    enabled: canView && Boolean(id),
    retry: noRetryOn4xx,
  });
  const latest = detail.data?.latestVersion;
  const asked = Number.parseInt(params.get('v') ?? '', 10);
  const picked = Number.isInteger(asked) && asked > 0 ? asked : latest;
  const viewingOld = latest !== undefined && picked !== latest;
  const older = useQuery({
    queryKey: ['quotation-version', id, picked],
    queryFn: () => api.getQuotationVersion(id, picked).then((/** @type {any} */ r) => r.data),
    enabled: canView && viewingOld,
    retry: noRetryOn4xx,
  });

  /** @param {number} v */
  function pickVersion(v) {
    setDialog(null);
    setParams(v === latest ? {} : { v: String(v) }, { replace: true });
  }

  async function reload() {
    queryClient.invalidateQueries({ queryKey: ['quotations'] });
    return detail.refetch();
  }

  /**
   * Runs a status action. A 409 means the quotation changed (or expired) meanwhile: reload and say why.
   * @param {'submit' | 'approve' | 'return' | 'send' | 'accept' | 'reject' | 'revise'} action
   * @param {object} data @param {(fresh: any) => string} done
   */
  async function act(action, data, done) {
    setBusy(true);
    setProblem('');
    setNotice('');
    try {
      await api.quotationAction(id, action, data);
      setDialog(null);
      if (action === 'revise') {
        queryClient.invalidateQueries({ queryKey: ['quotations'] });
        await queryClient.invalidateQueries({ queryKey: ['quotation', id] });
        navigate(`/quotations/${id}/edit`);
        return;
      }
      const fresh = await reload();
      setNotice(done(fresh.data));
    } catch (err) {
      setProblem(errorMessage(err));
      if (err instanceof ApiError && err.status === 409) {
        setDialog(null);
        await reload();
      }
    } finally {
      setBusy(false);
    }
  }

  const back = <Link to="/quotations">{`${word}s`}</Link>;

  if (access.isPending || (canView && detail.isPending)) {
    return <p className="text-ink-secondary">Loading…</p>;
  }
  if (access.isError || !canView) {
    return (
      <>
        <PageHeader title={word} breadcrumb={back} />
        <MessageBar kind={access.isError ? 'error' : 'info'}>
          {access.isError ? errorMessage(access.error) : `You do not have access to ${lc}s.`}
        </MessageBar>
      </>
    );
  }
  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <>
        <PageHeader title={notFound ? `${word} not found` : word} breadcrumb={back} />
        <MessageBar kind={notFound ? 'info' : 'error'} className="mb-4">
          {notFound
            ? `This ${lc} does not exist or is not shared with you.`
            : errorMessage(detail.error)}
        </MessageBar>
        {notFound ? (
          <Link to="/quotations">Back to {lc}s</Link>
        ) : (
          <Button variant="secondary" onClick={() => detail.refetch()}>
            Try again
          </Button>
        )}
      </>
    );
  }

  const q = /** @type {any} */ (detail.data);
  const versions = /** @type {any[]} */ (q.versions ?? []);
  const version = viewingOld ? older.data : q.current;
  const today = todayIn();
  const status = version ? shownStatus(version, today) : q.status;
  const isOwner = Boolean(user?.id) && user?.id === q.ownerId;
  const actions = version
    ? availableActions({ status, isLatest: !viewingOld, canManage, canApprove })
    : [];
  const approval = version?.approval ?? {};
  const rates = version ? rateSentences(version.exchangeRates, version.currency) : [];
  const printLink = `/quotations/${id}/print${viewingOld ? `?v=${picked}` : ''}`;

  /** @type {[string, import('react').ReactNode][]} */
  const details = [
    [
      dealWord,
      q.dealId ? (
        <Link to={`/deals/${q.dealId}`}>{q.dealTitle || `Open ${dealWord.toLowerCase()}`}</Link>
      ) : null,
    ],
    [
      'Customer',
      q.customerId ? <Link to={`/customers/${q.customerId}`}>{q.customerName}</Link> : null,
    ],
    ['Owner', q.ownerName],
    ['Valid until', version?.validUntil ? formatDate(version.validUntil) : null],
    ['Currency', version?.currency],
    ['Exchange rates', rates.length ? rates.join('; ') : null],
  ];

  return (
    <>
      <PageHeader
        title={`${word} ${q.number}`}
        breadcrumb={back}
        actions={
          <Link
            to={printLink}
            className="inline-flex min-h-[44px] items-center border border-line px-4 font-bold no-underline"
          >
            Print / Save as PDF
          </Link>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <label htmlFor="quotation-version" className="font-bold">
          Version
        </label>
        <select
          id="quotation-version"
          className={`${SELECT} w-auto min-w-40`}
          value={picked ?? ''}
          onChange={(e) => pickVersion(Number(e.target.value))}
        >
          {(versions.length ? versions : [{ versionNo: latest, status: q.status }]).map((v) => (
            <option key={v.versionNo} value={v.versionNo}>
              V{v.versionNo}
              {v.versionNo === latest ? ' (current)' : ''} – {statusLabel(v.status)}
            </option>
          ))}
        </select>
        <span>
          Status: <StatusBadge status={status} />
        </span>
      </div>

      {viewingOld && (
        <MessageBar kind="warning" className="mb-4">
          You are looking at an older version (V{picked}). It is read only.{' '}
          <Button variant="link" onClick={() => pickVersion(latest)}>
            Show the current version (V{latest})
          </Button>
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

      {viewingOld && older.isPending && <p className="text-ink-secondary">Loading version…</p>}
      {viewingOld && older.isError && (
        <MessageBar kind="error" className="mb-4">
          {errorMessage(older.error)}{' '}
          <Button variant="link" onClick={() => older.refetch()}>
            Try again
          </Button>
        </MessageBar>
      )}

      {version && (
        <>
          {status === 'accepted' && (
            <>
              <MessageBar kind="info" className="mb-4">
                Final — locked. The customer accepted this {lc}; it can no longer be changed.
              </MessageBar>
              {!viewingOld && <MakeOrderButton quotationId={id} quotationNumber={q.number} />}
            </>
          )}
          {status === 'expired' && (
            <MessageBar kind="warning" className="mb-4">
              This {lc} passed its valid-until date and cannot be accepted.
              {canManage && !viewingOld && ' Make a new version to send updated prices.'}
            </MessageBar>
          )}

          {(approval.needed || approval.decidedByName) && (
            <section className="mb-6 border border-line p-4" aria-labelledby="approval-title">
              <h2 id="approval-title" className="mb-2 text-lg font-bold">
                Approval
              </h2>
              {approval.needed && (
                <>
                  <p>This {lc} needs approval because:</p>
                  <ul className="ms-5 list-disc">
                    {(approval.reasons ?? []).map((/** @type {string} */ r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </>
              )}
              {status === 'pending_approval' && (
                <p className="mt-2">
                  {canApprove && !isOwner
                    ? 'You can approve it or send it back.'
                    : canApprove && isOwner
                      ? `Waiting for another approver: you cannot approve your own ${lc}.`
                      : `Waiting for a manager who can approve ${lc}s for ${q.ownerName ?? 'the owner'}.`}
                </p>
              )}
              {approval.decidedByName && (
                <p className="mt-2 text-ink-secondary">
                  {status === 'draft' ? 'Sent back' : 'Approved'} by {approval.decidedByName}
                  {approval.decidedAt ? ` on ${formatDateTime(approval.decidedAt)}` : ''}
                  {approval.note ? `: “${approval.note}”` : '.'}
                </p>
              )}
            </section>
          )}

          {actions.length > 0 && dialog === null && (
            <div className="mb-6 flex flex-wrap gap-2">
              {actions.includes('edit') && (
                <Link
                  to={`/quotations/${id}/edit`}
                  className="inline-flex min-h-[44px] items-center bg-ink px-4 font-bold text-page no-underline"
                >
                  Edit
                </Link>
              )}
              {actions.includes('submit') && (
                <Button
                  variant="secondary"
                  busy={busy}
                  busyText="Submitting…"
                  onClick={() =>
                    act('submit', {}, (fresh) =>
                      fresh?.current?.status === 'pending_approval'
                        ? `${word} ${q.number} was sent for approval.`
                        : `${word} ${q.number} is approved and ready to send.`,
                    )
                  }
                >
                  Submit
                </Button>
              )}
              {actions.includes('approve') && (
                <Button onClick={() => setDialog('approve')} disabled={busy}>
                  Approve
                </Button>
              )}
              {actions.includes('return') && (
                <Button variant="secondary" onClick={() => setDialog('return')} disabled={busy}>
                  Send back
                </Button>
              )}
              {actions.includes('send') && (
                <Button
                  busy={busy}
                  busyText="Saving…"
                  onClick={() => act('send', {}, () => `${word} ${q.number} is marked as sent.`)}
                >
                  Mark as sent
                </Button>
              )}
              {actions.includes('accept') && (
                <Button onClick={() => setDialog('accept')} disabled={busy}>
                  Customer accepted
                </Button>
              )}
              {actions.includes('reject') && (
                <Button variant="secondary" onClick={() => setDialog('reject')} disabled={busy}>
                  Customer rejected
                </Button>
              )}
              {actions.includes('revise') && (
                <Button
                  variant="secondary"
                  busy={busy}
                  busyText="Making…"
                  onClick={() => {
                    if (
                      window.confirm(
                        `Make a new version of ${q.number}? The current version V${latest} is kept as it is and the new one starts as a draft.`,
                      )
                    ) {
                      act('revise', {}, () => '');
                    }
                  }}
                >
                  Make a new version
                </Button>
              )}
            </div>
          )}

          {dialog === 'approve' && (
            <NoteForm
              title={`Approve ${q.number}`}
              label="Note (optional)"
              required={false}
              submitText="Approve"
              busy={busy}
              onCancel={() => setDialog(null)}
              onConfirm={(note) =>
                act('approve', note ? { note } : {}, () => `${word} ${q.number} is approved.`)
              }
            />
          )}
          {dialog === 'return' && (
            <NoteForm
              title={`Send ${q.number} back`}
              label="What needs to change?"
              helper="For example: discount on the laptops is too high."
              required
              submitText="Send back"
              busy={busy}
              onCancel={() => setDialog(null)}
              onConfirm={(reason) =>
                act('return', { reason }, () => `${word} ${q.number} was sent back as a draft.`)
              }
            />
          )}
          {dialog === 'reject' && (
            <NoteForm
              title="Customer rejected"
              label="Why did the customer say no?"
              helper="For example: price too high, chose another supplier."
              required
              submitText="Mark as rejected"
              busy={busy}
              onCancel={() => setDialog(null)}
              onConfirm={(reason) =>
                act('reject', { reason }, () => `${word} ${q.number} is marked as rejected.`)
              }
            />
          )}
          {dialog === 'accept' && (
            <AcceptDialog
              version={version}
              busy={busy}
              word={word}
              onCancel={() => setDialog(null)}
              onConfirm={(selectedSectionIds) =>
                act(
                  'accept',
                  { selectedSectionIds },
                  (fresh) =>
                    `${word} ${q.number} is accepted for ${fresh?.current?.currency ?? ''} ${formatAmount(fresh?.current?.totals?.grandTotal)}. It is now final.`,
                )
              }
            />
          )}

          <dl className="mb-6 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
            {details
              .filter(([label, value]) => !(label === 'Exchange rates' && !value))
              .map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="font-bold">{label}</dt>
                  <dd className="break-words text-ink-secondary">{value || 'Not set'}</dd>
                </div>
              ))}
          </dl>

          <h2 className="mb-3 text-xl font-bold">Items</h2>
          <SectionsView version={version} />

          {(version.notes || version.terms) && (
            <div className="mb-6 grid gap-6 sm:grid-cols-2">
              {version.notes && (
                <section>
                  <h2 className="font-bold">Notes</h2>
                  <p className="whitespace-pre-line text-ink-secondary">{version.notes}</p>
                </section>
              )}
              {version.terms && (
                <section>
                  <h2 className="font-bold">Terms</h2>
                  <p className="whitespace-pre-line text-ink-secondary">{version.terms}</p>
                </section>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}
