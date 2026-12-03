import { describe, expect, it } from 'vitest';
import {
  changedFields,
  dayOf,
  filterLabel,
  formFromOrder,
  groupLines,
  lineAmounts,
  listFiltersToParams,
  needsRate,
  orderActions,
  readListFilters,
  statusLabel,
  teamSentence,
} from './helpers.js';

describe('list filters', () => {
  it('reads defaults and ignores unknown values', () => {
    expect(readListFilters(new URLSearchParams('status=bogus&page=-2'))).toEqual({
      search: '',
      status: 'all',
      page: 1,
    });
  });
  it('round-trips set values and leaves out defaults', () => {
    const f = readListFilters(new URLSearchParams('search=SO-1&status=confirmed&page=3'));
    expect(f).toEqual({ search: 'SO-1', status: 'confirmed', page: 3 });
    expect(listFiltersToParams(f)).toEqual({ search: 'SO-1', status: 'confirmed', page: '3' });
    expect(listFiltersToParams({ search: '', status: 'all', page: 1 })).toEqual({});
  });
  it('labels the operations queue plainly', () => {
    expect(filterLabel('confirmed')).toBe('Confirmed — waiting for operations');
    expect(filterLabel('all')).toBe('All');
    expect(statusLabel('in_fulfilment')).toBe('In fulfilment');
    expect(statusLabel('odd')).toBe('odd');
  });
});

describe('dayOf', () => {
  it('keeps plain dates and handles empty or bad input', () => {
    expect(dayOf('2026-12-03')).toBe('2026-12-03');
    expect(dayOf(null)).toBe('');
    expect(dayOf('not a date')).toBe('');
    expect(dayOf('2026-12-03T10:00:00')).toBe('2026-12-03');
  });
});

describe('groupLines', () => {
  it('groups consecutive lines by section and brand, ordered by position', () => {
    const groups = groupLines([
      { position: 2, sectionTitle: 'Laptops', brandName: 'Dell', description: 'b' },
      { position: 1, sectionTitle: 'Laptops', brandName: 'Dell', description: 'a' },
      { position: 3, sectionTitle: 'Network', brandName: 'Cisco', description: 'c' },
    ]);
    expect(groups.map((g) => [g.title, g.brandName, g.lines.map((l) => l.description)])).toEqual([
      ['Laptops', 'Dell', ['a', 'b']],
      ['Network', 'Cisco', ['c']],
    ]);
    expect(groupLines(null)).toEqual([]);
  });
  it('reads line amounts in either shape without converting them', () => {
    expect(lineAmounts({ totalAmount: '10.50', costAmount: '7' }).total).toBe('10.50');
    expect(lineAmounts({ amounts: { total: '3.10' } }).total).toBe('3.10');
    expect(lineAmounts({}).cost).toBeNull();
  });
});

describe('teamSentence', () => {
  it('uses names when given, otherwise the count', () => {
    expect(teamSentence([{ id: 'a', name: 'Ali' }, { name: 'Sara' }])).toBe(
      'Credited to Ali, Sara',
    );
    expect(teamSentence(['id1', 'id2', 'id3'])).toBe('Credited to 3 people');
    expect(teamSentence(['id1'])).toBe('Credited to 1 person');
    expect(teamSentence([])).toBe('');
    expect(teamSentence(undefined)).toBe('');
  });
});

describe('changedFields', () => {
  const order = {
    version: 4,
    customerReference: 'PO-1',
    expectedDeliveryDate: '2026-12-20',
    deliveryAddress: null,
    notes: 'Hello',
  };
  it('is null when nothing changed', () => {
    expect(changedFields(order, formFromOrder(order))).toBeNull();
    expect(changedFields(order, { ...formFromOrder(order), notes: ' Hello ' })).toBeNull();
  });
  it('sends only changed fields with the version, empty as null', () => {
    const form = { ...formFromOrder(order), customerReference: '', deliveryAddress: 'Street 1' };
    expect(changedFields(order, form)).toEqual({
      version: 4,
      customerReference: null,
      deliveryAddress: 'Street 1',
    });
  });
});

describe('needsRate and orderActions', () => {
  it('asks for a rate only when the currencies differ', () => {
    expect(needsRate({ currency: 'USD', baseCurrency: 'PKR' })).toBe(true);
    expect(needsRate({ currency: 'PKR', baseCurrency: 'PKR' })).toBe(false);
    expect(needsRate({ currency: 'USD', baseCurrency: null })).toBe(false);
  });
  it('offers actions by status and permission', () => {
    expect(orderActions('draft', true)).toEqual(['edit', 'confirm', 'cancel']);
    expect(orderActions('confirmed', true)).toEqual(['cancel']);
    expect(orderActions('delivered', true)).toEqual([]);
    expect(orderActions('draft', false)).toEqual([]);
  });
});
