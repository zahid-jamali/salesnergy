import { describe, expect, it } from 'vitest';
import {
  accountChanges,
  accountLabel,
  differenceSentence,
  emptyLine,
  financeSections,
  fiscalYearLabel,
  groupAccounts,
  journalDraft,
  journalFiltersToParams,
  ledgerFiltersToParams,
  monthLabel,
  readJournalFilters,
  readLedgerFilters,
  sourceLabel,
  todayIso,
} from './helpers.js';

/** @param {Partial<import('./helpers.js').DraftLine>} p */
const line = (p) => ({ ...emptyLine(), ...p });

describe('financeSections', () => {
  it('shows only sections the person may open', () => {
    expect(financeSections(() => false)).toEqual([]);
    const only = financeSections((k) => k === 'finance.invoice.view').map((s) => s.to);
    expect(only).toEqual(['/invoices']);
    const all = financeSections(() => true).map((s) => s.to);
    expect(all).toContain('/finance/trial-balance');
    expect(all).toContain('/finance/periods');
    expect(all).toEqual(
      expect.arrayContaining([
        '/receipts',
        '/bills',
        '/vendor-payments',
        '/expenses',
        '/finance/money-accounts',
      ]),
    );
  });
});

describe('dates', () => {
  it('formats today and month names', () => {
    expect(todayIso(new Date(2026, 0, 5))).toBe('2026-01-05');
    expect(monthLabel('2026-07-01')).toBe('July 2026');
    expect(monthLabel('')).toBe('');
  });
  it('labels a fiscal year that crosses calendar years', () => {
    expect(
      fiscalYearLabel(2026, [
        { startDate: '2026-07-01', endDate: '2026-07-31' },
        { startDate: '2027-06-01', endDate: '2027-06-30' },
      ]),
    ).toBe('2026-27');
    expect(fiscalYearLabel(2026, [])).toBe('2026');
  });
});

describe('accounts', () => {
  it('groups by type in order and sorts codes naturally', () => {
    const g = groupAccounts([
      { id: '1', code: '4100', name: 'Sales', type: 'income' },
      { id: '2', code: '1200', name: 'Bank', type: 'asset' },
      { id: '3', code: '1100', name: 'Cash', type: 'asset' },
    ]);
    expect(g.map((x) => x.type)).toEqual(['asset', 'income']);
    expect(g[0].accounts.map((a) => a.code)).toEqual(['1100', '1200']);
    expect(accountLabel({ code: '1100', name: 'Cash' })).toBe('1100 · Cash');
  });
  it('lets system accounts change only their name', () => {
    const sys = { code: '1100', name: 'Cash', type: 'asset', isSystem: true, version: 3 };
    expect(accountChanges(sys, { code: '9', name: 'Cash', type: 'expense' })).toBeNull();
    expect(accountChanges(sys, { code: '9', name: 'Cash in hand', type: 'expense' })).toEqual({
      version: 3,
      name: 'Cash in hand',
    });
    const own = { ...sys, isSystem: false };
    expect(accountChanges(own, { code: '1101', name: 'Cash', type: 'asset' })).toEqual({
      version: 3,
      code: '1101',
    });
  });
});

describe('journalDraft', () => {
  it('balances exactly without floats (0.1 + 0.2 = 0.3)', () => {
    const r = journalDraft([
      line({ accountId: 'a', debit: '0.1' }),
      line({ accountId: 'b', debit: '0.2' }),
      line({ accountId: 'c', credit: '0.3' }),
    ]);
    expect(r.ok).toBe(true);
    expect(r.debit).toBe('0.30');
    expect(r.credit).toBe('0.30');
    expect(r.difference).toBe('0.00');
  });
  it('accepts thousands separators and ignores blank rows', () => {
    const r = journalDraft([
      line({ accountId: 'a', debit: '1,500.50' }),
      line({ accountId: 'b', credit: '1500.5' }),
      line({}),
    ]);
    expect(r.ok).toBe(true);
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0].debit).toBe('1500.50');
  });
  it('reports an unbalanced journal with the difference', () => {
    const r = journalDraft([
      line({ accountId: 'a', debit: '100' }),
      line({ accountId: 'b', credit: '60' }),
    ]);
    expect(r.ok).toBe(false);
    expect(r.difference).toBe('40.00');
    expect(differenceSentence(r.difference)).toBe('Debits are 40.00 more than credits.');
    expect(differenceSentence('-5.00')).toBe('Credits are 5.00 more than debits.');
    expect(differenceSentence('0.00')).toBe('Debits and credits are equal.');
  });
  it('needs accounts, numbers, two lines and one side per line', () => {
    expect(journalDraft([line({ debit: '1' }), line({ accountId: 'b', credit: '1' })]).error).toBe(
      'Choose an account on every line.',
    );
    expect(journalDraft([line({ accountId: 'a', debit: 'abc' }), line({})]).ok).toBe(false);
    expect(journalDraft([line({ accountId: 'a', debit: '5' })]).ok).toBe(false);
    expect(
      journalDraft([line({ accountId: 'a', debit: '0' }), line({ accountId: 'b', credit: '0' })])
        .ok,
    ).toBe(false);
    expect(
      journalDraft([
        line({ accountId: 'a', debit: '1.234' }),
        line({ accountId: 'b', credit: '1.234' }),
      ]).ok,
    ).toBe(false);
  });
});

describe('filters', () => {
  it('reads and writes journal filters, dropping bad values', () => {
    const f = readJournalFilters(new URLSearchParams('source=bogus&from=2026-01-01&to=x&page=2'));
    expect(f).toEqual({ search: '', source: 'all', from: '2026-01-01', to: '', page: 2 });
    expect(journalFiltersToParams(f)).toEqual({ from: '2026-01-01', page: '2' });
    expect(sourceLabel('credit_note')).toBe('Credit note');
  });
  it('accepts only uuid-like account ids for the ledger', () => {
    const id = '0b6f3c1e-4a8d-4c62-9f0a-1234567890ab';
    expect(readLedgerFilters(new URLSearchParams(`accountId=${id}&from=2026-01-01`))).toEqual({
      accountId: id,
      from: '2026-01-01',
      to: '',
    });
    expect(readLedgerFilters(new URLSearchParams('accountId=../x')).accountId).toBe('');
    expect(ledgerFiltersToParams({ accountId: '', from: '', to: '' })).toEqual({});
  });
});
