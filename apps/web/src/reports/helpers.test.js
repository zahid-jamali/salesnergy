import { describe, expect, it } from 'vitest';
import { financeSections } from '../finance/helpers.js';
import {
  REPORTS,
  bankLineAmount,
  bankLineMatchId,
  bankLineStatus,
  bookLineAmount,
  cellValue,
  csvFileName,
  csvFileProblem,
  daysApart,
  emptyBankLine,
  findReport,
  matchSelection,
  money,
  readReportFilters,
  reconDifference,
  reportFilterProblem,
  reportFiltersToParams,
  reportQuery,
  reportRows,
  reportSections,
  statementDraft,
  suggestedMatch,
  sumAmounts,
  summaryLines,
  withholdingLabel,
} from './helpers.js';

const NOW = new Date(2026, 6, 15); // 15 July 2026
const ID = '11111111-2222-3333-4444-555555555555';
const report = (/** @type {string} */ name) => /** @type {any} */ (findReport(name));

describe('money', () => {
  it('formats exact text without floats', () => {
    expect(money('1234567.5')).toBe('1,234,567.50');
    expect(money('0.1')).toBe('0.10');
    expect(money('-20.005')).toBe('-20.01');
    expect(money('99999999999999999.99')).toBe('99,999,999,999,999,999.99');
    expect(money(null)).toBe('');
    expect(money('n/a')).toBe('n/a');
  });
  it('adds exactly and skips missing values', () => {
    expect(sumAmounts(['0.1', '0.2', undefined, 'x'])).toBe('0.30');
    expect(sumAmounts([])).toBe('0.00');
  });
});

describe('report filters', () => {
  it('defaults to this month and today', () => {
    const f = readReportFilters(new URLSearchParams(), NOW);
    expect(f.from).toBe('2026-07-01');
    expect(f.to).toBe('2026-07-15');
    expect(f.asOf).toBe('2026-07-15');
    expect(f.partyId).toBe('');
  });
  it('ignores bad values from the address bar', () => {
    const f = readReportFilters(
      new URLSearchParams('from=bad&partyId=1;drop&asOf=2026-01-31'),
      NOW,
    );
    expect(f.from).toBe('2026-07-01');
    expect(f.partyId).toBe('');
    expect(f.asOf).toBe('2026-01-31');
  });
  it('builds the query and address bar per report', () => {
    const f = { ...readReportFilters(new URLSearchParams(), NOW), partyId: ID };
    expect(reportQuery(f, report('customer-statement'))).toEqual({
      from: '2026-07-01',
      to: '2026-07-15',
      customerId: ID,
    });
    expect(reportQuery(f, report('vendor-statement')).vendorId).toBe(ID);
    expect(reportQuery(f, report('balance-sheet'))).toEqual({ asOf: '2026-07-15' });
    expect(reportFiltersToParams(f, report('balance-sheet'))).toEqual({ asOf: '2026-07-15' });
    const pl = { ...f, compareFrom: '2025-07-01', compareTo: '2025-07-15' };
    expect(reportQuery(pl, report('profit-and-loss'))).toMatchObject({ compareFrom: '2025-07-01' });
    expect(
      reportQuery({ ...pl, compareTo: '' }, report('profit-and-loss')).compareFrom,
    ).toBeUndefined();
  });
  it('explains what is missing in plain words', () => {
    const f = readReportFilters(new URLSearchParams(), NOW);
    expect(reportFilterProblem(f, report('customer-statement'))).toMatch(/Choose a customer/);
    expect(reportFilterProblem(f, report('cash-book'))).toMatch(/cash or bank/);
    expect(reportFilterProblem({ ...f, from: '2026-08-01' }, report('day-book'))).toMatch(/From/);
    expect(
      reportFilterProblem({ ...f, compareFrom: '2025-01-01' }, report('profit-and-loss')),
    ).toMatch(/both/);
    expect(reportFilterProblem(f, report('day-book'))).toBeNull();
  });
  it('names the CSV file by report and dates', () => {
    const f = readReportFilters(new URLSearchParams(), NOW);
    expect(csvFileName(report('day-book'), f)).toBe('day-book-2026-07-01-to-2026-07-15.csv');
    expect(csvFileName(report('ar-ageing'), f)).toBe('ar-ageing-2026-07-15.csv');
  });
  it('lists every report the plan names', () => {
    expect(REPORTS.map((r) => r.name)).toEqual([
      'trial-balance',
      'profit-and-loss',
      'balance-sheet',
      'cash-flow',
      'ar-ageing',
      'ap-ageing',
      'customer-statement',
      'vendor-statement',
      'cash-book',
      'day-book',
      'sales-tax',
      'withholding',
    ]);
    expect(findReport('nope')).toBeNull();
  });
});

describe('reading report data', () => {
  it('finds values under other names and nested buckets', () => {
    const col = { key: 'days1to30', label: '', keys: ['d1_30'] };
    expect(cellValue({ d1_30: '5.00' }, col)).toBe('5.00');
    expect(cellValue({ buckets: { days1to30: '7.00' } }, col)).toBe('7.00');
    expect(cellValue(null, col)).toBeUndefined();
  });
  it('accepts rows, lines or entries and flattens journals', () => {
    expect(reportRows({ rows: [{ a: 1 }] })).toEqual([{ a: 1 }]);
    expect(reportRows({ lines: [{ a: 2 }] })).toEqual([{ a: 2 }]);
    expect(reportRows(null)).toEqual([]);
    const flat = reportRows({
      entries: [
        { id: 'e1', number: 'JV-1', date: '2026-07-01', lines: [{ debit: '5' }, { credit: '5' }] },
      ],
    });
    expect(flat).toHaveLength(2);
    expect(flat[0]).toMatchObject({ number: 'JV-1', date: '2026-07-01' });
    expect(flat[1].number).toBe('');
  });
  it('reads statement sections in either shape', () => {
    const a = reportSections({
      sections: [{ key: 'income', title: 'Income', rows: [{}], total: '10' }],
    });
    expect(a[0]).toMatchObject({ key: 'income', title: 'Income', total: '10' });
    const b = reportSections({
      income: [{ amount: '1.10' }, { amount: '2.20' }],
      equity: { rows: [], total: '0' },
    });
    expect(b.map((s) => s.title)).toEqual(['Income', 'Equity']);
    expect(b[0].total).toBe('3.30');
  });
  it('labels summary totals and skips non-amounts', () => {
    const lines = summaryLines({ totals: { netProfit: '5.00', balanced: true, oddThing: '1' } });
    expect(lines.map((l) => l.label)).toEqual(['Net profit', 'Odd thing']);
    expect(summaryLines({})).toEqual([]);
  });
  it('labels withholding direction', () => {
    expect(withholdingLabel('receivable')).toBe('Deducted by customer');
    expect(withholdingLabel('payable')).toBe('Deducted from vendor');
  });
});

describe('bank reconciliation', () => {
  it('signs bank and book amounts', () => {
    expect(bankLineAmount({ amount: '-50' })).toBe('-50.00');
    expect(bankLineAmount({ amountIn: '0', amountOut: '75.5' })).toBe('-75.50');
    expect(bankLineAmount({ amountIn: '100', amountOut: '0' })).toBe('100.00');
    expect(bookLineAmount({ debit: '100', credit: '0' })).toBe('100.00');
    expect(bookLineAmount({ debit: '0', credit: '75.50' })).toBe('-75.50');
  });
  it('reads line status and match id', () => {
    expect(bankLineStatus({ status: 'matched' })).toBe('matched');
    expect(bankLineStatus({ matches: [{ id: 'm1' }] })).toBe('matched');
    expect(bankLineStatus({ adjustmentEntryId: 'j' })).toBe('adjusted');
    expect(bankLineStatus({ match: { kind: 'adjustment' } })).toBe('adjusted');
    expect(bankLineStatus({})).toBe('open');
    expect(bankLineMatchId({ matches: [{ id: 'm1' }] })).toBe('m1');
    expect(bankLineMatchId({})).toBeNull();
  });
  it('suggests a match by amount within 3 days, or uses the server suggestion', () => {
    const line = { id: 's1', date: '2026-07-10', amountIn: '100', amountOut: '0' };
    const book = [
      { id: 'far', date: '2026-07-20', debit: '100', credit: '0' },
      { id: 'near', date: '2026-07-08', debit: '100.00', credit: '0' },
    ];
    expect(suggestedMatch(line, book)).toEqual(['near']);
    expect(suggestedMatch({ ...line, amountIn: '99' }, book)).toEqual([]);
    expect(suggestedMatch({ ...line, suggestions: [{ id: 'x' }] }, book)).toEqual(['x']);
    expect(suggestedMatch({ ...line, suggestions: [{ id: 'x' }, { id: 'z' }] }, book)).toEqual([
      'x',
    ]);
    expect(
      suggestedMatch(line, [], { suggestions: [{ statementLineId: 's1', journalLineIds: ['y'] }] }),
    ).toEqual(['y']);
    expect(daysApart('2026-07-10', '2026-07-13')).toBe(3);
  });
  it('allows a manual match only when totals agree', () => {
    const line = { id: 's1', amount: '150' };
    const book = [
      { id: 'a', debit: '100', credit: '0' },
      { id: 'b', debit: '50', credit: '0' },
    ];
    expect(matchSelection(line, book, ['a'])).toEqual({
      total: '100.00',
      difference: '50.00',
      ok: false,
    });
    expect(matchSelection(line, book, ['a', 'b']).ok).toBe(true);
    expect(matchSelection(null, book, ['a']).ok).toBe(false);
    expect(matchSelection(line, book, []).ok).toBe(false);
  });
  it('works out the difference live, or takes the server figure', () => {
    const st = {
      openingBalance: '1000',
      closingBalance: '1049.90',
      lines: [
        { amount: '100', status: 'matched' },
        { amount: '-50.10', status: 'adjusted' },
        { amount: '-0.01', status: 'open' },
      ],
    };
    expect(reconDifference(st)).toBe('0.00');
    expect(reconDifference({ ...st, closingBalance: '1049.89' })).toBe('-0.01');
    expect(reconDifference({ ...st, difference: '5' })).toBe('5.00');
  });
  it('checks a typed statement', () => {
    const head = {
      moneyAccountId: ID,
      startDate: '2026-07-01',
      endDate: '2026-07-31',
      openingBalance: '1,000',
      closingBalance: '-20.5',
    };
    const l = { ...emptyBankLine(), date: '2026-07-05', description: ' Fee ', moneyOut: '20' };
    const ok = statementDraft(head, [l, emptyBankLine()]);
    expect(ok.ok).toBe(true);
    expect(ok.body).toMatchObject({
      bankAccountId: ID,
      periodStart: '2026-07-01',
      periodEnd: '2026-07-31',
      openingBalance: '1000',
      closingBalance: '-20.5',
    });
    expect(ok.body.lines).toEqual([
      { date: '2026-07-05', description: 'Fee', reference: null, amount: '-20.00' },
    ]);
    expect(statementDraft(head, null).body.lines).toBeUndefined();
    expect(statementDraft({ ...head, moneyAccountId: '' }, null).error).toMatch(/bank account/);
    expect(statementDraft({ ...head, endDate: '2026-06-01' }, null).error).toMatch(/start date/);
    expect(statementDraft(head, [emptyBankLine()]).error).toMatch(/at least one/);
    expect(statementDraft(head, [{ ...l, date: '2026-08-01' }]).error).toMatch(/inside/);
    expect(statementDraft(head, [{ ...l, moneyIn: '5' }]).error).toMatch(/either/);
    expect(statementDraft(head, [{ ...l, moneyOut: '1.234' }]).error).toMatch(/numbers/);
  });
  it('checks the CSV file', () => {
    expect(csvFileProblem(null)).toMatch(/Choose/);
    expect(csvFileProblem({ name: 'a.xlsx', size: 1 })).toMatch(/CSV/);
    expect(csvFileProblem({ name: 'a.csv', size: 3 * 1024 * 1024 })).toMatch(/2 MB/);
    expect(csvFileProblem({ name: 'a.CSV', size: 10 })).toBeNull();
  });
});

describe('finance hub', () => {
  it('links reports and bank reconciliation by permission', () => {
    const only = (/** @type {string} */ k) => financeSections((x) => x === k).map((s) => s.to);
    expect(only('finance.report.view')).toEqual(['/finance/reports']);
    expect(only('finance.bank.reconcile')).toEqual(['/finance/bank-reconciliation']);
  });
});
