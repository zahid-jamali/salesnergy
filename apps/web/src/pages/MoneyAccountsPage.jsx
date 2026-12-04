import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MONEY_KINDS } from '@salesnergy/shared';
import { Button, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatDate } from '../lib/dates.js';
import { formatAmount } from '../lib/money.js';
import {
  LoadError,
  SELECT,
  accessState,
  financeCrumb,
  noRetryOn4xx,
  useAccountChoices,
  useFinanceAccess,
} from '../finance/common.jsx';
import { accountLabel } from '../finance/helpers.js';
import { Bars, MoneyAccountSelect, useMoneyAccounts } from '../payments/common.jsx';
import {
  moneyAccountLabel,
  moneyKindLabel,
  paymentErrorText,
  todayText,
  transferDraft,
} from '../payments/helpers.js';

/** A fresh key so pressing "Move money" twice never moves it twice. */
const newRequestKey = () =>
  globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : undefined;

/**
 * Money accounts (goal 20): cash, bank and petty cash balances, marking an asset account as a money
 * account, and moving money between them (for example topping up petty cash).
 */
export function MoneyAccountsPage() {
  const { api } = useAuth();
  const queryClient = useQueryClient();
  const access = useFinanceAccess();
  const canView = access.can('finance.receipt.view');
  const canMove = access.can('finance.receipt.manage');
  const canMark = access.can('finance.account.manage');
  const accounts = useMoneyAccounts(canView);
  const glAccounts = useAccountChoices(canMark);
  const transfers = useQuery({
    queryKey: ['money-transfers'],
    queryFn: () => api.listMoneyTransfers({ page: 1, pageSize: 10 }),
    enabled: canView,
    retry: noRetryOn4xx,
  });
  const [open, setOpen] = useState(/** @type {null | 'move' | 'mark'} */ (null));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [move, setMove] = useState({
    fromAccountId: '',
    toAccountId: '',
    amount: '',
    date: todayText(),
    memo: '',
  });
  const [requestKey, setRequestKey] = useState(newRequestKey);
  const [mark, setMark] = useState({ accountId: '', kind: 'bank' });

  const gate = accessState({ access, allowed: canView, title: 'Money accounts', what: 'money' });
  if (gate) return gate;

  const list = /** @type {any[]} */ (accounts.data ?? []);
  const draft = transferDraft(move);
  const markable = /** @type {any[]} */ (glAccounts.data ?? []).filter(
    (a) => a.type === 'asset' && !a.isMoneyAccount && a.isActive !== false,
  );

  /** @param {null | 'move' | 'mark'} next */
  function show(next) {
    setProblem('');
    setNotice('');
    setOpen(next);
  }

  /** @param {() => Promise<unknown>} call @param {string} done */
  async function run(call, done) {
    setBusy(true);
    setProblem('');
    setNotice('');
    try {
      await call();
      setOpen(null);
      queryClient.invalidateQueries({ queryKey: ['money-accounts'] });
      queryClient.invalidateQueries({ queryKey: ['money-transfers'] });
      queryClient.invalidateQueries({ queryKey: ['gl-accounts'] });
      queryClient.invalidateQueries({ queryKey: ['journals'] });
      setNotice(done);
      return true;
    } catch (err) {
      setProblem(paymentErrorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function saveMove() {
    // The same key is kept after a failure, so trying again can never move the money twice.
    run(() => api.createMoneyTransfer({ ...draft.body, requestKey }), 'The money is moved.').then(
      (ok) => {
        if (ok) {
          setRequestKey(newRequestKey());
          setMove((m) => ({ ...m, amount: '', memo: '' }));
        }
      },
    );
  }

  function saveMark() {
    const acc = markable.find((a) => a.id === mark.accountId);
    if (!acc) return;
    run(
      () =>
        api.updateGlAccount(acc.id, {
          version: acc.version,
          isMoneyAccount: true,
          moneyKind: mark.kind,
        }),
      `${accountLabel(acc)} is now a ${moneyKindLabel(mark.kind).toLowerCase()} account.`,
    );
  }

  const moves = /** @type {any[]} */ (transfers.data?.data ?? []);

  return (
    <>
      <PageHeader title="Money accounts" breadcrumb={financeCrumb} />
      <p className="mb-4 text-ink-secondary">
        Cash, bank and petty cash. Every receipt, payment and expense goes in or out of one of
        these.
      </p>
      <Bars problem={problem} notice={notice} />

      {open === null && (canMove || canMark) && (
        <div className="mb-6 flex flex-wrap gap-2">
          {canMove && list.length >= 2 && <Button onClick={() => show('move')}>Move money</Button>}
          {canMark && (
            <Button variant="secondary" onClick={() => show('mark')}>
              Add a money account
            </Button>
          )}
        </div>
      )}

      {open === 'move' && (
        <form
          noValidate
          className="mb-6 flex flex-col gap-4 border border-line p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.ok) saveMove();
          }}
        >
          <h2 className="text-lg font-bold">Move money between accounts</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <MoneyAccountSelect
              id="move-from"
              label="From"
              accounts={list}
              value={move.fromAccountId}
              onChange={(v) => setMove((m) => ({ ...m, fromAccountId: v }))}
            />
            <MoneyAccountSelect
              id="move-to"
              label="To"
              accounts={list}
              value={move.toAccountId}
              onChange={(v) => setMove((m) => ({ ...m, toAccountId: v }))}
            />
            <TextField
              label="Amount"
              required
              inputMode="decimal"
              autoComplete="off"
              value={move.amount}
              onChange={(e) => setMove((m) => ({ ...m, amount: e.target.value }))}
            />
            <TextField
              label="Date"
              type="date"
              required
              value={move.date}
              onChange={(e) => setMove((m) => ({ ...m, date: e.target.value }))}
            />
          </div>
          <TextField
            label="Note"
            helper="Optional. For example: petty cash top-up for December."
            value={move.memo}
            onChange={(e) => setMove((m) => ({ ...m, memo: e.target.value }))}
          />
          {draft.error && (move.amount || move.fromAccountId) && (
            <p className="text-sm font-bold text-error">{draft.error}</p>
          )}
          <div className="flex flex-wrap gap-3">
            <Button type="submit" busy={busy} busyText="Moving…" disabled={!draft.ok}>
              Move money
            </Button>
            <Button variant="secondary" onClick={() => show(null)} disabled={busy}>
              Back
            </Button>
          </div>
        </form>
      )}

      {open === 'mark' && (
        <form
          noValidate
          className="mb-6 flex flex-col gap-4 border border-line p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (mark.accountId) saveMark();
          }}
        >
          <h2 className="text-lg font-bold">Add a money account</h2>
          <p className="text-ink-secondary">
            Choose an asset account from the <Link to="/finance/accounts">chart of accounts</Link>{' '}
            that holds money, such as a second bank account. Add the account there first if it is
            not listed.
          </p>
          {glAccounts.isError && (
            <LoadError error={glAccounts.error} onRetry={() => glAccounts.refetch()} />
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label htmlFor="mark-account" className="mb-1 block font-bold">
                Account
              </label>
              <select
                id="mark-account"
                className={SELECT}
                value={mark.accountId}
                onChange={(e) => setMark((m) => ({ ...m, accountId: e.target.value }))}
              >
                <option value="">Choose an account</option>
                {markable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountLabel(a)}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor="mark-kind" className="mb-1 block font-bold">
                Kind
              </label>
              <select
                id="mark-kind"
                className={SELECT}
                value={mark.kind}
                onChange={(e) => setMark((m) => ({ ...m, kind: e.target.value }))}
              >
                {MONEY_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {moneyKindLabel(k)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <Button type="submit" busy={busy} busyText="Saving…" disabled={!mark.accountId}>
              Save
            </Button>
            <Button variant="secondary" onClick={() => show(null)} disabled={busy}>
              Back
            </Button>
          </div>
        </form>
      )}

      {accounts.isError ? (
        <LoadError error={accounts.error} onRetry={() => accounts.refetch()} />
      ) : accounts.isPending ? (
        <p className="text-ink-secondary">Loading…</p>
      ) : list.length === 0 ? (
        <p className="border border-line p-4">No money accounts yet.</p>
      ) : (
        <ul className="mb-8 flex flex-col border-t border-line">
          {list.map((a) => (
            <li
              key={a.id}
              className="flex flex-wrap items-baseline gap-x-4 border-b border-line py-3"
            >
              <Link to={`/finance/ledger?accountId=${a.id}`} className="font-bold">
                {moneyAccountLabel(a)}
              </Link>
              <span className="text-ink-secondary">{moneyKindLabel(a.kind)}</span>
              <span className="ms-auto font-bold">{formatAmount(a.balance)}</span>
            </li>
          ))}
        </ul>
      )}

      <h2 className="mb-2 text-xl font-bold">Recent moves</h2>
      {transfers.isError ? (
        <LoadError error={transfers.error} onRetry={() => transfers.refetch()} />
      ) : transfers.isPending ? (
        <p className="text-ink-secondary">Loading…</p>
      ) : moves.length === 0 ? (
        <p className="text-ink-secondary">No money has been moved yet.</p>
      ) : (
        <ul className="flex flex-col border-t border-line">
          {moves.map((t) => (
            <li key={t.id} className="flex flex-wrap gap-x-4 border-b border-line py-2">
              <span>{formatDate(t.date)}</span>
              <span className="min-w-0 break-words">
                {[t.fromAccountCode, t.fromAccountName].filter(Boolean).join(' · ')} to{' '}
                {[t.toAccountCode, t.toAccountName].filter(Boolean).join(' · ')}
              </span>
              {t.memo && <span className="text-ink-secondary">{t.memo}</span>}
              <span className="ms-auto">{formatAmount(t.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
