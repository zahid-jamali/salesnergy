import { describe, expect, it } from 'vitest';
import {
  activityFile,
  changedFields,
  describeActivity,
  formatDateTime,
  isSystemActivity,
  localToIso,
  statusLabel,
} from './words.js';

describe('describeActivity', () => {
  it('says what happened in plain words', () => {
    expect(describeActivity({ type: 'created' }, 'Opportunity')).toBe('Opportunity created');
    expect(
      describeActivity({
        type: 'stage_changed',
        meta: { fromStageName: 'Qualified', toStageName: 'Negotiation' },
      }),
    ).toBe('Moved from Qualified to Negotiation');
    expect(
      describeActivity({
        type: 'stage_changed',
        meta: { from: { name: 'New' }, to: { name: 'Won' } },
      }),
    ).toBe('Moved from New to Won');
    expect(describeActivity({ type: 'stage_changed', meta: { to: 'Lost' } })).toBe('Moved to Lost');
    expect(describeActivity({ type: 'stage_changed', meta: null })).toBe('Stage changed');
    expect(
      describeActivity({ type: 'owner_changed', meta: { fromName: 'Ali', toName: 'Sara' } }),
    ).toBe('Owner changed from Ali to Sara');
    expect(describeActivity({ type: 'file', file: { id: 'f1', originalName: 'quote.pdf' } })).toBe(
      'File added: quote.pdf',
    );
    expect(describeActivity({ type: 'task', doneAt: '2026-12-01T10:00:00Z' })).toBe('Task (done)');
    expect(describeActivity({ type: 'call' })).toBe('Call');
  });

  it('knows system entries and their files', () => {
    expect(isSystemActivity({ type: 'file' })).toBe(true);
    expect(isSystemActivity({ type: 'note' })).toBe(false);
    expect(activityFile({ meta: { fileId: 'f2', originalName: 'a.pdf' } })).toEqual({
      id: 'f2',
      originalName: 'a.pdf',
    });
    expect(activityFile({ type: 'note' })).toBeNull();
  });
});

describe('dates and status', () => {
  it('formats local date and time', () => {
    const iso = new Date(2026, 10, 25, 14, 5).toISOString();
    expect(formatDateTime(iso)).toBe('25/11/2026 14:05');
    expect(formatDateTime(iso, 'YYYY-MM-DD')).toBe('2026-11-25 14:05');
    expect(formatDateTime(null)).toBe('');
  });

  it('turns a local date-time into ISO with offset', () => {
    expect(localToIso('')).toBeNull();
    expect(localToIso('2026-12-05T10:30')).toBe(new Date('2026-12-05T10:30').toISOString());
    expect(localToIso('nonsense')).toBeNull();
  });

  it('labels the status', () => {
    expect(statusLabel('won')).toBe('Won');
    expect(statusLabel('lost')).toBe('Lost');
    expect(statusLabel(undefined)).toBe('Open');
  });
});

describe('changedFields', () => {
  const deal = { version: 3, title: 'Servers', value: '1500.00', notes: null, probability: 40 };
  const fields = ['title', 'value', 'notes', 'probability'];

  it('sends only what changed, with the version', () => {
    expect(
      changedFields(deal, { title: 'Servers', value: '1500', notes: '', probability: 40 }, fields),
    ).toEqual({ version: 3 });
    expect(
      changedFields(deal, { title: 'New servers', value: '1500.50', notes: 'x' }, fields),
    ).toEqual({ version: 3, title: 'New servers', value: '1500.50', notes: 'x' });
  });

  it('clears a field with null', () => {
    expect(changedFields(deal, { value: '' }, fields)).toEqual({ version: 3, value: null });
  });
});
