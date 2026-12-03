import { describe, expect, it } from 'vitest';
import {
  barWidth,
  buildTree,
  canEditTargetFor,
  changeKind,
  compareDecimal,
  countBelow,
  defaultPeriod,
  isIsoDate,
  periodProblem,
  periodToParams,
  quarterStart,
  readPeriod,
  splitWarningText,
  targetIssues,
} from './helpers.js';

describe('period defaults', () => {
  it('finds the quarter start', () => {
    expect(quarterStart('2026-12-03')).toBe('2026-10-01');
    expect(quarterStart('2026-01-31')).toBe('2026-01-01');
    expect(quarterStart('2026-06-30')).toBe('2026-04-01');
    expect(quarterStart('2026-07-01')).toBe('2026-07-01');
  });

  it('defaults to 3 months from the current quarter', () => {
    expect(defaultPeriod('2026-12-03')).toEqual({
      kind: '3m',
      start: '2026-10-01',
      end: '2026-12-31',
    });
  });

  it('reads a bare address as the current quarter', () => {
    expect(readPeriod(new URLSearchParams(''), '2026-02-10')).toEqual({
      kind: '3m',
      start: '2026-01-01',
      end: '2026-03-31',
    });
  });

  it('computes the end of 6 and 12 month periods and snaps the start to the month', () => {
    expect(readPeriod(new URLSearchParams('kind=6m&start=2026-07-15'), '2026-12-03')).toEqual({
      kind: '6m',
      start: '2026-07-01',
      end: '2026-12-31',
    });
    expect(readPeriod(new URLSearchParams('kind=12m&start=2026-03-01'), '2026-12-03').end).toBe(
      '2027-02-28',
    );
  });

  it('ignores unknown kinds and bad dates', () => {
    const p = readPeriod(new URLSearchParams('kind=week&start=2026-13-01'), '2026-12-03');
    expect(p).toEqual({ kind: '3m', start: '2026-10-01', end: '2026-12-31' });
    expect(isIsoDate('2026-02-30')).toBe(false);
  });

  it('keeps a custom period and round-trips it', () => {
    const params = new URLSearchParams('kind=custom&start=2026-11-05&end=2027-01-20');
    const p = readPeriod(params, '2026-12-03');
    expect(p).toEqual({ kind: 'custom', start: '2026-11-05', end: '2027-01-20' });
    expect(periodToParams(p)).toEqual({ kind: 'custom', start: '2026-11-05', end: '2027-01-20' });
    expect(periodToParams(defaultPeriod('2026-12-03'))).toEqual({
      kind: '3m',
      start: '2026-10-01',
    });
  });

  it('explains bad custom periods', () => {
    expect(periodProblem({ kind: 'custom', start: '2026-12-01', end: '2026-11-01' })).toMatch(
      /before the start/,
    );
    expect(periodProblem({ kind: 'custom', start: '2026-01-01', end: '2027-06-01' })).toMatch(
      /one year/,
    );
    expect(periodProblem({ kind: 'custom', start: '2026-01-01', end: '2026-12-31' })).toBe('');
  });

  it('switches kind from custom to months', () => {
    expect(changeKind({ kind: 'custom', start: '2026-11-05', end: '2026-11-30' }, '6m')).toEqual({
      kind: '6m',
      start: '2026-11-01',
      end: '2027-04-30',
    });
  });
});

describe('buildTree', () => {
  const p = (
    /** @type {string} */ userId,
    /** @type {string|null} */ reportsToId,
    name = userId,
  ) => ({
    userId,
    reportsToId,
    fullName: name,
  });

  it('nests people under their managers and sorts by name', () => {
    const tree = buildTree([
      p('c', 'a', 'Zara'),
      p('a', null, 'Ali'),
      p('b', 'a', 'Bilal'),
      p('d', 'b', 'Dua'),
    ]);
    expect(tree.map((n) => n.person.userId)).toEqual(['a']);
    expect(tree[0].children.map((n) => n.person.fullName)).toEqual(['Bilal', 'Zara']);
    expect(tree[0].children[0].children[0].person.userId).toBe('d');
    expect(countBelow(tree[0])).toBe(3);
  });

  it('makes people whose manager is not in the list roots', () => {
    const tree = buildTree([p('b', 'hidden', 'Bilal'), p('a', null, 'Ali')]);
    expect(tree.map((n) => n.person.fullName)).toEqual(['Ali', 'Bilal']);
  });

  it('never loses people in a reporting loop', () => {
    const tree = buildTree([p('a', 'b'), p('b', 'a'), p('c', 'c')]);
    const all = [];
    const walk = (/** @type {any[]} */ list) =>
      list.forEach((n) => (all.push(n.person.userId), walk(n.children)));
    walk(tree);
    expect(all.sort()).toEqual(['a', 'b', 'c']);
  });
});

describe('splitWarningText', () => {
  it('says how much less the team targets are', () => {
    expect(
      splitWarningText(
        { reportsTotal: '4000000.00', difference: '-1000000.00' },
        '5000000.00',
        'PKR',
      ),
    ).toBe(
      'Team targets add up to PKR 4,000,000.00, which is PKR 1,000,000.00 less than this target.',
    );
  });

  it('says how much more the team targets are', () => {
    expect(
      splitWarningText({ reportsTotal: '6000000', difference: '1000000' }, '5000000', 'PKR'),
    ).toBe(
      'Team targets add up to PKR 6,000,000.00, which is PKR 1,000,000.00 more than this target.',
    );
  });

  it('uses the sign of the difference when the manager has no amount', () => {
    expect(splitWarningText({ reportsTotal: '100', difference: '-50' }, null, 'PKR')).toMatch(
      /less/,
    );
  });

  it('shows nothing when there is no warning or they match', () => {
    expect(splitWarningText(null, '5', 'PKR')).toBe('');
    expect(splitWarningText({ reportsTotal: '5.00', difference: '0' }, '5', 'PKR')).toBe('');
  });

  it('passes through a ready sentence', () => {
    expect(splitWarningText('Check the split.', '5', 'PKR')).toBe('Check the split.');
  });
});

describe('small helpers', () => {
  it('compares decimal text exactly', () => {
    expect(compareDecimal('10.5', '9.99')).toBe(1);
    expect(compareDecimal('0.10', '0.1')).toBe(0);
    expect(compareDecimal('-2', '1')).toBe(-1);
    expect(compareDecimal('-2', '-3')).toBe(1);
    expect(compareDecimal('12345678901234567.01', '12345678901234567.02')).toBe(-1);
    expect(compareDecimal('abc', '1')).toBe(null);
  });

  it('caps the bar width', () => {
    expect(barWidth('47.50')).toBe('47.5%');
    expect(barWidth('180.00')).toBe('100%');
    expect(barWidth(null)).toBe('0%');
  });

  it('maps schema issues to fields', () => {
    expect(
      targetIssues([
        { path: ['amount'], message: 'Bad amount' },
        { path: ['periodEnd'], message: 'Bad period' },
      ]),
    ).toEqual({ amount: 'Bad amount', general: 'Bad period' });
  });

  it('hides the edit control on your own row unless access is company-wide', () => {
    const team = { isOwner: false, permissions: { 'sales.target.manage': ['team'] } };
    const all = { isOwner: false, permissions: { 'sales.target.manage': ['all'] } };
    expect(canEditTargetFor(team, 'other', 'me')).toBe(true);
    expect(canEditTargetFor(team, 'me', 'me')).toBe(false);
    expect(canEditTargetFor(all, 'me', 'me')).toBe(true);
    expect(canEditTargetFor({ isOwner: false, permissions: {} }, 'other', 'me')).toBe(false);
  });
});
