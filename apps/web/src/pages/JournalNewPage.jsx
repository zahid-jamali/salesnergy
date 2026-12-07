import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Button, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { errorMessage } from '../lib/forms.js';
import { formatAmount } from '../lib/money.js';
import { apiFieldErrors } from '../customers/common.jsx';
import {
  AccountSelect,
  LoadError,
  accessState,
  useAccountChoices,
  useFinanceAccess,
} from '../finance/common.jsx';
import { differenceSentence, emptyLine, journalDraft, todayIso } from '../finance/helpers.js';

const crumb = <Link to="/finance/journals">Journals</Link>;

/**
 * Manual journal (goal 19). Live debit and credit totals in exact decimals; "Post journal" stays off
 * until they balance. The server checks everything again and posts immediately.
 */
export function JournalNewPage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const access = useFinanceAccess();
  const canPost = access.can('finance.journal.post');
  const accounts = useAccountChoices(canPost);
  const [date, setDate] = useState(todayIso());
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState(() => [emptyLine(), emptyLine()]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [fieldErrors, setFieldErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const requestKeys = useRef(new Map());

  const gate = accessState({
    access,
    allowed: canPost,
    title: 'New journal',
    what: 'post journals',
    breadcrumb: crumb,
  });
  if (gate) return gate;

  const draft = journalDraft(lines);
  const memoOk = memo.trim().length >= 3;
  const ready = draft.ok && memoOk && Boolean(date);

  /** @param {number} i @param {Partial<import('../finance/helpers.js').DraftLine>} change */
  function setLine(i, change) {
    setLines((ls) => ls.map((l, n) => (n === i ? { ...l, ...change } : l)));
  }

  async function save() {
    setBusy(true);
    setProblem('');
    setFieldErrors({});
    try {
      const body = { date, memo: memo.trim(), lines: draft.lines };
      const draftKey = JSON.stringify(body);
      if (!requestKeys.current.has(draftKey))
        requestKeys.current.set(draftKey, crypto.randomUUID());
      const r = /** @type {any} */ (
        await api.createJournal(body, requestKeys.current.get(draftKey))
      );
      queryClient.invalidateQueries({ queryKey: ['journals'] });
      navigate(`/finance/journals/${r?.data?.id ?? ''}`);
    } catch (err) {
      setFieldErrors(apiFieldErrors(err));
      setProblem(errorMessage(err));
      setBusy(false);
    }
  }

  const choices = /** @type {any[]} */ (accounts.data ?? []).filter((a) => a.isActive !== false);

  return (
    <>
      <PageHeader title="New journal" breadcrumb={crumb} />
      <p className="mb-4 text-ink-secondary">
        Use a manual journal for corrections and opening balances. It is posted at once and can only
        be undone with a reversal.
      </p>
      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem}
        </MessageBar>
      )}
      {accounts.isError && (
        <LoadError className="mb-4" error={accounts.error} onRetry={() => accounts.refetch()} />
      )}
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) save();
        }}
      >
        <div className="flex flex-wrap gap-4">
          <TextField
            label="Date"
            type="date"
            required
            className="basis-48"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            error={fieldErrors.date}
          />
          <TextField
            label="What is it for?"
            required
            className="min-w-0 flex-1 basis-64"
            helper="For example: opening bank balance."
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            error={fieldErrors.memo}
          />
        </div>

        <fieldset className="border border-separator p-3">
          <legend className="px-1 font-bold">Lines</legend>
          <ol className="flex flex-col gap-3">
            {lines.map((l, i) => (
              <li
                key={l.key}
                className="grid grid-cols-2 gap-2 border-b border-separator pb-3 sm:grid-cols-[3fr_1fr_1fr_auto]"
              >
                <div className="col-span-2 sm:col-span-1">
                  <AccountSelect
                    ariaLabel={`Account, line ${i + 1}`}
                    value={l.accountId}
                    accounts={choices}
                    onChange={(id) => setLine(i, { accountId: id })}
                  />
                  <input
                    aria-label={`Note, line ${i + 1}`}
                    placeholder="Note (optional)"
                    className="mt-2 min-h-[44px] w-full border border-line bg-page px-2 text-base"
                    value={l.memo}
                    onChange={(e) => setLine(i, { memo: e.target.value })}
                  />
                </div>
                <input
                  aria-label={`Debit, line ${i + 1}`}
                  placeholder="Debit"
                  inputMode="decimal"
                  autoComplete="off"
                  className="min-h-[44px] w-full border border-line bg-page px-2 text-end text-base"
                  value={l.debit}
                  onChange={(e) =>
                    setLine(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })
                  }
                />
                <input
                  aria-label={`Credit, line ${i + 1}`}
                  placeholder="Credit"
                  inputMode="decimal"
                  autoComplete="off"
                  className="min-h-[44px] w-full border border-line bg-page px-2 text-end text-base"
                  value={l.credit}
                  onChange={(e) =>
                    setLine(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })
                  }
                />
                <Button
                  type="button"
                  variant="link"
                  disabled={lines.length <= 2}
                  onClick={() => setLines((ls) => ls.filter((_, n) => n !== i))}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ol>
          <Button
            type="button"
            variant="secondary"
            className="mt-3"
            onClick={() => setLines((ls) => [...ls, emptyLine()])}
          >
            Add line
          </Button>
        </fieldset>

        <dl
          className="ms-auto grid w-full max-w-sm grid-cols-2 gap-x-4 gap-y-1 border border-line p-3"
          aria-live="polite"
        >
          <dt>Total debits</dt>
          <dd className="text-end">{formatAmount(draft.debit)}</dd>
          <dt>Total credits</dt>
          <dd className="text-end">{formatAmount(draft.credit)}</dd>
          <dt className="col-span-2 font-bold">{differenceSentence(draft.difference)}</dt>
        </dl>
        {(draft.error || fieldErrors.lines) && (
          <p className="text-sm font-bold text-error">{fieldErrors.lines || draft.error}</p>
        )}
        {!memoOk && memo && (
          <p className="text-sm font-bold text-error">Write what this journal is for.</p>
        )}

        <div className="flex flex-wrap gap-3">
          <Button type="submit" busy={busy} busyText="Posting…" disabled={!ready}>
            Post journal
          </Button>
          <Link to="/finance/journals" className="self-center">
            Cancel
          </Link>
        </div>
      </form>
    </>
  );
}
