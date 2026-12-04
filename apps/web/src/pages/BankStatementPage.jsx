import { useState } from 'react';
import { useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatDate } from '../lib/dates.js';
import { errorMessage } from '../lib/forms.js';
import {
  AccountSelect,
  ConfirmBox,
  LoadError,
  accessState,
  noRetryOn4xx,
  useFinanceAccess,
} from '../finance/common.jsx';
import { sourceLabel } from '../finance/helpers.js';
import {
  bankLineAmount,
  bankLineMatchId,
  bankLineStatus,
  bankLineStatusLabel,
  bookLineAmount,
  isStatementClosed,
  isZeroAmount,
  matchSelection,
  money,
  reconDifference,
  suggestedMatch,
} from '../reports/helpers.js';
import { bankCrumb, useBankOptions } from './BankReconciliationPage.jsx';

/** One bank statement (goal 21): bank lines beside book lines, matching, adjusting and closing. */
export function BankStatementPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const queryClient = useQueryClient();
  const access = useFinanceAccess();
  const canUse = access.can('finance.bank.reconcile');
  const [selectedLine, setSelectedLine] = useState('');
  const [chosen, setChosen] = useState(/** @type {string[]} */ ([]));
  const [adjusting, setAdjusting] = useState('');
  const [adjustAccount, setAdjustAccount] = useState('');
  const [adjustMemo, setAdjustMemo] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const options = useBankOptions(canUse);

  const statement = useQuery({
    queryKey: ['bank-statement', id],
    queryFn: () => api.getBankStatement(id).then((/** @type {any} */ r) => r?.data ?? r),
    enabled: canUse,
    retry: noRetryOn4xx,
  });
  const data = /** @type {any} */ (statement.data);
  const accountId = data?.bankAccountId ?? '';

  const unreconciled = useQuery({
    queryKey: ['bank-unreconciled', accountId, data?.periodEnd],
    queryFn: () =>
      api
        .listUnreconciledLines(accountId, { to: data?.periodEnd })
        .then((/** @type {any} */ r) => /** @type {any[]} */ (r?.data ?? [])),
    enabled: canUse && Boolean(accountId) && !isStatementClosed(data),
    retry: noRetryOn4xx,
  });

  const gate = accessState({
    access,
    allowed: canUse,
    title: 'Bank statement',
    what: 'bank reconciliation',
    breadcrumb: bankCrumb,
  });
  if (gate) return gate;
  if (statement.isError) {
    return (
      <>
        <PageHeader title="Bank statement" breadcrumb={bankCrumb} />
        <LoadError error={statement.error} onRetry={() => statement.refetch()} />
      </>
    );
  }
  if (statement.isPending) return <p className="text-ink-secondary">Loading the statement…</p>;

  const lines = /** @type {any[]} */ (data?.lines ?? []);
  const bookLines = unreconciled.data ?? [];
  const closed = isStatementClosed(data);
  const canEdit = !closed && options.isSuccess && !options.data?.readOnly;
  const difference = reconDifference(data);
  const balanced = isZeroAmount(difference);
  const current = lines.find((l) => l.id === selectedLine) ?? null;
  const selection = matchSelection(current, bookLines, chosen);
  const openCount = lines.filter((l) => bankLineStatus(l) === 'open').length;
  const canClose = balanced && openCount === 0;

  /** @param {() => Promise<unknown>} fn @param {string} done */
  async function run(fn, done) {
    setBusy(true);
    setProblem('');
    setNotice('');
    try {
      await fn();
      setNotice(done);
      setSelectedLine('');
      setChosen([]);
      setAdjusting('');
      setConfirmClose(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['bank-statement', id] }),
        queryClient.invalidateQueries({ queryKey: ['bank-unreconciled'] }),
        queryClient.invalidateQueries({ queryKey: ['bank-statements'] }),
      ]);
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  /** @param {string} lineId @param {string[]} journalLineIds */
  const match = (lineId, journalLineIds) =>
    run(
      () => api.addBankMatch(id, { statementLineId: lineId, journalLineIds }),
      'The bank line is matched.',
    );

  /** @param {any} line */
  function pickLine(line) {
    setSelectedLine(line.id);
    setAdjusting('');
    setChosen(suggestedMatch(line, bookLines, data));
  }

  const accountName = data?.bankAccountName;

  return (
    <>
      <PageHeader title="Bank statement" breadcrumb={bankCrumb} />
      <p className="mb-4">
        {accountName && <strong className="me-2">{accountName}</strong>}
        {formatDate(data?.periodStart)} to {formatDate(data?.periodEnd)}
        {closed && <strong className="ms-2">(Closed)</strong>}
      </p>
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

      <dl className="mb-4 grid grid-cols-2 gap-x-6 gap-y-1 border border-line p-3 sm:grid-cols-4">
        <div>
          <dt className="font-bold">Opening balance</dt>
          <dd>{money(data?.openingBalance)}</dd>
        </div>
        <div>
          <dt className="font-bold">Statement closing balance</dt>
          <dd>{money(data?.closingBalance)}</dd>
        </div>
        <div>
          <dt className="font-bold">Balance in your books</dt>
          <dd>{data?.bookBalance !== undefined ? money(data.bookBalance) : '—'}</dd>
        </div>
        <div aria-live="polite">
          <dt className="font-bold">Difference</dt>
          <dd className={balanced ? 'text-success' : 'text-warning'}>
            {money(difference)} {canClose ? '(Balanced)' : '(Not yet reconciled)'}
          </dd>
        </div>
      </dl>

      {options.isError && <LoadError error={options.error} onRetry={() => options.refetch()} />}
      {options.data?.readOnly && !closed && (
        <MessageBar kind="info">
          Your company subscription is suspended. Bank reconciliation is read-only.
        </MessageBar>
      )}
      {canEdit &&
        (confirmClose ? (
          <ConfirmBox
            title="Close this statement?"
            confirmText="Close statement"
            busy={busy}
            onConfirm={() => run(() => api.closeBankStatement(id), 'The statement is closed.')}
            onCancel={() => setConfirmClose(false)}
          >
            After closing, its matches cannot be changed.
          </ConfirmBox>
        ) : (
          <div className="mb-6">
            <Button disabled={!canClose || busy} onClick={() => setConfirmClose(true)}>
              Close statement
            </Button>
            {!canClose && (
              <p className="mt-1 text-sm text-ink-secondary">
                Match all bank lines and bring the difference to zero. {openCount} bank line
                {openCount === 1 ? ' is' : 's are'} still unmatched.
              </p>
            )}
          </div>
        ))}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section aria-labelledby="bank-lines-title" className="min-w-0">
          <h2 id="bank-lines-title" className="mb-2 text-lg font-bold">
            Bank lines
          </h2>
          {lines.length === 0 ? (
            <p className="border border-line p-4">This statement has no lines.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {lines.map((l) => {
                const status = bankLineStatus(l);
                const isSel = l.id === selectedLine;
                const suggestion = status === 'open' ? suggestedMatch(l, bookLines, data) : [];
                return (
                  <li
                    key={l.id}
                    className={`border p-3 ${isSel ? 'border-2 border-ink' : 'border-line'}`}
                  >
                    <div className="flex flex-wrap justify-between gap-2">
                      <span>
                        {formatDate(l.date)} · {l.description || l.reference || 'No description'}
                      </span>
                      <strong className="whitespace-nowrap">{money(bankLineAmount(l))}</strong>
                    </div>
                    <p className="text-sm text-ink-secondary">
                      {bankLineStatusLabel(status)}
                      {l.reference && l.description ? ` · Ref ${l.reference}` : ''}
                    </p>
                    {canEdit && (
                      <div className="mt-2 flex flex-wrap gap-3">
                        {status === 'matched' && bankLineMatchId(l) && (
                          <Button
                            variant="link"
                            disabled={busy}
                            onClick={() =>
                              run(
                                () => api.deleteBankMatch(id, bankLineMatchId(l)),
                                'The match is undone.',
                              )
                            }
                          >
                            Undo match
                          </Button>
                        )}
                        {status === 'open' && (
                          <>
                            {suggestion.length > 0 && (
                              <Button
                                variant="secondary"
                                disabled={busy}
                                onClick={() => match(l.id, suggestion)}
                              >
                                Use suggested match
                              </Button>
                            )}
                            <Button variant="link" disabled={busy} onClick={() => pickLine(l)}>
                              {isSel ? 'Choosing book lines…' : 'Match by hand'}
                            </Button>
                            <Button
                              variant="link"
                              disabled={busy}
                              onClick={() => {
                                setAdjusting(l.id);
                                setSelectedLine('');
                                setChosen([]);
                                setAdjustAccount('');
                                setAdjustMemo(l.description ?? '');
                              }}
                            >
                              Post to an account
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                    {adjusting === l.id && (
                      <form
                        className="mt-3 flex flex-col gap-2 border-t border-separator pt-3"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!adjustAccount) {
                            setProblem('Choose the account for this bank line.');
                            return;
                          }
                          run(
                            () =>
                              api.adjustBankLine(id, l.id, {
                                accountId: adjustAccount,
                                memo: adjustMemo.trim() || undefined,
                              }),
                            'A journal was posted for the bank line.',
                          );
                        }}
                      >
                        <p className="text-sm">
                          For bank charges, profit or tax the bank took. A journal is posted for{' '}
                          {money(bankLineAmount(l))}.
                        </p>
                        <label htmlFor={`adj-${l.id}`} className="font-bold">
                          Account
                        </label>
                        <AccountSelect
                          id={`adj-${l.id}`}
                          value={adjustAccount}
                          onChange={setAdjustAccount}
                          accounts={options.data?.adjustmentAccounts ?? []}
                        />
                        <TextField
                          label="Memo"
                          maxLength={200}
                          value={adjustMemo}
                          onChange={(e) => setAdjustMemo(e.target.value)}
                        />
                        <div className="flex flex-wrap gap-3">
                          <Button type="submit" busy={busy} busyText="Posting…">
                            Post journal
                          </Button>
                          <Button variant="secondary" onClick={() => setAdjusting('')}>
                            Back
                          </Button>
                        </div>
                      </form>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="book-lines-title" className="min-w-0">
          <h2 id="book-lines-title" className="mb-2 text-lg font-bold">
            In your books (not matched)
          </h2>
          {current && (
            <div className="mb-3 border border-line p-3" aria-live="polite">
              <p>
                Tick the book lines for the bank line of{' '}
                <strong>{money(bankLineAmount(current))}</strong>.
              </p>
              <p>
                Ticked: {money(selection.total)} · Still to match: {money(selection.difference)}
              </p>
              <div className="mt-2 flex flex-wrap gap-3">
                <Button
                  disabled={!selection.ok || busy}
                  busy={busy}
                  busyText="Matching…"
                  onClick={() => match(current.id, chosen)}
                >
                  Match
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSelectedLine('');
                    setChosen([]);
                  }}
                >
                  Back
                </Button>
              </div>
            </div>
          )}
          {unreconciled.isError ? (
            <LoadError error={unreconciled.error} onRetry={() => unreconciled.refetch()} />
          ) : unreconciled.isLoading ? (
            <p className="text-ink-secondary">Loading book lines…</p>
          ) : bookLines.length === 0 ? (
            <p className="border border-line p-4">Every book line on this account is matched.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {bookLines.map((b) => {
                const ticked = chosen.includes(b.id);
                return (
                  <li key={b.id} className="border border-line p-3">
                    <label className="flex min-h-[44px] items-start gap-3">
                      <input
                        type="checkbox"
                        className="mt-1"
                        disabled={!current || !canEdit}
                        checked={ticked}
                        onChange={(e) =>
                          setChosen((c) =>
                            e.target.checked ? [...c, b.id] : c.filter((x) => x !== b.id),
                          )
                        }
                      />
                      <span className="flex-1">
                        <span className="flex flex-wrap justify-between gap-2">
                          <span>
                            {formatDate(b.date)} · {b.number ?? b.entryNumber ?? ''}
                          </span>
                          <strong className="whitespace-nowrap">{money(bookLineAmount(b))}</strong>
                        </span>
                        <span className="block text-sm text-ink-secondary">
                          {b.memo || b.description || sourceLabel(b.source ?? '')}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {!current && bookLines.length > 0 && canEdit && (
            <p className="mt-2 text-sm text-ink-secondary">
              Choose “Match by hand” on a bank line, then tick the book lines that make it up.
            </p>
          )}
        </section>
      </div>
    </>
  );
}
