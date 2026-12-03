import { describe, expect, it } from 'vitest';
import {
  filtersToParams,
  firstOpenStage,
  formatDealValue,
  formatTotals,
  moveItem,
  parseProbability,
  readFilters,
  stageIssues,
} from './helpers.js';

describe('readFilters / filtersToParams', () => {
  it('uses safe defaults for a bare address', () => {
    expect(readFilters(new URLSearchParams(''))).toEqual({
      view: 'board',
      search: '',
      ownerId: '',
      status: 'open',
      stageId: '',
      page: 1,
    });
  });

  it('ignores unknown views, statuses and bad pages', () => {
    const f = readFilters(new URLSearchParams('view=grid&status=deleted&page=-3'));
    expect(f.view).toBe('board');
    expect(f.status).toBe('open');
    expect(f.page).toBe(1);
  });

  it('round-trips a bookmarked list view and drops defaults', () => {
    const params = new URLSearchParams(
      'view=list&search=hp&ownerId=u1&status=won&stageId=s1&page=2',
    );
    const f = readFilters(params);
    expect(filtersToParams(f)).toEqual({
      view: 'list',
      search: 'hp',
      ownerId: 'u1',
      status: 'won',
      stageId: 's1',
      page: '2',
    });
    expect(filtersToParams({ ...f, view: 'board' })).toEqual({ search: 'hp', ownerId: 'u1' });
  });
});

describe('money display', () => {
  it('formats totals per currency without floats', () => {
    expect(
      formatTotals([
        { currency: 'PKR', amount: '1234567.5' },
        { currency: 'USD', amount: '0.1' },
      ]),
    ).toBe('PKR 1,234,567.50 · USD 0.10');
    expect(formatTotals([])).toBe('');
    expect(formatTotals(undefined)).toBe('');
  });

  it('formats a deal value or says there is none', () => {
    expect(formatDealValue({ value: '99999999999999.99', currency: 'PKR' })).toBe(
      'PKR 99,999,999,999,999.99',
    );
    expect(formatDealValue({ value: null, currency: 'PKR' })).toBe('No value');
  });
});

describe('moveItem', () => {
  it('moves up and down and stays put at the ends', () => {
    expect(moveItem(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
    const list = ['a', 'b'];
    expect(moveItem(list, 0, -1)).toBe(list);
    expect(moveItem(list, 1, 1)).toBe(list);
  });
});

describe('stages', () => {
  it('finds the first open stage', () => {
    expect(
      firstOpenStage([
        { id: 'w', kind: 'won' },
        { id: 'n', kind: 'open' },
      ])?.id,
    ).toBe('n');
    expect(firstOpenStage([])).toBeUndefined();
  });

  it('splits row and list problems', () => {
    const out = stageIssues([
      { path: ['stages', 2, 'name'], message: 'Enter the stage name.' },
      { path: ['stages'], message: 'Keep exactly one Won stage.' },
      {
        path: ['stages'],
        code: 'too_small',
        message: 'Too small: expected array to have >=3 items',
      },
    ]);
    expect(out.rows).toEqual({ 2: { name: 'Enter the stage name.' } });
    expect(out.general).toEqual(['Keep exactly one Won stage.', 'Keep between 3 and 20 stages.']);
  });

  it('reads probability text as a whole number only', () => {
    expect(parseProbability('40')).toBe(40);
    expect(parseProbability(' 0 ')).toBe(0);
    expect(Number.isNaN(parseProbability('4.5'))).toBe(true);
    expect(Number.isNaN(parseProbability(''))).toBe(true);
  });
});
