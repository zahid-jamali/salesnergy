// @ts-check
// Goal 21 reports (docs/planning/goal-21-plan.md, decisions 1, 3-8). Read-only: every report runs in one
// tenant transaction and never writes. Amounts are base-currency text; sums come from SQL numeric and
// are combined with decimal.js, never JavaScript numbers. Each report returns `{ data, csv }`, where csv
// is the flat table the routes send for `format=csv`.
import Decimal from 'decimal.js';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import * as repo from './repository.js';
import { createAccountingService } from '../accounting/service.js';

/** @typedef {import('knex').Knex.Transaction} Trx */
/** @typedef {{ tenantId: string, userId: string }} AuthContext */
/** @typedef {{ headers: string[], rows: unknown[][], name: string[] }} CsvTable */

/** Most lines a line-by-line report returns; beyond this the user picks a shorter range. */
export const MAX_REPORT_LINES = 10000;

const ReportDecimal = Decimal.clone({ precision: 40 });
const D = (/** @type {Decimal.Value} */ v) => new ReportDecimal(v);
const fix = (/** @type {Decimal} */ v) => v.toFixed(2);
const ZERO = '0.00';

const BUCKETS = /** @type {const} */ ([
  'current',
  'days1to30',
  'days31to60',
  'days61to90',
  'over90',
]);
const BUCKET_LABELS = ['Current', '1-30 days', '31-60 days', '61-90 days', 'Over 90 days'];

const SOURCE_LABELS = /** @type {Record<string, string>} */ ({
  manual: 'Manual journals',
  invoice: 'Invoices',
  credit_note: 'Credit notes',
  reversal: 'Reversals and voids',
  receipt: 'Customer receipts',
  cheque_clearing: 'Cheques cleared',
  money_transfer: 'Transfers between accounts',
  bill: 'Vendor bills',
  vendor_payment: 'Vendor payments',
  expense: 'Expenses',
  bank_adjustment: 'Bank adjustments',
});
const sourceLabel = (/** @type {string} */ s) => SOURCE_LABELS[s] ?? s;

const tooLarge = () =>
  new AppError(
    'REPORT_TOO_LARGE',
    422,
    `This report has more than ${MAX_REPORT_LINES} lines. Choose a shorter date range.`,
  );

/** Sum of text amounts. @param {Array<string>} values */
const sum = (values) => values.reduce((a, v) => a.plus(v), D(0));

/** Natural balance: income, liability and equity are shown credit-positive. @param {string} type @param {Decimal.Value} net */
const natural = (type, net) =>
  type === 'asset' || type === 'expense' ? fix(D(net)) : fix(D(net).neg());

/** First day of the fiscal year a date falls in. @param {string} date @param {number} startMonth */
const fiscalYearStart = (date, startMonth) => {
  const [y, m] = date.split('-').map(Number);
  const year = m >= startMonth ? y : y - 1;
  return `${year}-${String(startMonth).padStart(2, '0')}-01`;
};

/** @param {{ db: import('knex').Knex }} deps */
export function createReportsService({ db }) {
  const accounting = createAccountingService({ db });
  /**
   * @template T
   * @param {AuthContext} auth @param {(trx: Trx, currency: string, startMonth: number) => Promise<T>} fn
   */
  const inTenant = (auth, fn) =>
    runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () =>
      withTenant(
        db,
        async (trx) => {
          const profile = await repo.companyProfile(trx);
          return fn(trx, profile?.base_currency ?? 'PKR', profile?.fiscal_year_start_month ?? 7);
        },
        { isolationLevel: 'repeatable read', readOnly: true },
      ),
    );

  /** @param {Trx} trx @param {string | undefined} from @param {string} to */
  async function profitRows(trx, from, to) {
    const rows = await repo.accountNets(trx, { from, to, types: ['income', 'expense'] });
    return rows.map((r) => ({ ...r, amount: natural(r.type, r.net) }));
  }

  /** @param {Array<{ type: string, amount: string }>} rows */
  const profitOf = (rows) => {
    const income = sum(rows.filter((r) => r.type === 'income').map((r) => r.amount));
    const expense = sum(rows.filter((r) => r.type === 'expense').map((r) => r.amount));
    return {
      totalIncome: fix(income),
      totalExpense: fix(expense),
      netProfit: fix(income.minus(expense)),
    };
  };

  return {
    /** @param {AuthContext} auth @param {{ kind: 'customer' | 'vendor' | 'money', search: string }} q */
    options: (auth, q) => inTenant(auth, (trx) => repo.reportOptions(trx, q)),

    /** @param {AuthContext} auth @param {{ asOf: string }} q */
    async trialBalance(auth, q) {
      const { data } = await accounting.trialBalance(auth, q);
      return {
        data,
        csv: {
          name: ['trial-balance', q.asOf],
          headers: ['Code', 'Account', 'Debit', 'Credit'],
          rows: [
            ...data.accounts.map((a) => [a.code, a.name, a.debit, a.credit]),
            ['', 'Total', data.totalDebit, data.totalCredit],
          ],
        },
      };
    },

    /** @param {AuthContext} auth @param {{ from: string, to: string, compareFrom?: string, compareTo?: string }} q */
    profitAndLoss: (auth, q) =>
      inTenant(auth, async (trx, currency) => {
        const current = await profitRows(trx, q.from, q.to);
        const compare =
          q.compareFrom && q.compareTo ? await profitRows(trx, q.compareFrom, q.compareTo) : null;
        /** @type {Map<string, { accountId: string, code: string, name: string, type: string, amount: string, compareAmount: string | null }>} */
        const byId = new Map();
        for (const r of current) {
          byId.set(r.id, {
            accountId: r.id,
            code: r.code,
            name: r.name,
            type: r.type,
            amount: r.amount,
            compareAmount: compare ? ZERO : null,
          });
        }
        for (const r of compare ?? []) {
          const row = byId.get(r.id) ?? {
            accountId: r.id,
            code: r.code,
            name: r.name,
            type: r.type,
            amount: ZERO,
            compareAmount: ZERO,
          };
          row.compareAmount = r.amount;
          byId.set(r.id, row);
        }
        const rows = [...byId.values()].sort((a, b) => a.code.localeCompare(b.code));
        const data = {
          currency,
          from: q.from,
          to: q.to,
          compareFrom: q.compareFrom ?? null,
          compareTo: q.compareTo ?? null,
          income: rows.filter((r) => r.type === 'income'),
          expense: rows.filter((r) => r.type === 'expense'),
          ...profitOf(current),
          compare: compare ? profitOf(compare) : null,
        };
        const headers = ['Section', 'Code', 'Account', `Amount ${q.from} to ${q.to}`];
        if (compare) headers.push(`Amount ${q.compareFrom} to ${q.compareTo}`);
        const line = (
          /** @type {unknown[]} */ cells,
          /** @type {string | null | undefined} */ c,
        ) => (compare ? [...cells, c] : cells);
        /** @type {CsvTable} */
        const csv = {
          name: ['profit-and-loss', q.from, q.to],
          headers,
          rows: [
            ...data.income.map((r) => line(['Income', r.code, r.name, r.amount], r.compareAmount)),
            line(['Total income', '', '', data.totalIncome], data.compare?.totalIncome),
            ...data.expense.map((r) =>
              line(['Expense', r.code, r.name, r.amount], r.compareAmount),
            ),
            line(['Total expense', '', '', data.totalExpense], data.compare?.totalExpense),
            line(['Net profit', '', '', data.netProfit], data.compare?.netProfit),
          ],
        };
        return { data, csv };
      }),

    /** @param {AuthContext} auth @param {{ asOf: string }} q */
    balanceSheet: (auth, q) =>
      inTenant(auth, async (trx, currency, startMonth) => {
        const yearStart = fiscalYearStart(q.asOf, startMonth);
        const balances = await repo.accountNets(trx, {
          to: q.asOf,
          types: ['asset', 'liability', 'equity'],
        });
        const dayBefore = new Date(Date.parse(`${yearStart}T00:00:00Z`) - 864e5)
          .toISOString()
          .slice(0, 10);
        const earlier = profitOf(await profitRows(trx, undefined, dayBefore)).netProfit;
        const currentYear = profitOf(await profitRows(trx, yearStart, q.asOf)).netProfit;
        const section = (/** @type {string} */ type) =>
          balances
            .filter((r) => r.type === type)
            .map((r) => ({
              accountId: r.id,
              code: r.code,
              name: r.name,
              amount: natural(type, r.net),
            }));
        const assets = section('asset');
        const liabilities = section('liability');
        /** @type {Array<{ accountId: string | null, code: string | null, name: string, amount: string }>} */
        const equity = section('equity');
        if (!D(earlier).isZero()) {
          equity.push({
            accountId: null,
            code: null,
            name: 'Profit from earlier years',
            amount: earlier,
          });
        }
        equity.push({
          accountId: null,
          code: null,
          name: 'Current year profit',
          amount: currentYear,
        });
        const totalAssets = sum(assets.map((r) => r.amount));
        const totalLiabilities = sum(liabilities.map((r) => r.amount));
        const totalEquity = sum(equity.map((r) => r.amount));
        const both = totalLiabilities.plus(totalEquity);
        const data = {
          currency,
          asOf: q.asOf,
          fiscalYearStart: yearStart,
          assets,
          liabilities,
          equity,
          totalAssets: fix(totalAssets),
          totalLiabilities: fix(totalLiabilities),
          totalEquity: fix(totalEquity),
          totalLiabilitiesAndEquity: fix(both),
          balanced: totalAssets.eq(both),
        };
        /** @param {string} s @param {typeof equity} rows */
        const part = (s, rows) => rows.map((r) => [s, r.code ?? '', r.name, r.amount]);
        /** @type {CsvTable} */
        const csv = {
          name: ['balance-sheet', q.asOf],
          headers: ['Section', 'Code', 'Account', `Balance on ${q.asOf}`],
          rows: [
            ...part('Assets', assets),
            ['Total assets', '', '', data.totalAssets],
            ...part('Liabilities', liabilities),
            ['Total liabilities', '', '', data.totalLiabilities],
            ...part('Equity', equity),
            ['Total equity', '', '', data.totalEquity],
            ['Total liabilities and equity', '', '', data.totalLiabilitiesAndEquity],
          ],
        };
        return { data, csv };
      }),

    /** @param {AuthContext} auth @param {{ from: string, to: string }} q */
    cashFlow: (auth, q) =>
      inTenant(auth, async (trx, currency) => {
        const opening = await repo.moneyBalanceBefore(trx, q.from);
        const groups = (await repo.moneyBySource(trx, q.from, q.to)).map((g) => ({
          source: g.source,
          label: sourceLabel(g.source),
          inflow: g.inflow,
          outflow: g.outflow,
          net: g.net,
        }));
        const net = sum(groups.map((g) => g.net));
        const data = {
          currency,
          from: q.from,
          to: q.to,
          openingBalance: opening,
          groups,
          totalInflow: fix(sum(groups.map((g) => g.inflow))),
          totalOutflow: fix(sum(groups.map((g) => g.outflow))),
          netChange: fix(net),
          closingBalance: fix(D(opening).plus(net)),
        };
        /** @type {CsvTable} */
        const csv = {
          name: ['cash-flow', q.from, q.to],
          headers: ['Source', 'Money in', 'Money out', 'Net'],
          rows: [
            ['Opening balance', '', '', data.openingBalance],
            ...groups.map((g) => [g.label, g.inflow, g.outflow, g.net]),
            ['Total', data.totalInflow, data.totalOutflow, data.netChange],
            ['Closing balance', '', '', data.closingBalance],
          ],
        };
        return { data, csv };
      }),

    /** @param {AuthContext} auth @param {{ asOf: string }} q */
    arAgeing: (auth, q) =>
      inTenant(auth, async (trx, currency) =>
        ageing('ar-ageing', 'Customer', currency, q.asOf, await repo.openInvoices(trx, q.asOf)),
      ),

    /** @param {AuthContext} auth @param {{ asOf: string }} q */
    apAgeing: (auth, q) =>
      inTenant(auth, async (trx, currency) =>
        ageing('ap-ageing', 'Vendor', currency, q.asOf, await repo.openBills(trx, q.asOf)),
      ),

    /** @param {AuthContext} auth @param {{ customerId: string, from: string, to: string }} q */
    customerStatement: (auth, q) =>
      inTenant(auth, async (trx, currency) => {
        const customer = await repo.getCustomer(trx, q.customerId);
        if (!customer) throw new AppError('NOT_FOUND', 404, 'This customer was not found.');
        const s = await repo.partyStatement(trx, {
          party: 'customer',
          partyId: customer.id,
          keys: ['receivable', 'customer_advances'],
          sign: 1,
          from: q.from,
          to: q.to,
          limit: MAX_REPORT_LINES,
        });
        return statement('customer-statement', { customer }, currency, q, s, 1);
      }),

    /** @param {AuthContext} auth @param {{ vendorId: string, from: string, to: string }} q */
    vendorStatement: (auth, q) =>
      inTenant(auth, async (trx, currency) => {
        const vendor = await repo.getVendor(trx, q.vendorId);
        if (!vendor) throw new AppError('NOT_FOUND', 404, 'This vendor was not found.');
        const s = await repo.partyStatement(trx, {
          party: 'vendor',
          partyId: vendor.id,
          keys: ['payable'],
          sign: -1,
          from: q.from,
          to: q.to,
          limit: MAX_REPORT_LINES,
        });
        return statement('vendor-statement', { vendor }, currency, q, s, -1);
      }),

    /** @param {AuthContext} auth @param {{ accountId: string, from: string, to: string }} q */
    cashBook: (auth, q) =>
      inTenant(auth, async (trx, currency) => {
        const account = await repo.getMoneyAccount(trx, q.accountId);
        if (!account)
          throw new AppError('NOT_FOUND', 404, 'This cash or bank account was not found.');
        const b = await repo.accountBook(trx, { ...q, limit: MAX_REPORT_LINES });
        if (b.rows.length > MAX_REPORT_LINES) throw tooLarge();
        const lines = b.rows.map((/** @type {any} */ r) => ({
          entryId: r.entry_id,
          number: r.number,
          date: r.entry_date,
          source: r.source,
          memo: r.memo,
          moneyIn: r.debit,
          moneyOut: r.credit,
          balance: r.running,
        }));
        const data = {
          currency,
          account: {
            id: account.id,
            code: account.code,
            name: account.name,
            kind: account.money_kind,
          },
          from: q.from,
          to: q.to,
          openingBalance: b.opening,
          lines,
          totalIn: b.debit,
          totalOut: b.credit,
          closingBalance: fix(D(b.opening).plus(b.debit).minus(b.credit)),
        };
        /** @type {CsvTable} */
        const csv = {
          name: [
            account.money_kind === 'bank' ? 'bank-book' : 'cash-book',
            account.code,
            q.from,
            q.to,
          ],
          headers: ['Date', 'Journal', 'Type', 'Details', 'Money in', 'Money out', 'Balance'],
          rows: [
            ['', '', '', 'Opening balance', '', '', data.openingBalance],
            ...lines.map((l) => [
              l.date,
              l.number,
              sourceLabel(l.source),
              l.memo,
              l.moneyIn,
              l.moneyOut,
              l.balance,
            ]),
            ['', '', '', 'Total', data.totalIn, data.totalOut, data.closingBalance],
          ],
        };
        return { data, csv };
      }),

    /** @param {AuthContext} auth @param {{ from: string, to: string }} q */
    dayBook: (auth, q) =>
      inTenant(auth, async (trx, currency) => {
        const b = await repo.dayBook(trx, { ...q, limit: MAX_REPORT_LINES });
        if (b.rows.length > MAX_REPORT_LINES) throw tooLarge();
        const lines = b.rows.map((/** @type {any} */ r) => ({
          entryId: r.entry_id,
          number: r.number,
          date: r.entry_date,
          source: r.source,
          status: r.status,
          memo: r.memo,
          accountId: r.account_id,
          accountCode: r.account_code,
          accountName: r.account_name,
          debit: r.debit,
          credit: r.credit,
        }));
        const data = {
          currency,
          from: q.from,
          to: q.to,
          entryCount: b.entries,
          lines,
          totalDebit: b.debit,
          totalCredit: b.credit,
        };
        /** @type {CsvTable} */
        const csv = {
          name: ['day-book', q.from, q.to],
          headers: [
            'Date',
            'Journal',
            'Type',
            'Details',
            'Account code',
            'Account',
            'Debit',
            'Credit',
          ],
          rows: [
            ...lines.map((l) => [
              l.date,
              l.number,
              sourceLabel(l.source),
              l.memo,
              l.accountCode,
              l.accountName,
              l.debit,
              l.credit,
            ]),
            ['', '', '', 'Total', '', '', data.totalDebit, data.totalCredit],
          ],
        };
        return { data, csv };
      }),

    /** @param {AuthContext} auth @param {{ from: string, to: string }} q */
    salesTax: (auth, q) =>
      inTenant(auth, async (trx, currency) => {
        const out = await repo.outputTax(trx, q.from, q.to);
        const inp = await repo.inputTax(trx, q.from, q.to);
        /** @type {Map<string, { month: string, rate: string, outputTaxable: Decimal, outputTax: Decimal, inputTaxable: Decimal, inputTax: Decimal }>} */
        const map = new Map();
        const row = (/** @type {{ month: string, rate: string }} */ r) => {
          const key = `${r.month}|${D(r.rate).toFixed(2)}`;
          if (!map.has(key)) {
            map.set(key, {
              month: r.month,
              rate: D(r.rate).toFixed(2),
              outputTaxable: D(0),
              outputTax: D(0),
              inputTaxable: D(0),
              inputTax: D(0),
            });
          }
          return /** @type {NonNullable<ReturnType<typeof map.get>>} */ (map.get(key));
        };
        for (const r of out) {
          const x = row(r);
          x.outputTaxable = x.outputTaxable.plus(r.taxable);
          x.outputTax = x.outputTax.plus(r.tax);
        }
        for (const r of inp) {
          const x = row(r);
          x.inputTaxable = x.inputTaxable.plus(r.taxable);
          x.inputTax = x.inputTax.plus(r.tax);
        }
        const rows = [...map.values()]
          .sort((a, b) => a.month.localeCompare(b.month) || D(a.rate).cmp(b.rate))
          .map((x) => ({
            month: x.month,
            rate: x.rate,
            outputTaxable: fix(x.outputTaxable),
            outputTax: fix(x.outputTax),
            inputTaxable: fix(x.inputTaxable),
            inputTax: fix(x.inputTax),
            netTax: fix(x.outputTax.minus(x.inputTax)),
          }));
        const totals = {
          outputTaxable: fix(sum(rows.map((r) => r.outputTaxable))),
          outputTax: fix(sum(rows.map((r) => r.outputTax))),
          inputTaxable: fix(sum(rows.map((r) => r.inputTaxable))),
          inputTax: fix(sum(rows.map((r) => r.inputTax))),
          netTax: fix(sum(rows.map((r) => r.netTax))),
        };
        // The tax accounts' movement in the same range, so the consultant can tie the summary to the ledger.
        const nets = await repo.systemAccountNets(
          trx,
          ['sales_tax_payable', 'input_sales_tax'],
          q.from,
          q.to,
        );
        const ledger = {
          outputTax: fix(D(nets.sales_tax_payable ?? 0).neg()),
          inputTax: fix(D(nets.input_sales_tax ?? 0)),
        };
        const data = { currency, from: q.from, to: q.to, rows, totals, ledger };
        /** @type {CsvTable} */
        const csv = {
          name: ['sales-tax', q.from, q.to],
          headers: [
            'Month',
            'Rate %',
            'Sales (taxable)',
            'Output tax',
            'Purchases (taxable)',
            'Input tax',
            'Net tax',
          ],
          rows: [
            ...rows.map((r) => [
              r.month,
              r.rate,
              r.outputTaxable,
              r.outputTax,
              r.inputTaxable,
              r.inputTax,
              r.netTax,
            ]),
            [
              'Total',
              '',
              totals.outputTaxable,
              totals.outputTax,
              totals.inputTaxable,
              totals.inputTax,
              totals.netTax,
            ],
          ],
        };
        return { data, csv };
      }),

    /** @param {AuthContext} auth @param {{ from: string, to: string }} q */
    withholding: (auth, q) =>
      inTenant(auth, async (trx, currency) => {
        const map = (/** @type {any[]} */ rows) =>
          rows.map((r) => ({
            month: r.month,
            partyId: r.party_id,
            partyName: r.party_name,
            amount: r.amount,
          }));
        const receivable = map(await repo.withholdingReceivable(trx, q.from, q.to));
        const payable = map(await repo.withholdingPayable(trx, q.from, q.to));
        const data = {
          currency,
          from: q.from,
          to: q.to,
          receivable,
          payable,
          totalReceivable: fix(sum(receivable.map((r) => r.amount))),
          totalPayable: fix(sum(payable.map((r) => r.amount))),
        };
        /** @type {CsvTable} */
        const csv = {
          name: ['withholding', q.from, q.to],
          headers: ['Type', 'Month', 'Party', 'Amount'],
          rows: [
            ...receivable.map((r) => ['Deducted by customer', r.month, r.partyName, r.amount]),
            ['Total deducted by customers', '', '', data.totalReceivable],
            ...payable.map((r) => ['Deducted from vendor', r.month, r.partyName, r.amount]),
            ['Total deducted from vendors', '', '', data.totalPayable],
          ],
        };
        return { data, csv };
      }),
  };
}

/**
 * @param {string} name @param {string} partyLabel @param {string} currency @param {string} asOf
 * @param {Array<{ id: string, number: string, party_id: string, party_name: string, doc_date: string, due_date: string, days: number, bucket: string, open: string }>} docs
 */
function ageing(name, partyLabel, currency, asOf, docs) {
  const empty = () => Object.fromEntries([...BUCKETS, 'total'].map((b) => [b, D(0)]));
  /** @type {Map<string, { partyId: string, partyName: string, sums: Record<string, Decimal> }>} */
  const parties = new Map();
  const totals = empty();
  for (const d of docs) {
    const p = parties.get(d.party_id) ?? {
      partyId: d.party_id,
      partyName: d.party_name,
      sums: empty(),
    };
    for (const target of [p.sums, totals]) {
      target[d.bucket] = target[d.bucket].plus(d.open);
      target.total = target.total.plus(d.open);
    }
    parties.set(d.party_id, p);
  }
  const fixAll = (/** @type {Record<string, Decimal>} */ s) =>
    Object.fromEntries(Object.entries(s).map(([k, v]) => [k, fix(v)]));
  const partyRows = [...parties.values()].map((p) => ({
    partyId: p.partyId,
    partyName: p.partyName,
    ...fixAll(p.sums),
  }));
  const data = {
    currency,
    asOf,
    parties: partyRows,
    totals: fixAll(totals),
    documents: docs.map((d) => ({
      id: d.id,
      number: d.number,
      partyId: d.party_id,
      partyName: d.party_name,
      date: d.doc_date,
      dueDate: d.due_date,
      daysOverdue: Math.max(0, Number(d.days)),
      bucket: d.bucket,
      open: d.open,
    })),
  };
  /** @type {CsvTable} */
  const csv = {
    name: [name, asOf],
    headers: [partyLabel, ...BUCKET_LABELS, 'Total'],
    rows: [
      ...partyRows.map((/** @type {any} */ p) => [
        p.partyName,
        ...BUCKETS.map((b) => p[b]),
        p.total,
      ]),
      ['Total', ...BUCKETS.map((b) => data.totals[b]), data.totals.total],
    ],
  };
  return { data, csv };
}

/**
 * @param {string} name @param {Record<string, { id: string, name: string }>} party
 * @param {string} currency @param {{ from: string, to: string }} q
 * @param {{ rows: any[], opening: string, debit: string, credit: string }} s @param {1 | -1} sign
 */
function statement(name, party, currency, q, s, sign) {
  if (s.rows.length > MAX_REPORT_LINES) throw tooLarge();
  const lines = s.rows.map((r) => ({
    entryId: r.entry_id,
    number: r.number,
    date: r.entry_date,
    source: r.source,
    documentType: r.doc_source,
    documentNumber: r.doc_number,
    memo: r.memo,
    debit: r.debit,
    credit: r.credit,
    balance: r.running,
  }));
  const movement = sign === 1 ? D(s.debit).minus(s.credit) : D(s.credit).minus(s.debit);
  const [partyName] = Object.values(party);
  const data = {
    currency,
    ...party,
    from: q.from,
    to: q.to,
    openingBalance: s.opening,
    lines,
    totalDebit: s.debit,
    totalCredit: s.credit,
    closingBalance: fix(D(s.opening).plus(movement)),
  };
  /** @type {CsvTable} */
  const csv = {
    name: [name, q.from, q.to],
    headers: ['Date', 'Document', 'Type', 'Details', 'Debit', 'Credit', 'Balance'],
    rows: [
      [q.from, '', '', `Opening balance - ${partyName.name}`, '', '', data.openingBalance],
      ...lines.map((l) => [
        l.date,
        l.documentNumber ?? l.number,
        sourceLabel(l.source),
        l.memo,
        l.debit,
        l.credit,
        l.balance,
      ]),
      [q.to, '', '', 'Closing balance', data.totalDebit, data.totalCredit, data.closingBalance],
    ],
  };
  return { data, csv };
}
