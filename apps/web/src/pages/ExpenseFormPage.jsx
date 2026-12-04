import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, PageHeader, TextField } from '@salesnergy/ui';
import { useAuth } from '../auth/AuthContext.jsx';
import { formatAmount } from '../lib/money.js';
import { apiFieldErrors } from '../customers/common.jsx';
import {
  LoadError,
  accessState,
  noRetryOn4xx,
  useAccountChoices,
  useFinanceAccess,
} from '../finance/common.jsx';
import {
  Bars,
  MoneyAccountSelect,
  TotalsBox,
  detailState,
  useMoneyAccounts,
} from '../payments/common.jsx';
import { LineEditor } from '../payments/LineEditors.jsx';
import { expenseDraft, expenseLine, paymentErrorText, todayText } from '../payments/helpers.js';

const crumb = <Link to="/expenses">Expenses</Link>;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** New expense, or change a draft expense (route /expenses/:id/edit). */
export function ExpenseFormPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const access = useFinanceAccess();
  const canManage = access.can('finance.expense.manage');
  const existing = useQuery({
    queryKey: ['expense', id],
    queryFn: () => api.getExpense(id).then((/** @type {any} */ r) => r.data),
    enabled: canManage && Boolean(id),
    retry: noRetryOn4xx,
  });
  const title = id ? 'Change expense' : 'Record an expense';
  const gate = accessState({
    access,
    allowed: canManage,
    title,
    what: 'record expenses',
    breadcrumb: crumb,
  });
  if (gate) return gate;
  if (id) {
    const waiting = detailState({ query: existing, title, crumb, what: 'expense' });
    if (waiting) return waiting;
  }
  return <ExpenseForm key={existing.data?.version ?? 'new'} expense={id ? existing.data : null} />;
}

/** @param {{ expense: any }} p */
function ExpenseForm({ expense }) {
  const { api } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const accounts = useAccountChoices(true);
  const money = useMoneyAccounts(true);
  const [form, setForm] = useState({
    expenseDate: expense?.expenseDate ? String(expense.expenseDate).slice(0, 10) : todayText(),
    moneyAccountId: expense?.moneyAccountId ?? '',
    payee: expense?.payee ?? '',
    reference: expense?.reference ?? '',
    notes: expense?.notes ?? '',
  });
  const [lines, setLines] = useState(() =>
    expense?.lines?.length ? expense.lines.map(expenseLine) : [expenseLine()],
  );
  const [file, setFile] = useState(/** @type {File | null} */ (null));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [fieldErrors, setFieldErrors] = useState(/** @type {Record<string, string>} */ ({}));

  const choices = /** @type {any[]} */ (accounts.data ?? []).filter(
    (a) => a.isActive !== false && a.type === 'expense',
  );
  const moneyList = /** @type {any[]} */ (money.data ?? []);
  const chosen = moneyList.find((a) => a.id === form.moneyAccountId);
  const draft = expenseDraft(lines);
  const fileTooBig = Boolean(file && file.size > MAX_FILE_BYTES);
  const ready =
    Boolean(form.expenseDate && form.moneyAccountId && form.payee.trim()) &&
    draft.ok &&
    !fileTooBig;

  /** @param {Partial<typeof form>} change */
  const set = (change) => setForm((f) => ({ ...f, ...change }));

  async function save() {
    setBusy(true);
    setProblem('');
    setFieldErrors({});
    try {
      /** @type {string | undefined} */
      let receiptFileId;
      if (file) {
        const up = /** @type {any} */ (
          await api.uploadFile(file, {
            module: 'expense',
            visibility: 'private',
            ...(expense ? { recordId: expense.id } : {}),
          })
        );
        receiptFileId = up?.file?.id ?? up?.data?.id;
      }
      const body = {
        expenseDate: form.expenseDate,
        moneyAccountId: form.moneyAccountId,
        payee: form.payee.trim(),
        reference: form.reference.trim() || null,
        notes: form.notes.trim() || null,
        lines: draft.lines,
        ...(receiptFileId ? { receiptFileId } : {}),
      };
      const r = /** @type {any} */ (
        expense
          ? await api.updateExpense(expense.id, { version: expense.version, ...body })
          : await api.createExpense(body)
      );
      queryClient.invalidateQueries({ queryKey: ['expenses'] });
      queryClient.invalidateQueries({ queryKey: ['expense'] });
      navigate(`/expenses/${(r?.data ?? r)?.id ?? expense?.id}`);
    } catch (err) {
      setFieldErrors(apiFieldErrors(err));
      setProblem(paymentErrorText(err));
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title={expense ? `Change ${expense.number || 'draft expense'}` : 'Record an expense'}
        breadcrumb={crumb}
      />
      <p className="mb-4 text-ink-secondary">
        Spending paid straight from cash, bank or petty cash, without a vendor bill. It is saved as
        a draft; post it to record it in the accounts.
      </p>
      <Bars problem={problem} />
      {accounts.isError && (
        <LoadError className="mb-4" error={accounts.error} onRetry={() => accounts.refetch()} />
      )}
      {money.isError && (
        <LoadError className="mb-4" error={money.error} onRetry={() => money.refetch()} />
      )}
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) save();
        }}
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextField
            label="Paid to"
            required
            helper="Who got the money, for example a shop or a person."
            value={form.payee}
            onChange={(e) => set({ payee: e.target.value })}
            error={fieldErrors.payee}
          />
          <TextField
            label="Date"
            type="date"
            required
            value={form.expenseDate}
            onChange={(e) => set({ expenseDate: e.target.value })}
            error={fieldErrors.expenseDate}
          />
          <MoneyAccountSelect
            id="expense-money"
            label="Paid from"
            accounts={moneyList}
            value={form.moneyAccountId}
            onChange={(v) => set({ moneyAccountId: v })}
            error={fieldErrors.moneyAccountId}
            helper={chosen ? `Balance now: ${formatAmount(chosen.balance)}` : undefined}
          />
          <TextField
            label="Reference"
            helper="Optional. For example the shop's receipt number."
            value={form.reference}
            onChange={(e) => set({ reference: e.target.value })}
            error={fieldErrors.reference}
          />
        </div>
        <LineEditor
          kind="expense"
          lines={lines}
          accounts={choices}
          onChange={setLines}
          makeLine={() => expenseLine()}
        />
        <TotalsBox
          live
          rows={[
            ['Before tax', formatAmount(draft.net)],
            ['Input tax', formatAmount(draft.tax)],
            ['Total paid', formatAmount(draft.total), true],
          ]}
        />
        {(fieldErrors.lines || draft.error) && (
          <p className="text-sm font-bold text-error">{fieldErrors.lines || draft.error}</p>
        )}
        <div>
          <label htmlFor="expense-file" className="mb-1 block font-bold">
            Receipt photo or file
          </label>
          <input
            id="expense-file"
            type="file"
            accept="image/*,application/pdf"
            className="block min-h-[44px] w-full text-base"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          <p className="mt-1 text-sm text-ink-secondary">
            Optional. The file is kept private.
            {expense?.receiptFileId && !file
              ? ' A file is already attached; choose one to replace it.'
              : ''}
          </p>
          {fileTooBig && (
            <p className="mt-1 text-sm font-bold text-error">The file must be 10 MB or smaller.</p>
          )}
        </div>
        <TextField
          label="Notes"
          helper="Optional."
          value={form.notes}
          onChange={(e) => set({ notes: e.target.value })}
          error={fieldErrors.notes}
        />
        <div className="flex flex-wrap gap-3">
          <Button type="submit" busy={busy} busyText="Saving…" disabled={!ready}>
            Save expense
          </Button>
          <Link to={expense ? `/expenses/${expense.id}` : '/expenses'} className="self-center">
            Cancel
          </Link>
        </div>
      </form>
    </>
  );
}
