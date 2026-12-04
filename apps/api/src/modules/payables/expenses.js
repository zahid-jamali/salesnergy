// @ts-check
// Expenses (goal 20 part 2, decisions 7, 9 and 10): direct spending without a vendor bill.
// Rules:
// - finance.expense.view / manage are unscoped; approving one above the company approval limit needs
//   finance.payable.approve, by someone who did not create, last edit or submit it.
// - Lines go to expense (or non-control asset) accounts; amounts are net, input tax on top.
// - Post: Dr each line account, Dr Input Sales Tax, Cr the money account = total, under checkMoneyOut (cash
//   and petty cash never go below zero).
// - The receipt file is the uploader's own file, linked privately to the expense: seen by people with
//   finance.expense.view (files/service.js) or the uploader's file scope. One file, one expense.
// - Void (reason required): drafts just become void; a posted expense has its journal reversed.
import { AppError } from '../../lib/errors.js';
import { postEntry, reverseEntry, todayInKarachi } from '../accounting/posting.js';
import { checkMoneyOut, getMoneyAccount } from '../accounting/money-lock.js';
import {
  D,
  baseCurrency,
  checkLineAccounts,
  conflict,
  debitsByAccount,
  invalidStatus,
  later,
  lineAmounts,
  needsApproval,
  postingAccounts,
  selfApproval,
  sumLines,
  trimText,
} from './common.js';
import * as repo from './repository.js';

/** @typedef {import('./common.js').AuthContext} AuthContext */
/** @typedef {import('./common.js').RequestMeta} RequestMeta */
/** @typedef {import('./common.js').Trx} Trx */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').createExpenseSchema>} CreateInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').updateExpenseSchema>} UpdateInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').expenseListQuerySchema>} ListQuery */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').expenseLineSchema>} LineInput */
/** @typedef {ReturnType<typeof import('./common.js').createContext>} Ctx */

const notFound = () => new AppError('NOT_FOUND', 404, 'This expense was not found.');
const fileNotFound = () => new AppError('FILE_NOT_FOUND', 404, 'This file was not found.');

/** @param {any} e @param {string | null} limit */
const publicExpense = (e, limit) => ({
  id: e.id,
  number: e.number,
  status: e.status,
  expenseDate: e.expense_date,
  moneyAccountId: e.money_account_id,
  moneyAccountCode: e.money_account_code,
  moneyAccountName: e.money_account_name,
  moneyKind: e.money_kind,
  payee: e.payee,
  reference: e.reference ?? null,
  notes: e.notes ?? null,
  receiptFileId: e.receipt_file_id ?? null,
  receiptFileName: e.receipt_file_name ?? null,
  currency: trimText(e.currency),
  subtotal: e.subtotal,
  taxTotal: e.tax_total,
  grandTotal: e.grand_total,
  needsApproval: needsApproval(limit, e.grand_total),
  submittedBy: e.submitted_by ?? null,
  submittedAt: e.submitted_at ?? null,
  approvedBy: e.approved_by ?? null,
  approvedAt: e.approved_at ?? null,
  journalEntryId: e.journal_entry_id ?? null,
  journalNumber: e.journal_number ?? null,
  postedAt: e.posted_at ?? null,
  voidedAt: e.voided_at ?? null,
  voidReason: e.void_reason ?? null,
  createdBy: e.created_by ?? null,
  updatedBy: e.updated_by ?? null,
  version: e.version,
  createdAt: e.created_at,
  updatedAt: e.updated_at,
});

/** @param {Ctx} ctx */
export function createExpenseService(ctx) {
  const { inTenant, audit } = ctx;

  /** @param {Trx} trx @param {string} id */
  async function loadExpense(trx, id) {
    const e = await repo.getExpense(trx, id);
    if (!e) throw notFound();
    const limit = await repo.getApprovalLimit(trx);
    const lines = await repo.getExpenseLines(trx, id, e.lines_revision);
    return {
      ...publicExpense(e, limit),
      lines: lines.map((l) => ({
        id: l.id,
        position: l.position,
        accountId: l.account_id,
        accountCode: l.account_code,
        accountName: l.account_name,
        description: l.description ?? null,
        amount: l.amount,
        taxRate: l.tax_rate,
        taxAmount: l.tax_amount,
        totalAmount: l.total_amount,
      })),
    };
  }

  /** @param {LineInput[]} lines */
  function priced(lines) {
    const rows = lines.map((l) => ({ ...l, ...lineAmounts('1', l.amount, l.taxRate) }));
    return { rows, totals: sumLines(rows) };
  }

  /** @param {Trx} trx @param {AuthContext} auth @param {string} expenseId @param {number} revision @param {ReturnType<typeof priced>['rows']} rows */
  const insertLines = (trx, auth, expenseId, revision, rows) =>
    repo.insertExpenseLines(
      trx,
      rows.map((l, i) => ({
        tenant_id: auth.tenantId,
        expense_id: expenseId,
        revision,
        position: i + 1,
        account_id: l.accountId,
        description: l.description,
        amount: l.amount,
        tax_rate: l.taxRate,
        tax_amount: l.tax,
        total_amount: l.total,
      })),
    );

  /**
   * The receipt file: the user's own, not deleted, not on another record. Tagged as this expense's
   * private file. @param {Trx} trx @param {AuthContext} auth @param {string} fileId @param {string} expenseId
   */
  async function attachFile(trx, auth, fileId, expenseId) {
    const file = await repo.lockFile(trx, fileId);
    if (!file || file.deleted_at) throw fileNotFound();
    if (file.user_id !== auth.userId) {
      throw new AppError('FORBIDDEN', 403, 'You can only add files you uploaded yourself.');
    }
    const own = file.module === 'expense' && file.record_id === expenseId;
    if ((file.module !== null && !own) || (await repo.fileOfOtherExpense(trx, fileId, expenseId))) {
      throw new AppError(
        'FILE_BELONGS_ELSEWHERE',
        409,
        'This file belongs to something else. Upload it again for this expense.',
      );
    }
    await repo.tagFileForExpense(trx, fileId, expenseId);
  }

  /** @param {Trx} trx @param {string} id @param {number} version */
  async function lockedExpense(trx, id, version) {
    const e = await repo.lockExpense(trx, id);
    if (!e) throw notFound();
    if (e.version !== version) throw conflict('expense');
    return e;
  }

  return {
    /** @param {AuthContext} auth @param {ListQuery} q */
    list: (auth, q) =>
      inTenant(auth, async (trx) => {
        const limit = await repo.getApprovalLimit(trx);
        const { rows, total } = await repo.listExpenses(trx, q);
        return {
          data: rows.map((r) => publicExpense(r, limit)),
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {string} id */
    get: (auth, id) => inTenant(auth, (trx) => loadExpense(trx, id)),

    /** @param {AuthContext} auth @param {CreateInput} input @param {RequestMeta} meta */
    create: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        await getMoneyAccount(trx, input.moneyAccountId);
        await checkLineAccounts(
          trx,
          input.lines.map((l) => l.accountId),
          { inventory: false },
        );
        const base = await baseCurrency(trx);
        const { rows, totals } = priced(input.lines);
        const number = await repo.nextNumber(trx, 'expense');
        const id = await repo.insertExpense(trx, {
          tenant_id: auth.tenantId,
          number,
          expense_date: input.expenseDate,
          money_account_id: input.moneyAccountId,
          payee: input.payee,
          reference: input.reference,
          notes: input.notes,
          currency: base,
          subtotal: totals.subtotal,
          tax_total: totals.tax,
          grand_total: totals.grandTotal,
          created_by: auth.userId,
          updated_by: auth.userId,
        });
        await insertLines(trx, auth, id, 1, rows);
        if (input.receiptFileId) {
          await attachFile(trx, auth, input.receiptFileId, id);
          await trx('expenses').where({ id }).update({ receipt_file_id: input.receiptFileId });
        }
        await audit(
          trx,
          auth,
          'expense.created',
          'expense',
          id,
          {
            number,
            date: input.expenseDate,
            payee: input.payee,
            moneyAccountId: input.moneyAccountId,
            grandTotal: totals.grandTotal,
            receiptFileId: input.receiptFileId,
          },
          meta,
        );
        return loadExpense(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {UpdateInput} input @param {RequestMeta} meta */
    update: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const e = await lockedExpense(trx, id, input.version);
        if (e.status !== 'draft') throw invalidStatus('Only a draft expense can be changed.');
        /** @type {Record<string, unknown>} */
        const patch = { updated_by: auth.userId };
        if (input.expenseDate !== undefined) patch.expense_date = input.expenseDate;
        if (input.moneyAccountId !== undefined) {
          await getMoneyAccount(trx, input.moneyAccountId);
          patch.money_account_id = input.moneyAccountId;
        }
        if (input.payee !== undefined) patch.payee = input.payee;
        if (input.reference !== undefined) patch.reference = input.reference;
        if (input.notes !== undefined) patch.notes = input.notes;
        if (input.receiptFileId !== undefined && input.receiptFileId !== e.receipt_file_id) {
          if (input.receiptFileId) await attachFile(trx, auth, input.receiptFileId, id);
          patch.receipt_file_id = input.receiptFileId ?? null;
        }
        /** @type {ReturnType<typeof priced> | null} */
        let next = null;
        if (input.lines) {
          await checkLineAccounts(
            trx,
            input.lines.map((l) => l.accountId),
            { inventory: false },
          );
          next = priced(input.lines);
          Object.assign(patch, {
            lines_revision: e.lines_revision + 1,
            subtotal: next.totals.subtotal,
            tax_total: next.totals.tax,
            grand_total: next.totals.grandTotal,
          });
        }
        if ((await repo.updateExpense(trx, id, e.version, patch)) !== 1) throw conflict('expense');
        if (next) await insertLines(trx, auth, id, e.lines_revision + 1, next.rows);
        await audit(
          trx,
          auth,
          'expense.updated',
          'expense',
          id,
          {
            number: e.number,
            fields: Object.keys(input).filter((k) => k !== 'version'),
            ...(next ? { grandTotal: next.totals.grandTotal } : {}),
            version: e.version + 1,
          },
          meta,
          { version: e.version, grandTotal: e.grand_total },
        );
        return loadExpense(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {{ version: number }} input @param {RequestMeta} meta */
    submit: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const e = await lockedExpense(trx, id, input.version);
        if (e.status !== 'draft') throw invalidStatus('Only a draft expense can be submitted.');
        const n = await repo.updateExpense(trx, id, e.version, {
          status: 'submitted',
          submitted_by: auth.userId,
          submitted_at: trx.fn.now(),
        });
        if (n !== 1) throw conflict('expense');
        await audit(
          trx,
          auth,
          'expense.submitted',
          'expense',
          id,
          { number: e.number, status: 'submitted', version: e.version + 1 },
          meta,
          { status: 'draft', version: e.version },
        );
        return loadExpense(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {{ version: number }} input @param {RequestMeta} meta */
    approve: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const e = await lockedExpense(trx, id, input.version);
        if (e.status !== 'submitted') {
          throw invalidStatus('This expense is not waiting for approval.');
        }
        if ([e.created_by, e.updated_by, e.submitted_by].includes(auth.userId))
          throw selfApproval();
        const n = await repo.updateExpense(trx, id, e.version, {
          status: 'approved',
          approved_by: auth.userId,
          approved_at: trx.fn.now(),
        });
        if (n !== 1) throw conflict('expense');
        await audit(
          trx,
          auth,
          'expense.approved',
          'expense',
          id,
          {
            number: e.number,
            status: 'approved',
            grandTotal: e.grand_total,
            version: e.version + 1,
          },
          meta,
          { status: 'submitted', version: e.version },
        );
        return loadExpense(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {{ version: number }} input @param {RequestMeta} meta */
    post: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const e = await lockedExpense(trx, id, input.version);
        if (!['draft', 'submitted', 'approved'].includes(e.status)) {
          throw invalidStatus('This expense is already posted or void.');
        }
        const limit = await repo.getApprovalLimit(trx);
        if (needsApproval(limit, e.grand_total) && e.status !== 'approved') {
          throw new AppError(
            'APPROVAL_REQUIRED',
            409,
            `This expense is above the approval limit of ${limit}. Submit it and ask someone else to approve it first.`,
          );
        }
        const base = await baseCurrency(trx);
        if (trimText(e.currency) !== base) {
          throw new AppError(
            'BASE_CURRENCY_CHANGED',
            409,
            `This expense is in ${trimText(e.currency)}, but the company now uses ${base}. Void it and make it again.`,
          );
        }
        const account = await getMoneyAccount(trx, e.money_account_id);
        const lines = await repo.getExpenseLines(trx, id, e.lines_revision);
        await checkLineAccounts(
          trx,
          lines.map((l) => l.account_id),
          { inventory: false },
        );
        await checkMoneyOut(trx, auth.tenantId, account, e.grand_total);
        const acc = await postingAccounts(trx, ['input_sales_tax']);
        const tax = lines.reduce((a, l) => a.plus(l.tax_amount), new D(0));
        const entry = await postEntry(
          trx,
          auth,
          {
            date: e.expense_date,
            memo: `Expense ${e.number}: ${e.payee}`,
            source: 'expense',
            sourceId: id,
            lines: [
              ...debitsByAccount(lines.map((l) => ({ accountId: l.account_id, net: l.amount }))),
              ...(tax.gt(0) ? [{ accountId: acc.input_sales_tax, debit: tax.toFixed(2) }] : []),
              { accountId: account.id, credit: e.grand_total },
            ],
          },
          meta,
        );
        const n = await repo.updateExpense(trx, id, e.version, {
          status: 'posted',
          journal_entry_id: entry.id,
          posted_at: trx.fn.now(),
          posted_by: auth.userId,
        });
        if (n !== 1) throw conflict('expense');
        await audit(
          trx,
          auth,
          'expense.posted',
          'expense',
          id,
          {
            number: e.number,
            grandTotal: e.grand_total,
            inputTax: tax.toFixed(2),
            moneyAccount: account.code,
            journalNumber: entry.number,
            version: e.version + 1,
          },
          meta,
          { status: e.status, version: e.version },
        );
        return loadExpense(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {{ version: number, reason: string }} input @param {RequestMeta} meta */
    void: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const e = await lockedExpense(trx, id, input.version);
        if (e.status === 'void') throw invalidStatus('This expense is already void.');
        if (e.status === 'posted') {
          await reverseEntry(
            trx,
            auth,
            e.journal_entry_id,
            { date: later(todayInKarachi(), e.expense_date), memo: `Void of expense ${e.number}` },
            meta,
            { fromDocument: true },
          );
        }
        const n = await repo.updateExpense(trx, id, e.version, {
          status: 'void',
          voided_at: trx.fn.now(),
          voided_by: auth.userId,
          void_reason: input.reason,
        });
        if (n !== 1) throw conflict('expense');
        await audit(
          trx,
          auth,
          'expense.voided',
          'expense',
          id,
          { number: e.number, status: 'void', reason: input.reason, version: e.version + 1 },
          meta,
          { status: e.status, version: e.version },
        );
        return loadExpense(trx, id);
      }),
  };
}
