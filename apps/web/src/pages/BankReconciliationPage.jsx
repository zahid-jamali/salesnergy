import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Fieldset, MessageBar, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatDate } from '../lib/dates.js';
import { errorMessage } from '../lib/forms.js';
import {
  CELL,
  LoadError,
  SELECT,
  accessState,
  financeCrumb,
  noRetryOn4xx,
  useFinanceAccess,
} from '../finance/common.jsx';
import { AMOUNT_INPUT, INPUT } from '../payments/common.jsx';
import { moneyAccountLabel } from '../payments/helpers.js';
import {
  csvFileProblem,
  emptyBankLine,
  isStatementClosed,
  money,
  reconDifference,
  statementDraft,
} from '../reports/helpers.js';

export const bankCrumb = (
  <>
    {financeCrumb} / <Link to="/finance/bank-reconciliation">Bank reconciliation</Link>
  </>
);

export function useBankOptions(enabled) {
  const { api, user } = useAuth();
  return useQuery({
    queryKey: ['bank-reconciliation-options', user?.id],
    queryFn: () => api.bankReconciliationOptions().then((r) => r.data),
    enabled,
    retry: noRetryOn4xx,
  });
}

/** @param {URLSearchParams} params */
const readAccountId = (params) => {
  const v = params.get('accountId') ?? '';
  return /^[0-9a-f-]{36}$/i.test(v) ? v : '';
};

/**
 * Bank account picker (bank money accounts only).
 * @param {{ id: string, value: string, onChange: (id: string) => void, accounts: any[] }} p
 */
function BankSelect({ id, value, onChange, accounts }) {
  return (
    <div className="mb-4 max-w-md">
      <label htmlFor={id} className="mb-1 block font-bold">
        Bank account
      </label>
      <select id={id} className={SELECT} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose a bank account</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {moneyAccountLabel(a)}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Bank reconciliation (goal 21): statements of one bank account. */
export function BankReconciliationPage() {
  const { api } = useAuth();
  const access = useFinanceAccess();
  const [params, setParams] = useSearchParams();
  const accountId = readAccountId(params);
  const canUse = access.can('finance.bank.reconcile');
  const moneyAccounts = useBankOptions(canUse);
  const banks = moneyAccounts.data?.banks ?? [];
  const readOnly = moneyAccounts.data?.readOnly;

  const statements = useQuery({
    queryKey: ['bank-statements', accountId],
    queryFn: () =>
      api
        .listBankStatements({ bankAccountId: accountId })
        .then((/** @type {any} */ r) => /** @type {any[]} */ (r?.data ?? [])),
    enabled: canUse && Boolean(accountId),
    placeholderData: keepPreviousData,
    retry: noRetryOn4xx,
  });

  const gate = accessState({
    access,
    allowed: canUse,
    title: 'Bank reconciliation',
    what: 'bank reconciliation',
  });
  if (gate) return gate;
  const list = /** @type {any[]} */ (statements.data ?? []);

  return (
    <>
      <PageHeader
        title="Bank reconciliation"
        breadcrumb={financeCrumb}
        actions={
          accountId && moneyAccounts.isSuccess && !readOnly ? (
            <Link
              to={`/finance/bank-reconciliation/new?accountId=${accountId}`}
              className="inline-flex min-h-[44px] items-center border border-line bg-ink px-4 font-bold text-page no-underline"
            >
              Add a statement
            </Link>
          ) : null
        }
      />
      <p className="mb-4 text-ink-secondary">
        Check that your bank statement and your books agree. Add the statement, match each bank line
        to what you recorded, then close it when the difference is zero.
      </p>
      {moneyAccounts.isError ? (
        <LoadError error={moneyAccounts.error} onRetry={() => moneyAccounts.refetch()} />
      ) : moneyAccounts.isPending ? (
        <p className="text-ink-secondary">Loading…</p>
      ) : banks.length === 0 ? (
        <p className="border border-line p-4">
          No bank accounts yet. Add one in <Link to="/finance/money-accounts">Money accounts</Link>.
        </p>
      ) : (
        <>
          <BankSelect
            id="recon-bank"
            value={accountId}
            accounts={banks}
            onChange={(v) => setParams(v ? { accountId: v } : {}, { replace: true })}
          />
          {!accountId ? (
            <p className="border border-line p-4">Choose a bank account to see its statements.</p>
          ) : statements.isError ? (
            <LoadError error={statements.error} onRetry={() => statements.refetch()} />
          ) : statements.isPending ? (
            <p className="text-ink-secondary">Loading statements…</p>
          ) : list.length === 0 ? (
            <p className="border border-line p-4">
              No statements for this account yet.{' '}
              {!readOnly && (
                <Link to={`/finance/bank-reconciliation/new?accountId=${accountId}`}>
                  Add your first statement
                </Link>
              )}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="bg-table-header">
                    <th className={`${CELL} text-start`}>Statement dates</th>
                    <th className={`${CELL} text-end`}>Opening</th>
                    <th className={`${CELL} text-end`}>Closing</th>
                    <th className={`${CELL} text-end`}>Difference</th>
                    <th className={`${CELL} text-start`}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((s) => (
                    <tr key={s.id}>
                      <td className={`${CELL} whitespace-nowrap`}>
                        <Link to={`/finance/bank-reconciliation/${s.id}`}>
                          {formatDate(s.periodStart)} to {formatDate(s.periodEnd)}
                        </Link>
                      </td>
                      <td className={`${CELL} whitespace-nowrap text-end`}>
                        {money(s.openingBalance)}
                      </td>
                      <td className={`${CELL} whitespace-nowrap text-end`}>
                        {money(s.closingBalance)}
                      </td>
                      <td className={`${CELL} whitespace-nowrap text-end`}>
                        {s.difference !== undefined || s.lines ? money(reconDifference(s)) : ''}
                      </td>
                      <td className={CELL}>{isStatementClosed(s) ? 'Closed' : 'Open'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}

/** New bank statement (goal 21): from the bank's CSV file, or lines typed by hand. */
export function BankStatementNewPage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const access = useFinanceAccess();
  const [params] = useSearchParams();
  const canUse = access.can('finance.bank.reconcile');
  const moneyAccounts = useBankOptions(canUse);
  const banks = moneyAccounts.data?.banks ?? [];
  const [head, setHead] = useState({
    moneyAccountId: readAccountId(params),
    startDate: '',
    endDate: '',
    openingBalance: '',
    closingBalance: '',
  });
  const [mode, setMode] = useState(/** @type {'csv' | 'manual'} */ ('csv'));
  const [file, setFile] = useState(/** @type {File | null} */ (null));
  const [lines, setLines] = useState(() => [emptyBankLine(), emptyBankLine(), emptyBankLine()]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const gate = accessState({
    access,
    allowed: canUse,
    title: 'Add a bank statement',
    what: 'bank reconciliation',
    breadcrumb: bankCrumb,
  });
  if (gate) return gate;
  if (moneyAccounts.isPending) return <p>Loading bank accounts…</p>;
  if (moneyAccounts.data?.readOnly) {
    return (
      <MessageBar kind="info">
        Your company subscription is suspended. Bank reconciliation is read-only.
      </MessageBar>
    );
  }

  /** @param {Partial<typeof head>} change */
  const setH = (change) => setHead((h) => ({ ...h, ...change }));
  /** @param {string} key @param {Partial<import('../reports/helpers.js').DraftBankLine>} change */
  const setLine = (key, change) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...change } : l)));

  async function save() {
    const draft = statementDraft(head, mode === 'csv' ? null : lines);
    const fileProblem = mode === 'csv' ? csvFileProblem(file) : null;
    if (!draft.ok || fileProblem) {
      setProblem(draft.error ?? fileProblem ?? '');
      return;
    }
    setBusy(true);
    setProblem('');
    try {
      const r = /** @type {any} */ (
        mode === 'csv' && file
          ? await api.uploadBankStatement(file, draft.body)
          : await api.createBankStatement(draft.body)
      );
      queryClient.invalidateQueries({ queryKey: ['bank-statements'] });
      navigate(`/finance/bank-reconciliation/${(r?.data ?? r).id}`);
    } catch (err) {
      setProblem(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Add a bank statement" breadcrumb={bankCrumb} />
      {problem && (
        <MessageBar kind="error" className="mb-4">
          {problem}
        </MessageBar>
      )}
      {moneyAccounts.isError && (
        <LoadError
          className="mb-4"
          error={moneyAccounts.error}
          onRetry={() => moneyAccounts.refetch()}
        />
      )}
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Fieldset legend="Statement">
          <BankSelect
            id="statement-bank"
            value={head.moneyAccountId}
            accounts={banks}
            onChange={(v) => setH({ moneyAccountId: v })}
          />
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
            <TextField
              label="Start date"
              type="date"
              required
              value={head.startDate}
              onChange={(e) => setH({ startDate: e.target.value })}
            />
            <TextField
              label="End date"
              type="date"
              required
              value={head.endDate}
              onChange={(e) => setH({ endDate: e.target.value })}
            />
            <TextField
              label="Opening balance"
              inputMode="decimal"
              helper="Leave blank to use the previous statement’s closing balance. Use a minus sign for an overdraft."
              value={head.openingBalance}
              onChange={(e) => setH({ openingBalance: e.target.value })}
            />
            <TextField
              label="Closing balance"
              inputMode="decimal"
              required
              value={head.closingBalance}
              onChange={(e) => setH({ closingBalance: e.target.value })}
            />
          </div>
        </Fieldset>

        <Fieldset legend="Statement lines">
          <div className="mb-4 flex flex-wrap gap-6">
            <label className="flex min-h-[44px] items-center gap-2">
              <input
                type="radio"
                name="mode"
                checked={mode === 'csv'}
                onChange={() => setMode('csv')}
              />
              Upload the CSV file from your bank
            </label>
            <label className="flex min-h-[44px] items-center gap-2">
              <input
                type="radio"
                name="mode"
                checked={mode === 'manual'}
                onChange={() => setMode('manual')}
              />
              Type the lines
            </label>
          </div>
          {mode === 'csv' ? (
            <div>
              <label htmlFor="statement-file" className="mb-1 block font-bold">
                CSV file
              </label>
              <input
                id="statement-file"
                type="file"
                accept=".csv,text/csv"
                className="block min-h-[44px] w-full"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              <p className="mt-1 text-sm text-ink-secondary">
                Columns: date, description, reference, money in, money out. Up to 2 MB.
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="bg-table-header">
                      <th className={`${CELL} text-start`}>Date</th>
                      <th className={`${CELL} text-start`}>Description</th>
                      <th className={`${CELL} text-start`}>Reference</th>
                      <th className={`${CELL} text-end`}>Money in</th>
                      <th className={`${CELL} text-end`}>Money out</th>
                      <th className={CELL}>
                        <span className="sr-only">Remove</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l, i) => (
                      <tr key={l.key}>
                        <td className={CELL}>
                          <input
                            type="date"
                            aria-label={`Line ${i + 1} date`}
                            className={INPUT}
                            value={l.date}
                            onChange={(e) => setLine(l.key, { date: e.target.value })}
                          />
                        </td>
                        <td className={`${CELL} min-w-40`}>
                          <input
                            aria-label={`Line ${i + 1} description`}
                            className={INPUT}
                            maxLength={200}
                            value={l.description}
                            onChange={(e) => setLine(l.key, { description: e.target.value })}
                          />
                        </td>
                        <td className={`${CELL} min-w-28`}>
                          <input
                            aria-label={`Line ${i + 1} reference`}
                            className={INPUT}
                            maxLength={100}
                            value={l.reference}
                            onChange={(e) => setLine(l.key, { reference: e.target.value })}
                          />
                        </td>
                        <td className={`${CELL} min-w-28`}>
                          <input
                            aria-label={`Line ${i + 1} money in`}
                            inputMode="decimal"
                            className={AMOUNT_INPUT}
                            value={l.moneyIn}
                            onChange={(e) => setLine(l.key, { moneyIn: e.target.value })}
                          />
                        </td>
                        <td className={`${CELL} min-w-28`}>
                          <input
                            aria-label={`Line ${i + 1} money out`}
                            inputMode="decimal"
                            className={AMOUNT_INPUT}
                            value={l.moneyOut}
                            onChange={(e) => setLine(l.key, { moneyOut: e.target.value })}
                          />
                        </td>
                        <td className={CELL}>
                          <Button
                            variant="link"
                            disabled={lines.length === 1}
                            onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                          >
                            Remove
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Button
                variant="secondary"
                className="mt-3"
                onClick={() => setLines((ls) => [...ls, emptyBankLine()])}
              >
                Add a line
              </Button>
            </>
          )}
        </Fieldset>
        <div>
          <Button type="submit" disabled={moneyAccounts.isError} busy={busy} busyText="Saving…">
            Save statement
          </Button>
        </div>
      </form>
    </>
  );
}
